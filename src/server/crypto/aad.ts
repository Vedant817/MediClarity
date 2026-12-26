// T2.3 — Canonical AAD construction for AES-256-GCM envelope encryption.
//
// Format: `${orgId}|${collection}|${field}|${docId}|${schemaVersion}`
// Binding the ciphertext to its tenant, collection, field, document ID, and
// schema version prevents ciphertext transplantation across rows, columns, or
// tenants. Delimiter characters inside components are rejected so distinct
// tuples can never collide on the same serialized AAD.

import { CryptoError, assertPositiveSafeInt } from "./types.ts";
import type { AadContext } from "./types.ts";

function assertAadSegment(value: string, name: string): string {
  if (typeof value !== "string" || value.length === 0 || value.trim().length === 0) {
    throw new CryptoError("INVALID_AAD", `AAD ${name} must be a non-empty string`);
  }
  if (value.includes("|") || value.includes("\0") || value.includes("\r") || value.includes("\n")) {
    throw new CryptoError("INVALID_AAD", `AAD ${name} must not contain delimiter or control chars`);
  }
  return value;
}

export function buildAad(context: AadContext): string {
  const orgId = assertAadSegment(context.orgId, "orgId");
  const collection = assertAadSegment(context.collection, "collection");
  const field = assertAadSegment(context.field, "field");
  const docId = assertAadSegment(context.docId, "docId");
  const schemaVersion = assertPositiveSafeInt(context.schemaVersion, "AAD schemaVersion");
  return `${orgId}|${collection}|${field}|${docId}|${schemaVersion}`;
}

export function buildAadBuffer(context: AadContext): Buffer {
  return Buffer.from(buildAad(context), "utf8");
}
