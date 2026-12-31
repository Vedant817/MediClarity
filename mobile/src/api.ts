// MediClarity mobile API client (ADR-0047).
// Talks to the same Next.js JSON routes as the web app. Identity comes
// from the Clerk session JWT (Authorization: Bearer) — never from
// client-supplied user ids (playbook N6). The server derives identity
// via auth() exactly as it does for web cookies.
import { Platform } from "react-native";
import * as FileSystem from "expo-file-system/legacy";
import * as SecureStore from "expo-secure-store";
import * as Crypto from "expo-crypto";
import { resolveAuthToken } from "./token-retry";
import { CHUNK_MAX_ATTEMPTS, chunkErrorRethrows, shouldRetryChunkStatus } from "./upload-retry";

export const DEFAULT_PRODUCTION_API_URL = "https://my-mediclarity.vercel.app";
export const MAX_REPORT_BYTES = 15 * 1024 * 1024;
export const MAX_AUDIO_BYTES = 2 * 1024 * 1024;
// Stay comfortably below Vercel's 4.5 MB serverless body limit for direct multipart.
const DIRECT_UPLOAD_MAX_BYTES = 3 * 1024 * 1024;
const CHUNK_SIZE_BYTES = 1024 * 1024;
const DEFAULT_TIMEOUT_MS = 25_000;
const CHUNK_TIMEOUT_MS = 60_000;
const INGEST_TIMEOUT_MS = 120_000;
const STT_TIMEOUT_MS = 35_000;

export function apiBaseUrl(): string {
  const fromEnv = process.env.EXPO_PUBLIC_API_URL?.trim();
  if (fromEnv) {
    const clean = fromEnv.replace(/\/+$/, "");
    // Release builds refuse cleartext HTTP endpoints so session tokens & PHI
    // never travel unencrypted over the network.
    if (!__DEV__ && !clean.startsWith("https://")) {
      return DEFAULT_PRODUCTION_API_URL;
    }
    return clean;
  }
  // Release builds always talk to the deployed HTTPS backend so an APK
  // handed to testers never tries to connect to 10.0.2.2 / localhost.
  if (!__DEV__) return DEFAULT_PRODUCTION_API_URL;
  // Android emulator reaches the host machine at 10.0.2.2; iOS simulator uses localhost.
  return Platform.OS === "android" ? "http://10.0.2.2:3101" : "http://localhost:3101";
}

export class ApiError extends Error {
  status: number;
  code?: string;
  upgradeUrl?: string;
  constructor(status: number, message: string, opts?: { code?: string; upgradeUrl?: string }) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = opts?.code;
    this.upgradeUrl = opts?.upgradeUrl;
  }
}

/**
 * Resolve a server-returned upgradeUrl strictly against the trusted web origin.
 * Allows single-leading-slash relative paths or exact same-origin URLs only;
 * rejects protocol-relative, backslash, control-char, or external URLs.
 */
export function safeUpgradeUrl(baseUrl: string, candidate?: string | null): string {
  const base = baseUrl.replace(/\/+$/, "");
  const fallback = `${base}/pricing`;
  if (typeof candidate !== "string") return fallback;
  const trimmed = candidate.trim();
  if (!trimmed || /[\u0000-\u001f\u007f\\]/.test(trimmed)) return fallback;
  if (trimmed.startsWith("/")) {
    return trimmed.startsWith("//") ? fallback : `${base}${trimmed}`;
  }
  if (
    trimmed === base ||
    trimmed.startsWith(`${base}/`) ||
    trimmed.startsWith(`${base}?`) ||
    trimmed.startsWith(`${base}#`)
  ) {
    return trimmed;
  }
  return fallback;
}

type TokenProvider = (opts?: { skipCache?: boolean }) => Promise<string | null>;
let tokenProvider: TokenProvider | null = null;
export function setTokenProvider(fn: TokenProvider | null): void {
  tokenProvider = fn;
}

async function authHeaders(opts?: { skipCache?: boolean }): Promise<Record<string, string>> {
  // Clerk restores the persisted session asynchronously after launch /
  // JS reload; getToken() can transiently return null in that window.
  const token = await resolveAuthToken(
    async () =>
      tokenProvider
        ? tokenProvider(opts?.skipCache ? { skipCache: true } : undefined).catch(() => null)
        : null,
    { attempts: opts?.skipCache ? 2 : 4 },
  );
  if (token) return { Authorization: `Bearer ${token}` };
  throw new ApiError(401, "Your session expired. Please sign in again.");
}

function friendlyNetworkError(cause: unknown, timedOut: boolean): ApiError {
  if (timedOut) {
    return new ApiError(
      0,
      "The request took too long. Please check your internet connection and try again.",
    );
  }
  const msg = cause instanceof Error ? cause.message : String(cause);
  if (
    /connectexception|unknownhost|network request failed|failed to fetch|econnrefused|enotfound/i.test(
      msg,
    )
  ) {
    return new ApiError(
      0,
      __DEV__
        ? `Could not reach ${apiBaseUrl()}. Check your connection or dev server and try again.`
        : "Could not reach MediClarity. Check your internet connection and try again.",
    );
  }
  return new ApiError(0, "Network error. Check your internet connection and try again.");
}

function parseJsonSafe(
  raw: string,
): (Record<string, unknown> & { error?: string; code?: string; upgradeUrl?: string }) | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === "object"
      ? (parsed as Record<string, unknown> & { error?: string; code?: string; upgradeUrl?: string })
      : null;
  } catch {
    return null;
  }
}

function errorMessageForStatus(status: number, fallback?: string): string {
  if (fallback && fallback.trim()) return fallback.trim();
  if (status === 401) return "Your session expired. Please sign in again.";
  if (status === 402) return "This feature requires a Pro or Lab plan.";
  if (status === 403) return "Access denied. Check your Privacy Settings or plan access.";
  if (status === 413)
    return "This file is too large for a single upload. Please choose a smaller file.";
  if (status === 429) return "Too many requests right now. Please wait a moment and try again.";
  if (status === 502 || status === 503 || status === 504) {
    return "MediClarity is temporarily unavailable. Please try again in a moment.";
  }
  return `Request failed (${status})`;
}

async function fetchTextWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs: number,
): Promise<{ response: Response; raw: string }> {
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  try {
    const response = await fetch(url, { ...init, signal: controller.signal });
    const raw = await response.text().catch(() => "");
    return { response, raw };
  } catch (cause) {
    throw friendlyNetworkError(cause, timedOut);
  } finally {
    clearTimeout(timer);
  }
}

export async function apiFetch<T = unknown>(
  path: string,
  init: RequestInit & { timeoutMs?: number } = {},
): Promise<T> {
  const { timeoutMs = DEFAULT_TIMEOUT_MS, ...rest } = init;
  const run = async (skipCache: boolean) => {
    const headers: Record<string, string> = {
      ...(rest.headers as Record<string, string> | undefined),
      ...(await authHeaders({ skipCache })),
    };
    return fetchTextWithTimeout(`${apiBaseUrl()}${path}`, { ...rest, headers }, timeoutMs);
  };
  let { response, raw } = await run(false);
  if (response.status === 401) {
    ({ response, raw } = await run(true));
  }
  const payload = parseJsonSafe(raw);
  if (!response.ok) {
    throw new ApiError(response.status, errorMessageForStatus(response.status, payload?.error), {
      code: typeof payload?.code === "string" ? payload.code : undefined,
      upgradeUrl: typeof payload?.upgradeUrl === "string" ? payload.upgradeUrl : undefined,
    });
  }
  return (payload ?? ({} as unknown)) as T;
}

export const api = {
  get: <T = unknown>(path: string, opts?: { timeoutMs?: number }) =>
    apiFetch<T>(path, { method: "GET", ...opts }),
  post: <T = unknown>(path: string, body?: unknown, opts?: { timeoutMs?: number }) =>
    apiFetch<T>(path, {
      method: "POST",
      headers: body === undefined ? undefined : { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
      ...opts,
    }),
  put: <T = unknown>(path: string, body: unknown, opts?: { timeoutMs?: number }) =>
    apiFetch<T>(path, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      ...opts,
    }),
  patch: <T = unknown>(path: string, body: unknown, opts?: { timeoutMs?: number }) =>
    apiFetch<T>(path, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      ...opts,
    }),
  delete: <T = unknown>(path: string, body?: unknown, opts?: { timeoutMs?: number }) =>
    apiFetch<T>(path, {
      method: "DELETE",
      headers: body === undefined ? undefined : { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
      ...opts,
    }),
};

// Pure-JS base64 decoder so chunked uploads stay free of extra native modules.
const BASE64_CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const BASE64_LOOKUP = new Uint8Array(128).fill(255);
for (let i = 0; i < BASE64_CHARS.length; i++) {
  BASE64_LOOKUP[BASE64_CHARS.charCodeAt(i)] = i;
}

function base64ToBytes(b64: string): Uint8Array {
  const clean = b64.replace(/[\r\n\s=]+/g, "");
  const byteLen = Math.floor((clean.length * 3) / 4);
  const out = new Uint8Array(byteLen);
  let p = 0;
  for (let i = 0; i < clean.length; i += 4) {
    const a = BASE64_LOOKUP[clean.charCodeAt(i)] ?? 0;
    const b = BASE64_LOOKUP[clean.charCodeAt(i + 1)] ?? 0;
    const c = i + 2 < clean.length ? (BASE64_LOOKUP[clean.charCodeAt(i + 2)] ?? 0) : 0;
    const d = i + 3 < clean.length ? (BASE64_LOOKUP[clean.charCodeAt(i + 3)] ?? 0) : 0;
    const triple = (a << 18) | (b << 12) | (c << 6) | d;
    if (p < byteLen) out[p++] = (triple >> 16) & 0xff;
    if (p < byteLen) out[p++] = (triple >> 8) & 0xff;
    if (p < byteLen) out[p++] = triple & 0xff;
  }
  return out;
}

async function putChunkWithRetry(url: string, bytes: Uint8Array): Promise<void> {
  for (let attempt = 0; attempt < CHUNK_MAX_ATTEMPTS; attempt++) {
    try {
      const auth = await authHeaders({ skipCache: attempt > 0 });
      const { response, raw } = await fetchTextWithTimeout(
        url,
        {
          method: "PUT",
          headers: { ...auth, "Content-Type": "application/octet-stream" },
          body: bytes as unknown as BodyInit,
        },
        CHUNK_TIMEOUT_MS,
      );
      if (response.ok) return;
      if (!shouldRetryChunkStatus(response.status, attempt)) {
        const payload = parseJsonSafe(raw);
        throw new ApiError(response.status, errorMessageForStatus(response.status, payload?.error));
      }
    } catch (err) {
      const status = err instanceof ApiError ? err.status : null;
      if (chunkErrorRethrows(status, attempt)) throw err;
    }
    await new Promise((resolve) => setTimeout(resolve, 400));
  }
}

export type UploadFields = {
  sourceLab?: string;
  sourceCountry?: string;
  reportDate?: string;
};

/**
 * T01: follow stable cursor pages of GET /api/labs until the server
 * reports no more rows (bounded at 20 pages = 10k rows). Replaces the
 * single 500-row fetch that silently truncated long histories.
 */
export async function fetchAllLabs<T>(path = "/api/labs"): Promise<T[]> {
  const all: T[] = [];
  let cursor: string | null = null;
  for (let page = 0; page < 20; page += 1) {
    const suffix = cursor ? `?cursor=${encodeURIComponent(cursor)}` : "";
    const data: { labs: T[]; nextCursor: string | null; hasMore: boolean } = await api.get<{
      labs: T[];
      nextCursor: string | null;
      hasMore: boolean;
    }>(`${path}${suffix}`);
    all.push(...(data.labs ?? []));
    if (!data.hasMore || !data.nextCursor) break;
    cursor = data.nextCursor;
  }
  return all;
}

export type UploadReportResult = {
  duplicate?: boolean;
  id?: string;
  reportId?: string;
  message?: string;
  summary?: string;
  labResultCount?: number;
  extractionOutcome?: string | null;
  report?: { id?: string; summary?: string; fileUrl?: string };
};

/**
 * U04/AND02 resume identity: name + size + SHA-256 over the head and
 * tail 64 KiB. A changed file (new crop/photo) yields a different
 * fingerprint and never inherits another file's chunks.
 */
async function uploadFingerprint(
  file: { uri: string; name: string },
  size: number,
): Promise<string | null> {
  try {
    const head = await FileSystem.readAsStringAsync(file.uri, {
      encoding: FileSystem.EncodingType.Base64,
      position: 0,
      length: Math.min(size, 65536),
    });
    const tailPosition = Math.max(0, size - 65536);
    const tail = await FileSystem.readAsStringAsync(file.uri, {
      encoding: FileSystem.EncodingType.Base64,
      position: tailPosition,
      length: size - tailPosition,
    });
    return Crypto.digestStringAsync(
      Crypto.CryptoDigestAlgorithm.SHA256,
      `${file.name}:${size}:${head}:${tail}`,
    );
  } catch {
    return null;
  }
}

async function uploadViaChunks(
  file: { uri: string; name: string; type: string },
  size: number,
  fields: UploadFields,
  onProgress?: (label: string) => void,
  signal?: AbortSignal,
): Promise<UploadReportResult> {
  if (signal?.aborted) throw new ApiError(0, "Upload cancelled.");
  onProgress?.("Starting upload…");

  // U04: resume an interrupted chunked upload after app termination.
  // The pointer is device-local (SecureStore); the server session is
  // the source of truth — its status fetch decides which chunks are
  // already received, and an expired/foreign session simply restarts.
  const fingerprint = await uploadFingerprint(file, size);
  const pointerKey = fingerprint ? `mc-upload-session:${fingerprint}` : null;
  let sessionId: string | null = null;
  let chunkSize = CHUNK_SIZE_BYTES;
  let chunkCount = Math.ceil(size / chunkSize);
  const received = new Set<number>();
  if (pointerKey) {
    try {
      const stored = await SecureStore.getItemAsync(pointerKey);
      if (stored && /^[0-9a-f]{24}$/i.test(stored)) {
        try {
          const status = await api.get<{
            chunkSize: number;
            chunkCount: number;
            received: number[];
          }>(`/api/uploads/sessions/${stored}`);
          if (
            status.chunkCount === Math.ceil(size / status.chunkSize) &&
            status.chunkSize >= 65536
          ) {
            sessionId = stored;
            chunkSize = status.chunkSize;
            chunkCount = status.chunkCount;
            for (const i of status.received ?? []) received.add(i);
          }
        } catch {
          sessionId = null;
        }
      }
    } catch {
      sessionId = null;
    }
  }
  if (!sessionId) {
    const session = await api.post<{ sessionId: string; chunkCount: number; chunkSize: number }>(
      "/api/uploads/sessions",
      {
        filename: file.name,
        mimeType: file.type,
        size,
        chunkSize: CHUNK_SIZE_BYTES,
      },
    );
    sessionId = session.sessionId;
    chunkSize = session.chunkSize;
    chunkCount = session.chunkCount;
    if (pointerKey) {
      try {
        await SecureStore.setItemAsync(pointerKey, sessionId);
      } catch {
        /* This upload can still finish; resume is best-effort. */
      }
    }
  }
  const clearPointer = async () => {
    if (!pointerKey) return;
    try {
      await SecureStore.deleteItemAsync(pointerKey);
    } catch {
      /* Server session expires on its own. */
    }
  };

  try {
    for (let i = 0; i < chunkCount; i++) {
      if (signal?.aborted) throw new ApiError(0, "Upload cancelled.");
      const pct = Math.round(((i + 1) / chunkCount) * 100);
      if (received.has(i)) {
        onProgress?.(`Uploading… ${pct}%`);
        continue;
      }
      const position = i * chunkSize;
      const length = Math.min(chunkSize, size - position);
      const b64 = await FileSystem.readAsStringAsync(file.uri, {
        encoding: FileSystem.EncodingType.Base64,
        position,
        length,
      });
      const bytes = base64ToBytes(b64);
      await putChunkWithRetry(
        `${apiBaseUrl()}/api/uploads/sessions/${encodeURIComponent(sessionId)}/chunks/${i}`,
        bytes,
      );
      onProgress?.(`Uploading… ${pct}%`);
    }

    if (signal?.aborted) throw new ApiError(0, "Upload cancelled.");
    onProgress?.("Finalizing file…");
    await api.post(`/api/uploads/sessions/${encodeURIComponent(sessionId)}`, undefined, {
      timeoutMs: CHUNK_TIMEOUT_MS,
    });

    if (signal?.aborted) throw new ApiError(0, "Upload cancelled.");
    onProgress?.("Reading and structuring your report…");
    const metadata: Record<string, string> = { uploadSessionId: sessionId };
    if (fields.sourceLab?.trim()) metadata.sourceLab = fields.sourceLab.trim();
    if (fields.sourceCountry?.trim()) metadata.sourceCountry = fields.sourceCountry.trim();
    if (fields.reportDate?.trim()) metadata.reportDate = fields.reportDate.trim();
    const result = await api.post<UploadReportResult>("/api/reports/ingest", metadata, {
      timeoutMs: INGEST_TIMEOUT_MS,
    });
    await clearPointer();
    return result;
  } catch (err) {
    if (signal?.aborted) {
      // Mirror web cancel: release the server session (best-effort)
      // and drop the resume pointer so the next attempt starts fresh.
      if (sessionId) {
        try {
          await api.delete(`/api/uploads/sessions/${encodeURIComponent(sessionId)}`);
        } catch {
          /* Release is best-effort; the pointer is cleared below. */
        }
      }
      await clearPointer();
    }
    throw err;
  }
}

function inferAudioMime(uri: string): string {
  const clean = uri.split("?")[0]?.toLowerCase() ?? "";
  if (clean.endsWith(".wav")) return "audio/wav";
  if (clean.endsWith(".ogg")) return "audio/ogg";
  if (clean.endsWith(".webm")) return "audio/webm";
  if (clean.endsWith(".mp3")) return "audio/mpeg";
  if (clean.endsWith(".flac")) return "audio/flac";
  return "audio/mp4";
}

function uploadWithTimeout(
  url: string,
  fileUri: string,
  options: FileSystem.FileSystemUploadOptions,
  timeoutMs: number,
): Promise<FileSystem.FileSystemUploadResult> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const task = FileSystem.createUploadTask(url, fileUri, options);
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      void task.cancelAsync().catch(() => undefined);
      reject(
        new ApiError(
          0,
          "The request took too long. Please check your internet connection and try again.",
        ),
      );
    }, timeoutMs);
  });
  return Promise.race([
    task.uploadAsync().then((res) => {
      if (!res) throw new ApiError(0, "Upload was cancelled.");
      return res;
    }),
    timeout,
  ]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

// Uploads a report file to POST /api/reports/ingest.
// Files <= 3 MB go directly via expo-file-system native multipart (fast, safely
// under Vercel's 4.5 MB body limit; RN JS FormData rejects {uri,name,type} parts).
// Files 3–15 MB automatically use the chunked /api/uploads/sessions API so
// high-resolution phone camera photos never hit HTTP 413 on Vercel.
export async function uploadReportFile<T = UploadReportResult>(
  file: { uri: string; name: string; type: string; size?: number },
  fields: UploadFields,
  onProgress?: (label: string) => void,
  signal?: AbortSignal,
): Promise<T> {
  const info = await FileSystem.getInfoAsync(file.uri).catch(() => null);
  if (!info || !info.exists) {
    throw new ApiError(
      400,
      "Could not read the selected file on this device. Please choose it again.",
    );
  }
  const fileSize = typeof info.size === "number" && info.size > 0 ? info.size : file.size;
  if (fileSize === undefined || fileSize <= 0) {
    throw new ApiError(400, "This file is empty. Please choose a valid PDF or photo.");
  }
  if (fileSize > MAX_REPORT_BYTES) {
    throw new ApiError(413, "This file exceeds the 15 MB limit. Try a smaller PDF or photo.");
  }
  if (fileSize > DIRECT_UPLOAD_MAX_BYTES) {
    return (await uploadViaChunks(file, fileSize, fields, onProgress, signal)) as T;
  }

  onProgress?.("Reading and structuring your report…");
  const parameters: Record<string, string> = {};
  if (fields.sourceLab?.trim()) parameters.sourceLab = fields.sourceLab.trim();
  if (fields.sourceCountry?.trim()) parameters.sourceCountry = fields.sourceCountry.trim();
  if (fields.reportDate?.trim()) parameters.reportDate = fields.reportDate.trim();
  let result: FileSystem.FileSystemUploadResult;
  const doUpload = async (skipCache: boolean) =>
    uploadWithTimeout(
      `${apiBaseUrl()}/api/reports/ingest`,
      file.uri,
      {
        httpMethod: "POST",
        uploadType: FileSystem.FileSystemUploadType.MULTIPART,
        fieldName: "file",
        mimeType: file.type,
        parameters,
        headers: await authHeaders({ skipCache }),
      },
      INGEST_TIMEOUT_MS,
    );
  try {
    result = await doUpload(false);
    if (result.status === 401) {
      result = await doUpload(true);
    }
  } catch (cause) {
    if (cause instanceof ApiError) throw cause;
    throw friendlyNetworkError(cause, false);
  }
  const payload = parseJsonSafe(result.body || "");
  if (result.status < 200 || result.status >= 300) {
    throw new ApiError(result.status, errorMessageForStatus(result.status, payload?.error), {
      code: typeof payload?.code === "string" ? payload.code : undefined,
      upgradeUrl: typeof payload?.upgradeUrl === "string" ? payload.upgradeUrl : undefined,
    });
  }
  return (payload ?? ({} as unknown)) as T;
}

/** Upload a short push-to-talk audio clip for ephemeral transcription (ADR-0050). */
export async function transcribeAudioClip(uri: string, locale = "en-IN"): Promise<string> {
  const cleanUri = uri.split("?")[0]?.toLowerCase() ?? "";
  if (cleanUri.endsWith(".caf")) {
    throw new ApiError(
      400,
      "CAF audio format is not supported for hosted speech-to-text. Please record in M4A/MP4, WAV, MP3, OGG, WebM, or FLAC, or type your question.",
    );
  }
  const info = await FileSystem.getInfoAsync(uri).catch(() => null);
  if (!info || !info.exists || typeof info.size !== "number" || info.size <= 0) {
    throw new ApiError(400, "No audio was recorded. Try again or type your question.");
  }
  if (info.size > MAX_AUDIO_BYTES) {
    throw new ApiError(413, "Recording is too long (max 2 MB). Ask a shorter question.");
  }
  const mimeType = inferAudioMime(uri);
  const doUpload = async (skipCache: boolean) =>
    uploadWithTimeout(
      `${apiBaseUrl()}/api/voice/transcribe`,
      uri,
      {
        httpMethod: "POST",
        uploadType: FileSystem.FileSystemUploadType.MULTIPART,
        fieldName: "file",
        mimeType,
        parameters: { locale },
        headers: await authHeaders({ skipCache }),
      },
      STT_TIMEOUT_MS,
    );
  let result: FileSystem.FileSystemUploadResult;
  try {
    result = await doUpload(false);
    if (result.status === 401) {
      result = await doUpload(true);
    }
  } catch (cause) {
    if (cause instanceof ApiError) throw cause;
    throw friendlyNetworkError(cause, false);
  }
  const payload = parseJsonSafe(result.body || "");
  if (result.status < 200 || result.status >= 300) {
    throw new ApiError(result.status, errorMessageForStatus(result.status, payload?.error), {
      code: typeof payload?.code === "string" ? payload.code : undefined,
      upgradeUrl: typeof payload?.upgradeUrl === "string" ? payload.upgradeUrl : undefined,
    });
  }
  return typeof payload?.transcript === "string" ? payload.transcript.trim() : "";
}
