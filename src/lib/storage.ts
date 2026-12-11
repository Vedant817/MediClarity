// P6: one storage interface, two providers.
//
// Cloudinary stays the default; a self-hosted S3-compatible store (MinIO,
// SeaweedFS, AWS S3) is selected with STORAGE_PROVIDER=s3. The measured reason
// (docs/research/FEATURES.md): a local S3 API answers in ~9 ms where the vendor
// takes ~1067 ms, ~99% of it network. Objects are stored privately and handed
// out as short-lived signed URLs.
//
// Dependency note (F-SU-04): the decode-uri-component security override in
// package.json is ESM-only and breaks query-string@7's CJS parse. Pinned
// minio@8.0.7 calls only qs.stringify (dist/main/internal/client.js), and
// tests/integration/s3-storage.test.mjs pins that contract - re-check on
// every minio bump.

import { Client } from "minio";
import { serverEnv } from "./env.ts";
import {
  uploader as cloudinaryUploader,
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

export type StorageProvider = {
  readonly name: "cloudinary" | "s3";
  upload(dataUri: string, options?: StorageUploadOptions): Promise<StoredFile>;
  destroy(publicId: string, options?: Record<string, unknown>): Promise<{ result: string }>;
};

function s3Client(): { client: Client; bucket: string } {
  const endpoint = serverEnv.S3_ENDPOINT;
  const bucket = serverEnv.S3_BUCKET;
  const accessKey = serverEnv.S3_ACCESS_KEY_ID;
  const secretKey = serverEnv.S3_SECRET_ACCESS_KEY;
  if (!endpoint || !bucket || !accessKey || !secretKey) {
    throw new Error(
      "S3 storage is selected but S3_ENDPOINT/S3_BUCKET/S3_ACCESS_KEY_ID/S3_SECRET_ACCESS_KEY are not configured",
    );
  }
  const url = new URL(endpoint);
  const client = new Client({
    endPoint: url.hostname,
    port: url.port ? Number(url.port) : url.protocol === "https:" ? 443 : 80,
    useSSL: url.protocol === "https:",
    accessKey,
    secretKey,
    region: serverEnv.S3_REGION ?? "us-east-1",
    pathStyle: true,
  });
  return { client, bucket };
}

const SIGNED_URL_SECONDS = 60 * 60;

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
    const publicId = `${folder}/${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}.${extension}`;

    const { client, bucket } = s3Client();
    if (!(await client.bucketExists(bucket))) await client.makeBucket(bucket);
    await client.putObject(bucket, publicId, body, body.length, {
      "Content-Type": contentType,
    });
    // Private object: the caller gets a short-lived signed URL, and should
    // re-sign on demand rather than store it.
    const secureUrl = await client.presignedGetObject(bucket, publicId, SIGNED_URL_SECONDS);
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
    await client.removeObject(bucket, publicId);
    return { result: "ok" };
  },
};

const cloudinaryProvider: StorageProvider = {
  name: "cloudinary",
  upload: (dataUri, options) => cloudinaryUploader.upload(dataUri, options),
  destroy: (publicId, options) =>
    cloudinaryUploader.destroy(publicId, options as never) as Promise<{ result: string }>,
};

/** The configured provider. Read per call, so a test can select one. */
export function storageProvider(): StorageProvider {
  return serverEnv.STORAGE_PROVIDER === "s3" ? s3Provider : cloudinaryProvider;
}

/** Same shape as the old uploader, so call sites only change their import. */
export const storage = {
  upload: (dataUri: string, options?: StorageUploadOptions) =>
    storageProvider().upload(dataUri, options),
  destroy: (publicId: string, options?: Record<string, unknown>) =>
    storageProvider().destroy(publicId, options),
};
