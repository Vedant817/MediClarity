// T2.3 follow-up — real `@aws-sdk/client-kms` adapter behind `AwsKmsClientLike`.
//
// `AwsKms` (see kms.ts) wraps/unwraps a caller-supplied DEK, so the SDK mapping
// is Encrypt/Decrypt (ADR-0034) — GenerateDataKey cannot wrap an existing DEK.
// The adapter is a thin, sender-injectable mapping layer: tests inject a fake
// sender, production wiring constructs a real `KMSClient`. SDK errors propagate
// to `AwsKms`, which maps them to a generic `CryptoError` (no credential or
// response detail leaks). No credentials or key material are logged here.

import { DecryptCommand, EncryptCommand, KMSClient } from "@aws-sdk/client-kms";
import type { DecryptCommandOutput, EncryptCommandOutput } from "@aws-sdk/client-kms";

import { serverEnv } from "../../lib/env.ts";
import type { AwsKmsClientLike } from "./kms.ts";
import { CryptoError } from "./types.ts";

/** ADR-0034 target region when `AWS_KMS_REGION` is unset. */
export const DEFAULT_AWS_KMS_REGION = "ap-south-1";

/**
 * Minimal structural view of the AWS SDK v3 sender surface this adapter needs.
 * A real `KMSClient` satisfies it; tests inject a fake `send`.
 */
export interface AwsKmsCommandSender {
  send(command: EncryptCommand): Promise<EncryptCommandOutput>;
  send(command: DecryptCommand): Promise<DecryptCommandOutput>;
}

export interface AwsKmsCredentials {
  accessKeyId: string;
  secretAccessKey: string;
  sessionToken?: string;
}

/** Maps `AwsKmsClientLike` encrypt/decrypt calls onto SDK commands. */
export class AwsKmsSdkAdapter implements AwsKmsClientLike {
  private readonly sender: AwsKmsCommandSender;

  constructor(sender: AwsKmsCommandSender) {
    if (!sender || typeof sender.send !== "function") {
      throw new CryptoError(
        "KMS_CONFIG_ERROR",
        "AwsKmsSdkAdapter requires an AWS SDK command sender",
      );
    }
    this.sender = sender;
  }

  async encrypt(input: {
    KeyId: string;
    Plaintext: Uint8Array;
    EncryptionContext?: Record<string, string>;
  }): Promise<{ CiphertextBlob?: Uint8Array; KeyId?: string }> {
    const output = await this.sender.send(
      new EncryptCommand({
        KeyId: input.KeyId,
        Plaintext: input.Plaintext,
        ...(input.EncryptionContext ? { EncryptionContext: input.EncryptionContext } : {}),
      }),
    );
    return { CiphertextBlob: output.CiphertextBlob, KeyId: output.KeyId };
  }

  async decrypt(input: {
    KeyId?: string;
    CiphertextBlob: Uint8Array;
    EncryptionContext?: Record<string, string>;
  }): Promise<{ Plaintext?: Uint8Array; KeyId?: string }> {
    const output = await this.sender.send(
      new DecryptCommand({
        CiphertextBlob: input.CiphertextBlob,
        ...(input.KeyId ? { KeyId: input.KeyId } : {}),
        ...(input.EncryptionContext ? { EncryptionContext: input.EncryptionContext } : {}),
      }),
    );
    return { Plaintext: output.Plaintext, KeyId: output.KeyId };
  }
}

export interface CreateAwsKmsClientLikeOptions {
  region?: string;
  credentials?: AwsKmsCredentials;
  /** Test seam: wrap this sender instead of constructing a real `KMSClient`. */
  sender?: AwsKmsCommandSender;
}

function assertCredentials(credentials?: AwsKmsCredentials): AwsKmsCredentials {
  const accessKeyId = credentials?.accessKeyId?.trim();
  const secretAccessKey = credentials?.secretAccessKey?.trim();
  if (!accessKeyId || !secretAccessKey) {
    throw new CryptoError(
      "KMS_CONFIG_ERROR",
      "AWS KMS SDK client requires explicit accessKeyId and secretAccessKey credentials",
    );
  }
  const sessionToken = credentials?.sessionToken?.trim();
  return {
    accessKeyId,
    secretAccessKey,
    ...(sessionToken ? { sessionToken } : {}),
  };
}

/**
 * Build an `AwsKmsClientLike` from explicit options. Without an injected
 * `sender` this constructs a real `KMSClient` with explicit credentials only —
 * the SDK default credential chain (shared config, IMDS, ...) is never used,
 * so a deployment cannot silently pick up ambient cloud credentials.
 */
export function createAwsKmsClientLike(
  options: CreateAwsKmsClientLikeOptions = {},
): AwsKmsClientLike {
  if (options.sender) {
    return new AwsKmsSdkAdapter(options.sender);
  }
  const region = options.region?.trim() || DEFAULT_AWS_KMS_REGION;
  const credentials = assertCredentials(options.credentials);
  const client = new KMSClient({ region, credentials });
  return new AwsKmsSdkAdapter(client);
}

export interface CreateAwsKmsClientLikeFromEnvOptions {
  region?: string;
  /** Test seam forwarded to `createAwsKmsClientLike`; skips env credentials. */
  sender?: AwsKmsCommandSender;
}

/**
 * Build an `AwsKmsClientLike` from `serverEnv` (`AWS_KMS_*`). Fail-closed:
 * both `AWS_KMS_ACCESS_KEY_ID` and `AWS_KMS_SECRET_ACCESS_KEY` must be set
 * (a session token may accompany them, never replace them). Variable values
 * are never included in errors.
 */
export function createAwsKmsClientLikeFromEnv(
  options: CreateAwsKmsClientLikeFromEnvOptions = {},
): AwsKmsClientLike {
  if (options.sender) {
    return new AwsKmsSdkAdapter(options.sender);
  }
  const accessKeyId = serverEnv.AWS_KMS_ACCESS_KEY_ID?.trim();
  const secretAccessKey = serverEnv.AWS_KMS_SECRET_ACCESS_KEY?.trim();
  const sessionToken = serverEnv.AWS_KMS_SESSION_TOKEN?.trim();
  if (sessionToken && (!accessKeyId || !secretAccessKey)) {
    throw new CryptoError(
      "KMS_CONFIG_ERROR",
      "AWS_KMS_SESSION_TOKEN requires AWS_KMS_ACCESS_KEY_ID and AWS_KMS_SECRET_ACCESS_KEY",
    );
  }
  if (!accessKeyId || !secretAccessKey) {
    throw new CryptoError(
      "KMS_CONFIG_ERROR",
      "AWS_KMS_ACCESS_KEY_ID and AWS_KMS_SECRET_ACCESS_KEY are required to construct the AWS KMS SDK client",
    );
  }
  return createAwsKmsClientLike({
    region: options.region ?? serverEnv.AWS_KMS_REGION,
    credentials: {
      accessKeyId,
      secretAccessKey,
      ...(sessionToken ? { sessionToken } : {}),
    },
  });
}
