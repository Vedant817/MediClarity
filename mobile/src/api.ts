// MediClarity mobile API client (ADR-0047).
// Talks to the same Next.js JSON routes as the web app. Identity comes
// from the Clerk session JWT (Authorization: Bearer) — never from
// client-supplied user ids (playbook N6). The server derives identity
// via auth() exactly as it does for web cookies.
import { Platform } from "react-native";
import * as FileSystem from "expo-file-system/legacy";

export function apiBaseUrl(): string {
  const fromEnv = process.env.EXPO_PUBLIC_API_URL?.trim();
  if (fromEnv) return fromEnv.replace(/\/$/, "");
  // Android emulator reaches the host machine at 10.0.2.2; the iOS
  // simulator and Expo Go on a physical device use the LAN/localhost.
  return Platform.OS === "android" ? "http://10.0.2.2:3101" : "http://localhost:3101";
}

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

type TokenProvider = () => Promise<string | null>;
let tokenProvider: TokenProvider | null = null;
export function setTokenProvider(fn: TokenProvider | null): void {
  tokenProvider = fn;
}

async function authHeaders(): Promise<Record<string, string>> {
  // Clerk restores the persisted session asynchronously after launch /
  // JS reload; getToken() can transiently return null in that window
  // (observed live-QA: dashboard 401 right after reload). Retry briefly
  // before giving up so first paint doesn't flash "not authenticated".
  for (let attempt = 0; attempt < 4; attempt++) {
    const token = tokenProvider ? await tokenProvider().catch(() => null) : null;
    if (token) return { Authorization: `Bearer ${token}` };
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  return {};
}

export async function apiFetch<T = unknown>(path: string, init: RequestInit = {}): Promise<T> {
  const headers: Record<string, string> = {
    ...(init.headers as Record<string, string> | undefined),
    ...(await authHeaders()),
  };
  let response: Response;
  try {
    response = await fetch(`${apiBaseUrl()}${path}`, { ...init, headers });
  } catch (cause) {
    throw new ApiError(
      0,
      `Network error reaching ${apiBaseUrl()} — is the MediClarity server running? (${String(cause).slice(0, 120)})`,
    );
  }
  const payload = (await response.json().catch(() => null)) as
    (Record<string, unknown> & { error?: string }) | null;
  if (!response.ok) {
    throw new ApiError(response.status, payload?.error || `Request failed (${response.status})`);
  }
  return payload as T;
}

export const api = {
  get: <T = unknown>(path: string) => apiFetch<T>(path, { method: "GET" }),
  post: <T = unknown>(path: string, body?: unknown) =>
    apiFetch<T>(path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
  put: <T = unknown>(path: string, body: unknown) =>
    apiFetch<T>(path, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
  patch: <T = unknown>(path: string, body: unknown) =>
    apiFetch<T>(path, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
  delete: <T = unknown>(path: string, body?: unknown) =>
    apiFetch<T>(path, {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
};

// Multipart upload for reports (POST /api/reports/ingest) via the
// native uploader: RN's JS FormData rejects {uri,name,type} parts
// ("Unsupported FormDataPart implementation" — live-QA bug M-01), so
// the file must go through expo-file-system's native multipart path.
export async function uploadReportFile<T = unknown>(
  file: { uri: string; name: string; type: string },
  fields: { sourceLab?: string; sourceCountry?: string; reportDate?: string },
): Promise<T> {
  const parameters: Record<string, string> = {};
  if (fields.sourceLab?.trim()) parameters.sourceLab = fields.sourceLab.trim();
  if (fields.sourceCountry?.trim()) parameters.sourceCountry = fields.sourceCountry.trim();
  if (fields.reportDate?.trim()) parameters.reportDate = fields.reportDate.trim();
  const result = await FileSystem.uploadAsync(`${apiBaseUrl()}/api/reports/ingest`, file.uri, {
    httpMethod: "POST",
    uploadType: FileSystem.FileSystemUploadType.MULTIPART,
    fieldName: "file",
    mimeType: file.type,
    parameters,
    headers: await authHeaders(),
  });
  const payload = JSON.parse(result.body || "null") as
    (Record<string, unknown> & { error?: string }) | null;
  if (result.status < 200 || result.status >= 300) {
    throw new ApiError(result.status, payload?.error || `Upload failed (${result.status})`);
  }
  return payload as T;
}
