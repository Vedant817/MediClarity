// P6 T6.4: the daily sweep endpoint, for a cron host.
//
// Fail-closed: without REMINDER_SECRET the route refuses, and a request must
// carry the matching secret in `x-reminder-secret`. The sweep itself is
// idempotent, so a retried cron call cannot send twice.

import { clerkClient } from "@clerk/nextjs/server";
import { timingSafeEqual } from "node:crypto";
import connectDB from "@/lib/db";
import { serverEnv } from "@/lib/env";
import { resendTransport } from "@/lib/email";
import { sweepRetestReminders } from "@/lib/retest-sweep";
import { getAppUrl } from "@/lib/stripe";

function sameSecret(given: string | null, expected: string): boolean {
  if (!given) return false;
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

async function primaryEmail(userId: string): Promise<string | null> {
  const client = await clerkClient();
  const user = await client.users.getUser(userId);
  const primary = user.emailAddresses.find((address) => address.id === user.primaryEmailAddressId);
  return primary?.emailAddress ?? user.emailAddresses[0]?.emailAddress ?? null;
}

export async function POST(request: Request) {
  const secret = serverEnv.REMINDER_SECRET;
  if (!secret) return Response.json({ error: "Reminders are not configured" }, { status: 503 });
  if (!sameSecret(request.headers.get("x-reminder-secret"), secret)) {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }
  const apiKey = serverEnv.RESEND_API_KEY;
  const from = serverEnv.EMAIL_FROM;
  const transport = apiKey && from ? resendTransport({ apiKey, from }) : null;

  await connectDB();
  const result = await sweepRetestReminders({
    transport,
    resolveEmail: primaryEmail,
    secret,
    appUrl: getAppUrl(),
  });
  return Response.json(result);
}
