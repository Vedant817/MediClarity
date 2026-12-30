// ADR-0028: POST /api/account/profile-snapshot materializes the
// display-profile cookie from the server-side Clerk user; anonymous
// calls are refused. Identity stub comes from @clerk/nextjs/server
// (tests/integration/stubs/clerk-auth.mjs) — currentUser() there
// returns { userId, orgId } with no profile fields, so the snapshot
// fields are null but the cookie must still be set.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { setSession } from "./stubs/clerk-auth.mjs";

after(() => {
  setSession(null);
});

test("authenticated POST sets the mc_profile cookie", async () => {
  setSession("user_snapshot");
  const { POST } = await import("../../src/app/api/account/profile-snapshot/route.ts");
  const res = await POST();
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { ok: true });
  const setCookie = res.headers.get("set-cookie") ?? "";
  assert.match(setCookie, /^mc_profile=/);
  assert.match(setCookie, /HttpOnly/);
  assert.match(setCookie, /Max-Age=604800/);
});

test("anonymous POST is refused with 401", async () => {
  setSession(null);
  const { POST } = await import("../../src/app/api/account/profile-snapshot/route.ts");
  const res = await POST();
  assert.equal(res.status, 401);
});
