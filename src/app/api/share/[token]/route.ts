import { after } from "next/server";
import { NextRequest } from "next/server";
import { hashShareToken, readPublicShare, writeAuditLog } from "@/lib/share";
import { shareUnlockCookieName } from "@/lib/share-security";
import { isValidShareToken } from "@/lib/share-token";

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ token: string }> },
) {
  const { token } = await params;
  const unlockCookie = isValidShareToken(token)
    ? (request.cookies.get(shareUnlockCookieName(hashShareToken(token)))?.value ?? null)
    : null;
  const data = await readPublicShare(token, { unlockCookie });
  if (!data) {
    return Response.json(
      { error: "Share link expired or unavailable" },
      { status: 410, headers: { "Cache-Control": "private, no-store" } },
    );
  }

  const forwarded = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  after(() =>
    writeAuditLog({
      action: "view",
      resourceId: String(data.report._id),
      resourceType: "report",
      ip: forwarded,
      userAgent: request.headers.get("user-agent"),
      metadata: { shareId: String(data.share._id) },
    }),
  );

  return Response.json(
    { report: data.report, labs: data.labs, expiresAt: data.share.expiresAt },
    { headers: { "Cache-Control": "private, no-store" } },
  );
}
