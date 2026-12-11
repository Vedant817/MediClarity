// Find-or-create for the synthetic e2e user in the Clerk dev instance.
//
// The dev instance in .env requires email + username + password to create a
// user — email-only creation returns HTTP 422 `form_data_missing`
// ("[\"password\" \"username\"] data doesn't match user requirements set for
// this instance"), and adding only a password still fails on `["username"]`.
// So creation sends a synthetic username and a locally generated synthetic
// password over HTTPS to the Backend API. Neither is logged or persisted by
// the suite: later runs find the existing user and skip creation, and
// sign-in uses a Clerk ticket, not the password. No real person's
// credentials and no PHI are involved.
import { randomBytes } from "node:crypto";

type ClerkApiResult = { status: number; body: unknown };

function clerkErrorDetail(body: unknown): string {
  if (body && typeof body === "object") {
    const errors = (body as { errors?: Array<{ long_message?: string; message?: string }> }).errors;
    const first = errors?.[0];
    if (first?.long_message) return first.long_message;
    if (first?.message) return first.message;
  }
  return "";
}

async function clerkBackendRequest(
  secretKey: string,
  path: string,
  init?: { method?: string; body?: unknown },
): Promise<ClerkApiResult> {
  const response = await fetch(`https://api.clerk.com${path}`, {
    method: init?.method ?? "GET",
    headers: {
      Authorization: `Bearer ${secretKey}`,
      "Content-Type": "application/json",
    },
    body: init?.body === undefined ? undefined : JSON.stringify(init.body),
    signal: AbortSignal.timeout(30_000),
  });
  const body: unknown = await response.json().catch(() => null);
  return { status: response.status, body };
}

/** The raw Backend API returns a bare array for list endpoints. */
function userList(body: unknown): unknown[] {
  if (Array.isArray(body)) return body;
  const data = (body as { data?: unknown } | null)?.data;
  return Array.isArray(data) ? data : [];
}

/** Ensure the synthetic e2e user exists in the Clerk dev instance. */
export async function ensureE2eUser(secretKey: string, email: string): Promise<void> {
  const lookupPath = `/v1/users?email_address=${encodeURIComponent(email)}`;
  const found = await clerkBackendRequest(secretKey, lookupPath);
  if (found.status !== 200) {
    throw new Error(
      `Clerk user lookup failed (HTTP ${found.status}) ${clerkErrorDetail(found.body)}`.trim(),
    );
  }
  if (userList(found.body).length > 0) return;

  const password = `E2e!${randomBytes(18).toString("base64")}`;
  const created = await clerkBackendRequest(secretKey, "/v1/users", {
    method: "POST",
    body: {
      email_address: [email],
      username: "mediclarity_e2e",
      first_name: "E2E",
      last_name: "Tester",
      password,
    },
  });
  if (created.status === 200 || created.status === 201) return;

  // A parallel worker (or a previous run) may have created it first.
  const retry = await clerkBackendRequest(secretKey, lookupPath);
  if (retry.status === 200 && userList(retry.body).length > 0) return;

  throw new Error(
    `Clerk user creation failed (HTTP ${created.status}) ${clerkErrorDetail(created.body)}`.trim(),
  );
}
