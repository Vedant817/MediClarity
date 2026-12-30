// P6: one storage interface, two providers.
//
// Cloudinary stays the default; a self-hosted S3-compatible store (MinIO,
// SeaweedFS, AWS S3) is selected with STORAGE_PROVIDER=s3. The measured reason
// (docs/research/FEATURES.md): a local S3 API answers in ~9 ms where the vendor
// takes ~1067 ms, ~99% of it network. Objects are stored privately and handed
// out as short-lived signed URLs.
//
// The S3 path uses the AWS SDK v3 (`S3Client` + presigner) with path-style
// forced for MinIO/SeaweedFS/s3rver compatibility. It replaced the `minio`
// client in Dec 2026 (F-SU-04 root fix): minio@8's query-string@7 CJS parse
// broke under the decode-uri-component security override, and stream-json
// advisories rode along. No dependency override remains on this path.

import {
  CreateBucketCommand,
  DeleteObjectCommand,
  DeleteObjectsCommand,
  GetObjectCommand,
  HeadBucketCommand,
  PutObjectCommand,
  S3Client,
  type BucketLocationConstraint,
} from "@aws-sdk/client-s3";
import { randomUUID } from "node:crypto";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { serverEnv } from "./env.ts";
import { fixturesEnabled } from "./fixtures.ts";
import {
  signedReadUrl as cloudinarySignedReadUrl,
  uploader as cloudinaryUploader,
  type SignedReadUrlOptions,
  type UploadOptions,
  type UploadResult,
} from "./cloudinary.ts";

export type { UploadResult };

export type StoredFile = {
  public_id: string;
  secure_url: string;
  resource_type: string;
  format: string;
  bytes: number;
  created_at: string;
};

export type StorageUploadOptions = UploadOptions & { folder?: string };

export type SignedUrlOptions = Pick<SignedReadUrlOptions, "ttlSeconds" | "resourceType" | "format">;

export type StorageProvider = {
  readonly name: "cloudinary" | "s3";
  upload(dataUri: string, options?: StorageUploadOptions): Promise<StoredFile>;
  destroy(publicId: string, options?: Record<string, unknown>): Promise<{ result: string }>;
  /** Fresh short-lived read URL for a stored object ("" = caller falls back). */
  signedReadUrl(publicId: string, options?: SignedUrlOptions): Promise<string>;
};

function s3Client(): { client: S3Client; bucket: string; region: string } {
  const endpoint = serverEnv.S3_ENDPOINT;
  const bucket = serverEnv.S3_BUCKET;
  const accessKey = serverEnv.S3_ACCESS_KEY_ID;
  const secretKey = serverEnv.S3_SECRET_ACCESS_KEY;
  if (!endpoint || !bucket || !accessKey || !secretKey) {
    throw new Error(
      "S3 storage is selected but S3_ENDPOINT/S3_BUCKET/S3_ACCESS_KEY_ID/S3_SECRET_ACCESS_KEY are not configured",
    );
  }
  const region = serverEnv.S3_REGION ?? "us-east-1";
  const client = new S3Client({
    endpoint,
    region,
    credentials: { accessKeyId: accessKey, secretAccessKey: secretKey },
    // Path-style addressing is what MinIO/SeaweedFS/s3rver speak; virtual-host
    // style would break self-hosted hosts. Checksums only when required, so
    // minimal S3 implementations do not reject unknown default headers.
    forcePathStyle: true,
    requestChecksumCalculation: "WHEN_REQUIRED",
    // Default ENABLED would put x-amz-checksum-mode on presigned GETs;
    // minimal S3 implementations (MinIO/SeaweedFS) may reject it.
    responseChecksumValidation: "WHEN_REQUIRED",
  });
  return { client, bucket, region };
}

async function ensureBucket(client: S3Client, bucket: string, region: string): Promise<void> {
  try {
    await client.send(new HeadBucketCommand({ Bucket: bucket }));
    return;
  } catch (err) {
    // Only a missing bucket justifies creation; auth/network errors surface.
    const name = (err as { name?: string })?.name ?? "";
    if (name !== "NotFound" && name !== "NoSuchBucket") throw err;
  }
  try {
    await client.send(
      new CreateBucketCommand({
        Bucket: bucket,
        ...(region === "us-east-1"
          ? {}
          : {
              CreateBucketConfiguration: {
                // AWS uses the legacy "EU" constraint for eu-west-1.
                LocationConstraint: (region === "eu-west-1"
                  ? "EU"
                  : region) as BucketLocationConstraint,
              },
            }),
      }),
    );
  } catch (err) {
    // Lost a create race against another writer: the bucket exists now.
    const name = (err as { name?: string })?.name ?? "";
    if (name !== "BucketAlreadyExists" && name !== "BucketAlreadyOwnedByYou") throw err;
  }
}

const SIGNED_URL_SECONDS = 300;

const s3Provider: StorageProvider = {
  name: "s3",
  async upload(dataUri, options = {}) {
    const match = /^data:([\s\S]*?);base64,([\s\S]*)$/.exec(dataUri);
    if (!match) throw new Error("S3 upload expects a data: URI");
    const [, contentType, base64] = match;
    const body = Buffer.from(base64, "base64");
    const extension = contentType.includes("pdf")
      ? "pdf"
      : contentType.includes("png")
        ? "png"
        : contentType.includes("webp")
          ? "webp"
          : "jpg";
    const folder = (options.folder ?? "reports").replace(/[^a-zA-Z0-9_-]/g, "_");
    const publicId = `${folder}/${Date.now().toString(36)}-${randomUUID()}.${extension}`;

    const { client, bucket, region } = s3Client();
    await ensureBucket(client, bucket, region);
    await client.send(
      new PutObjectCommand({
        Bucket: bucket,
        Key: publicId,
        Body: body,
        ContentLength: body.length,
        ContentType: contentType,
      }),
    );
    // Private object: the caller gets a short-lived signed URL, and should
    // re-sign on demand rather than store it.
    const secureUrl = await getSignedUrl(
      client,
      new GetObjectCommand({ Bucket: bucket, Key: publicId }),
      { expiresIn: SIGNED_URL_SECONDS },
    );
    return {
      public_id: publicId,
      secure_url: secureUrl,
      resource_type: "raw",
      format: extension,
      bytes: body.length,
      created_at: new Date().toISOString(),
    };
  },
  async destroy(publicId) {
    const { client, bucket } = s3Client();
    await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: publicId }));
    return { result: "ok" };
  },
  async signedReadUrl(publicId, options) {
    const { client, bucket } = s3Client();
    const ttl = Math.max(
      1,
      Math.min(SIGNED_URL_SECONDS, Math.floor(options?.ttlSeconds ?? SIGNED_URL_SECONDS)),
    );
    return getSignedUrl(client, new GetObjectCommand({ Bucket: bucket, Key: publicId }), {
      expiresIn: ttl,
    });
  },
};

const cloudinaryProvider: StorageProvider = {
  name: "cloudinary",
  upload: (dataUri, options) => cloudinaryUploader.upload(dataUri, options),
  destroy: (publicId, options) =>
    cloudinaryUploader.destroy(publicId, options as never) as Promise<{ result: string }>,
  // Short-lived signed URL (<= 300s) for authenticated Cloudinary assets.
  // Returns "" in fixtures mode or on signing error so callers fall back safely.
  async signedReadUrl(publicId, options) {
    if (fixturesEnabled() || !publicId?.trim()) return "";
    try {
      return cloudinarySignedReadUrl(publicId, {
        resourceType: options?.resourceType,
        format: options?.format,
        ttlSeconds: Math.min(options?.ttlSeconds ?? 300, 300),
      });
    } catch {
      return "";
    }
  },
};

/** The configured provider. Read per call, so a test can select one. */
export function storageProvider(): StorageProvider {
  return serverEnv.STORAGE_PROVIDER === "s3" ? s3Provider : cloudinaryProvider;
}

// --- Resumable-upload chunk staging (F-SU-30 remainder) -------------------
//
// When STORAGE_PROVIDER=s3, a new upload session records
// storageBackend="s3" and its chunk BYTES live in this bucket under
// uploads/<sessionId>/<index>.part; session metadata (including the
// received-index list) stays in Mongo. Sessions recorded as "mongo"
// (the default, and every pre-existing session with no field) keep
// their bytes in UploadChunk docs. Routing always follows the STORED
// field, never the live env, so flipping STORAGE_PROVIDER mid-flight
// cannot strand an in-progress session on the wrong backend.

export type ChunkStorageBackend = "mongo" | "s3";

/** Backend a NEW session is staged on, from the live configuration. */
export function activeChunkBackend(): ChunkStorageBackend {
  return serverEnv.STORAGE_PROVIDER === "s3" ? "s3" : "mongo";
}

/** Backend a session's bytes actually live on (legacy sessions: mongo). */
export function sessionChunkBackend(
  session: { storageBackend?: string | null } | null | undefined,
): ChunkStorageBackend {
  return session?.storageBackend === "s3" ? "s3" : "mongo";
}

/** Per-session chunk object key. Session ids are ObjectIds (24 hex). */
export function chunkObjectKey(sessionId: string, index: number): string {
  if (!/^[0-9a-fA-F]{24}$/.test(sessionId)) {
    throw new Error("Invalid upload session id for chunk key");
  }
  if (!Number.isSafeInteger(index) || index < 0) {
    throw new Error("Invalid chunk index for chunk key");
  }
  // Canonicalize case: routes accept mixed-case ObjectIds (Mongo resolves
  // them), but S3 keys are case-sensitive — always derive from lowercase.
  return `uploads/${sessionId.toLowerCase()}/${index}.part`;
}

export interface ChunkObjectStore {
  put(key: string, bytes: Uint8Array): Promise<void>;
  /** Null = no such object (incomplete session), never an empty success. */
  get(key: string): Promise<Uint8Array | null>;
  deleteMany(keys: string[]): Promise<void>;
}

async function putS3Object(key: string, bytes: Uint8Array): Promise<void> {
  const { client, bucket, region } = s3Client();
  await ensureBucket(client, bucket, region);
  await client.send(
    new PutObjectCommand({
      Bucket: bucket,
      Key: key,
      Body: bytes,
      ContentLength: bytes.byteLength,
      ContentType: "application/octet-stream",
    }),
  );
}

async function getS3Object(key: string): Promise<Uint8Array | null> {
  const { client, bucket } = s3Client();
  try {
    const out = await client.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
    if (!out.Body) return null;
    return new Uint8Array(await out.Body.transformToByteArray());
  } catch (err) {
    const name = (err as { name?: string })?.name ?? "";
    const status = (err as { $metadata?: { httpStatusCode?: number } })?.$metadata?.httpStatusCode;
    if (name === "NoSuchKey" || name === "NotFound" || name === "NoSuchBucket" || status === 404) {
      return null;
    }
    throw err;
  }
}

async function deleteS3Objects(keys: string[]): Promise<void> {
  const unique = [...new Set(keys)].filter(Boolean);
  if (unique.length === 0) return;
  const { client, bucket } = s3Client();
  // S3 delete is idempotent and the multi-object form caps at 1000 keys;
  // session chunk counts are far below that, but slice regardless.
  for (let i = 0; i < unique.length; i += 1000) {
    const out = await client.send(
      new DeleteObjectsCommand({
        Bucket: bucket,
        Delete: { Objects: unique.slice(i, i + 1000).map((Key) => ({ Key })), Quiet: true },
      }),
    );
    // DeleteObjects reports per-object failures in Errors without rejecting;
    // surface them so release/erasure callers retain retry information
    // instead of believing cleanup succeeded while bytes remain.
    const errors = out.Errors ?? [];
    if (errors.length > 0) {
      const codes = [...new Set(errors.map((e) => e.Code ?? "Unknown"))].join(",");
      throw new Error(`S3 bulk delete failed for ${errors.length} object(s): ${codes}`);
    }
  }
}

export const s3ChunkObjectStore: ChunkObjectStore = {
  put: putS3Object,
  get: getS3Object,
  deleteMany: deleteS3Objects,
};

/** Same shape as the old uploader, so call sites only change their import. */
export const storage = {
  upload: (dataUri: string, options?: StorageUploadOptions) =>
    storageProvider().upload(dataUri, options),
  destroy: (publicId: string, options?: Record<string, unknown>) =>
    storageProvider().destroy(publicId, options),
  signedReadUrl: (publicId: string, options?: SignedUrlOptions) =>
    storageProvider()
      .signedReadUrl(publicId, options)
      .catch(() => ""),
};
