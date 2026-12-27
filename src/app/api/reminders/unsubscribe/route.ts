// P6 T6.4: one-click unsubscribe, no session needed.
//
// GET serves the link in the email; POST serves RFC 8058 one-click
// (List-Unsubscribe-Post). The signed token names the reminder, so the route
// never trusts a bare id and never needs the user to sign in.

import connectDB from "@/lib/db";
import { verifyUnsubscribe } from "@/lib/reminder-token";
import { serverEnv } from "@/lib/env";
import { systemRepos } from "@/server/repositories";

function page(title: string, message: string, status: number): Response {
  return new Response(
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${title}</title></head><body style="font-family:system-ui;max-width:36rem;margin:4rem auto;padding:0 1rem"><h1>${title}</h1><p>${message}</p><p style="color:#475569">MediClarity is information only and not medical advice.</p></body></html>`,
    { status, headers: { "content-type": "text/html; charset=utf-8" } },
  );
}

async function unsubscribe(token: string | null): Promise<Response> {
  const secret = serverEnv.REMINDER_SECRET;
  if (!secret) return page("Unsubscribe", "Unsubscribing is not available right now.", 503);
  const reminderId = token
    ? verifyUnsubscribe(token, secret) ||
      (serverEnv.REMINDER_SECRET_PREVIOUS
        ? verifyUnsubscribe(token, serverEnv.REMINDER_SECRET_PREVIOUS)
        : null)
    : null;
  if (!reminderId) {
    return page("Unsubscribe", "This unsubscribe link is not valid.", 400);
  }
  await connectDB();
  const updated = await systemRepos.remindersById.disableBySignedId(reminderId);
  if (!updated) return page("Unsubscribe", "This reminder no longer exists.", 404);
  return page(
    "Unsubscribed",
    "You will not receive more retest reminder emails. You can turn them back on in MediClarity.",
    200,
  );
}

export async function GET(request: Request) {
  const token = new URL(request.url).searchParams.get("token");
  return unsubscribe(token);
}

export async function POST(request: Request) {
  const token = new URL(request.url).searchParams.get("token");
  return unsubscribe(token);
}
