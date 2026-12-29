import { createHash } from "node:crypto";
import { z } from "zod";
import connectDB from "@/lib/db";
import { serverEnv } from "@/lib/env";
import { rateLimit } from "@/lib/rate-limit";
import { hashAuditIp, hashShareToken } from "@/lib/share";
import {
  isShareLocked,
  MAX_SHARE_PIN_ATTEMPTS,
  SHARE_PIN_LOCKOUT_MS,
  shareUnlockCookieName,
  signShareUnlockCookie,
  verifySharePasscode,
} from "@/lib/share-security";
import { isValidShareToken } from "@/lib/share-token";
import { systemRepos } from "@/server/repositories";

const verifySchema = z.object({
  token: z.string().min(1),
  passcode: z.string().min(1).max(32),
});

const UNLOCK_COOKIE_MAX_AGE_MS = 24 * 60 * 60 * 1000;

function clientIpKey(request: Request): string {
  const ip =
    request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
    request.headers.get("x-real-ip")?.trim() ||
    null;
  if (!ip) return "anon";
  return hashAuditIp(ip) ?? createHash("sha256").update(ip).digest("hex").slice(0, 16);
}

export async function POST(request: Request) {
  const parsed = verifySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success || !isValidShareToken(parsed.data.token)) {
    return Response.json({ error: "Invalid verification request" }, { status: 400 });
  }

  const { token, passcode } = parsed.data;
  const tokenHash = hashShareToken(token);
  const ipKey = clientIpKey(request);

  const limit = rateLimit(`share-verify:${ipKey}:${tokenHash}`, {
    capacity: 10,
    refillPerMinute: 10,
  });
  if (!limit.ok) {
    return Response.json(
      { error: "Too many verification attempts. Please wait and try again." },
      { status: 429, headers: { "Retry-After": String(limit.retryAfterSeconds) } },
    );
  }

  const secret = serverEnv.AUDIT_HASH_SECRET;
  if (!secret) {
    return Response.json(
      { error: "Share verification is temporarily unavailable" },
      { status: 503 },
    );
  }

  await connectDB();
  const now = new Date();
  const share = await systemRepos.sharesByTokenHash
    .findOne({
      tokenHash,
      expiresAt: { $gt: now },
      revokedAt: null,
    })
    .select({
      _id: 1,
      expiresAt: 1,
      pinHash: 1,
      failedAttempts: 1,
      lockedUntil: 1,
      maxViews: 1,
      viewCount: 1,
    })
    .lean<{
      _id: unknown;
      expiresAt: Date;
      pinHash?: string;
      failedAttempts?: number;
      lockedUntil?: Date | null;
      maxViews?: number | null;
      viewCount?: number;
    }>()
    .exec();

  if (!share) {
    return Response.json({ error: "Share link expired or unavailable" }, { status: 410 });
  }

  if (
    share.maxViews !== undefined &&
    share.maxViews !== null &&
    (share.viewCount ?? 0) >= share.maxViews
  ) {
    return Response.json({ error: "Share link is no longer available" }, { status: 410 });
  }

  if (isShareLocked(share, now)) {
    const retryAfterSeconds = Math.max(
      1,
      Math.ceil((new Date(share.lockedUntil!).getTime() - now.getTime()) / 1000),
    );
    return Response.json(
      { error: "Too many incorrect attempts. Try again later." },
      { status: 423, headers: { "Retry-After": String(retryAfterSeconds) } },
    );
  }

  if (!share.pinHash) {
    return Response.json({ ok: true });
  }

  const verified = verifySharePasscode(passcode.trim(), share.pinHash);
  if (!verified) {
    // If a previous lockout already expired, reset atomically and start counting at 1.
    const expiredReset =
      share.lockedUntil && new Date(share.lockedUntil).getTime() <= now.getTime()
        ? await systemRepos.sharesByTokenHash
            .findOneAndUpdate(
              { _id: share._id, lockedUntil: { $lte: now } },
              { $set: { failedAttempts: 1, lockedUntil: null } },
              { new: true },
            )
            .select({ failedAttempts: 1 })
            .lean<{ failedAttempts?: number }>()
            .exec()
        : null;

    const updated =
      expiredReset ??
      (await systemRepos.sharesByTokenHash
        .findOneAndUpdate(
          {
            _id: share._id,
            $or: [
              { lockedUntil: null },
              { lockedUntil: { $exists: false } },
              { lockedUntil: { $lte: now } },
            ],
          },
          { $inc: { failedAttempts: 1 } },
          { new: true },
        )
        .select({ failedAttempts: 1 })
        .lean<{ failedAttempts?: number }>()
        .exec());

    if (!updated) {
      return Response.json(
        { error: "Too many incorrect attempts. Try again later." },
        { status: 423, headers: { "Retry-After": String(Math.ceil(SHARE_PIN_LOCKOUT_MS / 1000)) } },
      );
    }

    const attempts = updated.failedAttempts ?? 1;
    if (attempts >= MAX_SHARE_PIN_ATTEMPTS) {
      const lockedUntil = new Date(now.getTime() + SHARE_PIN_LOCKOUT_MS);
      await systemRepos.sharesByTokenHash.updateOne({ _id: share._id }, { $set: { lockedUntil } });
      const retryAfterSeconds = Math.ceil(SHARE_PIN_LOCKOUT_MS / 1000);
      return Response.json(
        { error: "Too many incorrect attempts. Try again later." },
        { status: 423, headers: { "Retry-After": String(retryAfterSeconds) } },
      );
    }

    return Response.json(
      {
        error: "Incorrect passcode",
        remainingAttempts: Math.max(0, MAX_SHARE_PIN_ATTEMPTS - attempts),
      },
      { status: 401 },
    );
  }

  await systemRepos.sharesByTokenHash.updateOne(
    { _id: share._id },
    { $set: { failedAttempts: 0, lockedUntil: null } },
  );

  const cookieExpiresMs = Math.min(
    new Date(share.expiresAt).getTime(),
    now.getTime() + UNLOCK_COOKIE_MAX_AGE_MS,
  );
  const maxAgeSeconds = Math.max(1, Math.floor((cookieExpiresMs - now.getTime()) / 1000));
  const cookieValue = signShareUnlockCookie(tokenHash, secret, cookieExpiresMs);
  const cookieName = shareUnlockCookieName(tokenHash);
  const cookieParts = [
    `${cookieName}=${cookieValue}`,
    "HttpOnly",
    "SameSite=Strict",
    // Cookie name is already scoped to tokenHash; Path=/ ensures browsers send it
    // to both /share/<token> and /api/share/<token>.
    "Path=/",
    `Max-Age=${maxAgeSeconds}`,
  ];
  if (serverEnv.NODE_ENV === "production") {
    cookieParts.push("Secure");
  }

  return new Response(JSON.stringify({ ok: true }), {
    status: 200,
    headers: {
      "Content-Type": "application/json",
      "Set-Cookie": cookieParts.join("; "),
    },
  });
}
