import { createHash, randomBytes } from "node:crypto";
import connectDB from "@/lib/db";
import ApiKey from "@/models/apiKey";
import ApiRateBucket from "@/models/apiRateBucket";
import { API_LIMITS } from "@/config/product";

function keyHash(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function currentMonth(): string {
  return new Date().toISOString().slice(0, 7);
}

export function generateApiKey(opts?: { sandbox?: boolean }): {
  rawKey: string;
  hash: string;
  prefix: string;
  sandbox: boolean;
} {
  const sandbox = Boolean(opts?.sandbox);
  const rawKey = `${sandbox ? "mc_sandbox_" : "mc_live_"}${randomBytes(32).toString("base64url")}`;
  return { rawKey, hash: keyHash(rawKey), prefix: rawKey.slice(0, 16), sandbox };
}

export async function authenticateApiKey(rawKey: string | null, endpoint: string) {
  if (
    !rawKey ||
    rawKey.length > 160 ||
    (!rawKey.startsWith("mc_live_") && !rawKey.startsWith("mc_sandbox_"))
  ) {
    return { ok: false as const, status: 401, error: "Invalid API key" };
  }

  await connectDB();
  const apiKey = await ApiKey.findOne({ keyHash: keyHash(rawKey), revokedAt: null });
  if (!apiKey) return { ok: false as const, status: 401, error: "Invalid API key" };

  // Sandbox keys authenticate but never meter: no rate bucket, no quota,
  // no provider calls are made for them (Goal 7/7 Lab API sandbox).
  if (apiKey.sandbox) {
    return { ok: true as const, apiKey, sandbox: true as const };
  }

  // Token bucket: refill from the elapsed time (atomic pipeline update; a
  // concurrent refill sees the newer updatedAt and adds ~0), then take one
  // token with a conditional decrement. The decrement is the only admission
  // point, so concurrent requests can never exceed the capacity.
  const now = new Date();
  const capacity = API_LIMITS.requestsPerMinute;
  await ApiRateBucket.updateOne(
    { apiKeyId: apiKey._id, endpoint },
    [
      {
        $set: {
          tokens: {
            $min: [
              capacity,
              {
                $add: [
                  { $ifNull: ["$tokens", capacity] },
                  {
                    $multiply: [
                      {
                        // Clamp elapsed at 0: concurrent refills can execute
                        // out of JS-clock order in Mongo, and a negative
                        // elapsed would SUBTRACT tokens (under-admission
                        // flake F-SU-12: 9 of 10 admitted under CI load).
                        $divide: [
                          {
                            $max: [0, { $subtract: [now, { $ifNull: ["$updatedAt", now] }] }],
                          },
                          60_000,
                        ],
                      },
                      capacity,
                    ],
                  },
                ],
              },
            ],
          },
          updatedAt: now,
        },
      },
    ],
    { upsert: true, updatePipeline: true },
  );
  const bucket = await ApiRateBucket.findOneAndUpdate(
    { apiKeyId: apiKey._id, endpoint, tokens: { $gte: 1 } },
    { $inc: { tokens: -1 } },
    { new: true },
  );
  if (!bucket) return { ok: false as const, status: 429, error: "Rate limit exceeded" };

  return { ok: true as const, apiKey, sandbox: false as const };
}

/**
 * Atomically roll over the UTC usage month if needed and consume 1 monthly API credit.
 * Safe under concurrent rollover requests (never resets an already-incremented new month).
 */
export async function consumeApiKeyQuota(apiKeyId: unknown) {
  await connectDB();
  const month = currentMonth();
  const key = await ApiKey.findOne({ _id: apiKeyId, revokedAt: null }).select({
    quota: 1,
    sandbox: 1,
    usageMonth: 1,
    monthlyUsage: 1,
  });
  if (!key) return { ok: false as const, status: 401, error: "Invalid API key" };
  if (key.sandbox) {
    return { ok: true as const, usageMonth: month, monthlyUsage: 0 };
  }
  // Atomically reset only if usageMonth is still behind current month.
  await ApiKey.updateOne(
    { _id: apiKeyId, usageMonth: { $ne: month } },
    { $set: { usageMonth: month, monthlyUsage: 0 } },
  );
  const updated = await ApiKey.findOneAndUpdate(
    {
      _id: apiKeyId,
      revokedAt: null,
      usageMonth: month,
      monthlyUsage: { $lt: key.quota },
    },
    { $inc: { monthlyUsage: 1 }, $set: { lastUsedAt: new Date() } },
    { new: true },
  );
  if (!updated) return { ok: false as const, status: 429, error: "Monthly quota exceeded" };
  return {
    ok: true as const,
    usageMonth: updated.usageMonth,
    monthlyUsage: updated.monthlyUsage,
  };
}

export async function authenticateAndMeterApiKey(rawKey: string | null, endpoint: string) {
  const authResult = await authenticateApiKey(rawKey, endpoint);
  if (!authResult.ok || authResult.sandbox) return authResult;
  const quota = await consumeApiKeyQuota(authResult.apiKey._id);
  if (!quota.ok) return quota;
  authResult.apiKey.usageMonth = quota.usageMonth;
  authResult.apiKey.monthlyUsage = quota.monthlyUsage;
  return authResult;
}
