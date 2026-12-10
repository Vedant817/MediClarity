// Voice capability benchmark: signed verification vs trusting the payload.
//
//   node --experimental-strip-types scripts/benchmark-voice-auth.mjs
//
// Accuracy = forgery resistance: how many forged tokens each approach accepts.
// Latency is measured over the same tokens.

process.env.VOICE_CAPABILITY_SECRET = "v".repeat(40);
const { createVoiceCapability, verifyVoiceCapability } =
  await import("../../src/lib/voice-auth.ts");

const now = new Date("2026-01-01T00:00:00.000Z");
const { token, claims } = createVoiceCapability("user_1", "session_1", "en-IN", now);
const [header, payload, signature] = token.split(".");

// The naive alternative: decode the payload and trust its claims.
function decodeOnly(candidate) {
  const parts = candidate.split(".");
  if (parts.length !== 3) return null;
  try {
    const parsed = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
    return parsed.exp > Math.floor(now.getTime() / 1000) ? parsed : null;
  } catch {
    return null;
  }
}

const encode = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
const forgeries = [];
for (let index = 0; index < 500; index += 1) {
  // 1. Re-sign nothing: change a claim and keep the old signature.
  forgeries.push(`${header}.${encode({ ...claims, sub: `attacker_${index}` })}.${signature}`);
  // 2. Revive an expired claim by extending exp.
  forgeries.push(`${header}.${encode({ ...claims, exp: claims.exp + 3600 * 24 })}.${signature}`);
  // 3. Keep the payload, corrupt one signature character.
  const flipped = signature.slice(0, -1) + (signature.endsWith("A") ? "B" : "A");
  forgeries.push(`${header}.${payload}.${flipped}`);
}

const acceptedBySigned = forgeries.filter((candidate) =>
  verifyVoiceCapability(candidate, new Date(now.getTime() + 1000)),
).length;
const acceptedByDecode = forgeries.filter((candidate) => decodeOnly(candidate) !== null).length;

function time(label, fn, iterations = 50_000) {
  for (let index = 0; index < 1000; index += 1) fn();
  const start = performance.now();
  for (let index = 0; index < iterations; index += 1) fn();
  return {
    label,
    iterations,
    usPerOp: Number((((performance.now() - start) / iterations) * 1000).toFixed(3)),
  };
}
const later = new Date(now.getTime() + 1000);
const signedLatency = time("HMAC signed verify", () => verifyVoiceCapability(token, later));
const decodeLatency = time("decode-only verify", () => decodeOnly(token));

console.table([
  {
    approach: "decode payload only",
    forgeries: forgeries.length,
    accepted: acceptedByDecode,
    rate: `${((acceptedByDecode / forgeries.length) * 100).toFixed(1)}%`,
    decision: "DISCARD",
    usPerOp: decodeLatency.usPerOp,
  },
  {
    approach: "HMAC-SHA256 + timingSafeEqual",
    forgeries: forgeries.length,
    accepted: acceptedBySigned,
    rate: `${((acceptedBySigned / forgeries.length) * 100).toFixed(1)}%`,
    decision: "KEEP",
    usPerOp: signedLatency.usPerOp,
  },
]);
