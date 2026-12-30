import { auth } from "@clerk/nextjs/server";
import { z } from "zod";
import { NextResponse } from "next/server";
import { getConsentState, recordConsent } from "@/lib/consent";
import { CONSENT_KINDS } from "@/models/consentRecord";
import { hashAuditIp } from "@/lib/share";

export const runtime = "nodejs";

const consentBodySchema = z
  .object({
    kind: z.enum(CONSENT_KINDS),
    granted: z.boolean(),
  })
  .strict();

export async function GET() {
  const { userId } = await auth();
  if (!userId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const consents = await getConsentState(userId);
  return NextResponse.json({ consents });
}

export async function POST(request: Request) {
  const { userId } = await auth();
  if (!userId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const parsed = consentBodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid consent payload", details: parsed.error.flatten() },
      { status: 400 },
    );
  }
  if (parsed.data.kind === "essential_processing" && !parsed.data.granted) {
    return NextResponse.json(
      {
        error:
          "Essential processing cannot be withdrawn while your account exists — delete your account instead.",
        code: "ESSENTIAL_CONSENT_LOCKED",
      },
      { status: 422 },
    );
  }
  const forwardedFor = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? null;
  const entry = await recordConsent(userId, {
    kind: parsed.data.kind,
    granted: parsed.data.granted,
    source: "api",
    ipHash: hashAuditIp(forwardedFor),
    userAgent: request.headers.get("user-agent"),
  });
  return NextResponse.json({ consent: entry });
}
