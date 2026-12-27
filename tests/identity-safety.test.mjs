import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

function walk(d) {
  const o = [];
  for (const e of readdirSync(d, { withFileTypes: true })) {
    const f = join(d, e.name);
    if (e.isDirectory()) o.push(...walk(f));
    else if (/^route\.tsx?$/.test(e.name)) o.push(f);
  }
  return o;
}

test("no route trusts a client-supplied userId (N6 / P2.L)", () => {
  const routes = walk("src/app/api");
  const offenders = [];
  for (const file of routes) {
    const normalized = file.replaceAll("\\", "/");
    // Sessionless exceptions, each authenticated by its own mechanism:
    //   webhooks/stripe       provider signature
    //   webhooks/razorpay     provider signature
    //   v1/structure, v1/jobs, v1/hl7 API-key partner endpoints
    //   voice/context         worker service secret
    //   voice/usage           worker service secret
    //   share/[token]         signed share capability
    //   share/verify          token + passcode unlock gate (rate-limited, lockout)
    //   reminders/sweep       shared-secret cron, acts across users
    //   cron/retention        shared-secret cron, acts across users
    //   reminders/unsubscribe signed unsubscribe token, no session by design
    //   health                liveness/provider-readiness probe, no user data
    //   status                public component booleans only, no user data
    //   v1/openapi.json       public API contract description, no user data
    const forceOpen = [
      "webhooks/stripe",
      "webhooks/razorpay",
      "v1/structure",
      "v1/jobs",
      "v1/hl7",
      "voice/context",
      "voice/usage",
      "share/[token]",
      "share/verify",
      "reminders/sweep",
      "cron/retention",
      "reminders/unsubscribe",
      "/api/health/",
      "api/status/",
      "v1/openapi",
    ].some((path) => normalized.includes(path));
    if (forceOpen) continue;
    const src = readFileSync(file, "utf8");
    if (!/\bauth\s*\(/.test(src) && !/requireUser|requireAdmin/.test(src)) {
      offenders.push(file);
    }
  }
  assert.deepEqual(offenders, [], "routes missing server-side auth(): " + offenders.join(", "));
});

test("no request-derived userId can reach a model call without session", () => {
  const banned = [
    "body.userId",
    "body?.userId",
    "req.body.userId",
    "searchParams.get('userId')",
    "params.userId",
  ];
  const modes = banned.filter((token) => {
    const text = walk("src/app/api")
      .map((f) => readFileSync(f, "utf8"))
      .join("\n");
    return text.includes(token);
  });
  assert.deepEqual(modes, [], "banned pattern present: " + modes.join(", "));
});
