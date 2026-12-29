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
