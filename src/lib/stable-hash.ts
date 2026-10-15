/**
 * A tiny deterministic hash for MediClarity local codes (FNV-1a, 32-bit,
 * rendered as 8 hex characters).
 *
 * Not a security primitive: it exists so the same printed name always yields
 * the same local code on every surface, with no dependency and identical
 * output on client and server. Local codes are derived only from the name, so
 * they can never encode patient data.
 */
export function fnv1a32(value: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}
