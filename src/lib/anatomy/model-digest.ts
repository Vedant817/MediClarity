// SHA-256 pin verification for locally-picked anatomy model files
// (F-SU-66): only the exact pinned bytes may reach the GLTF parser —
// a same-named or tampered file must not render as a verified organ.

export async function sha256Hex(data: ArrayBuffer | Uint8Array): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", data));
  return Array.from(digest, (b) => b.toString(16).padStart(2, "0")).join("");
}

export async function matchesModelDigest(
  data: ArrayBuffer | Uint8Array,
  expectedSha256: string,
): Promise<boolean> {
  return (await sha256Hex(data)) === expectedSha256;
}
