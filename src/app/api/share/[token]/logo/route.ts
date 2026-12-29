import { createHash } from "node:crypto";
import { NextRequest } from "next/server";
import { proxyBrandLogo } from "@/lib/brand-logo-proxy";
import { rateLimit } from "@/lib/rate-limit";
import { hashAuditIp, hashShareToken, readPublicShare } from "@/lib/share";
import { shareUnlockCookieName } from "@/lib/share-security";
import { isValidShareToken } from "@/lib/share-token";

export const runtime = "nodejs";

function clientIpKey(request: Request): string {
  const ip =
    request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
    request.headers.get("x-real-ip")?.trim() ||
    null;
  if (!ip) return "anon";
  return hashAuditIp(ip) ?? createHash("sha256").update(ip).digest("hex").slice(0, 16);
}

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ token: string }> },
) {
  const { token } = await params;
  if (!isValidShareToken(token)) return new Response(null, { status: 404 });

  const tokenHash = hashShareToken(token);
  const ipKey = clientIpKey(request);
  const limit = rateLimit(`share-logo:${ipKey}:${tokenHash}`, {
    capacity: 30,
    refillPerMinute: 30,
  });
  if (!limit.ok) {
    return Response.json(
      { error: "Too many requests" },
      { status: 429, headers: { "Retry-After": String(limit.retryAfterSeconds) } },
    );
  }

  try {
    const unlockCookie = request.cookies.get(shareUnlockCookieName(tokenHash))?.value ?? null;
    const data = await readPublicShare(token, { unlockCookie, recordView: false });
    if (!data?.brand?.logoUrl) return new Response(null, { status: 404 });

    const response = await proxyBrandLogo(data.brand.logoUrl);
    if (response.ok) {
      response.headers.set("Cache-Control", "private, max-age=300");
      response.headers.set("Vary", "Cookie");
    }
    return response;
  } catch {
    return Response.json({ error: "Logo unavailable" }, { status: 503 });
  }
}
