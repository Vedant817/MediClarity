// P5 T5.6 — the analytics allowlist is the PHI boundary.
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  durationBucket,
  errorClassOf,
  EVENT_SPECS,
  track,
  validateEvent,
} from "../src/lib/analytics.ts";

/** A minimal valid payload for one event, from its own spec. */
function minimal(event) {
  const props = {};
  for (const [key, rule] of Object.entries(EVENT_SPECS[event])) {
    if (rule.type === "string") props[key] = rule.enum ? rule.enum[0] : "x";
    else if (rule.type === "number") props[key] = rule.min ?? 1;
    else props[key] = true;
  }
  return props;
}

test("every allowlisted event validates with its own minimal payload", () => {
  for (const event of Object.keys(EVENT_SPECS)) {
    const result = validateEvent(event, minimal(event));
    assert.equal(result.ok, true, `${event}: ${result.ok ? "" : result.errors.join("; ")}`);
  }
});

test("an unknown event is rejected", () => {
  assert.equal(validateEvent("page_view", {}).ok, false);
  assert.equal(validateEvent("$autocapture", {}).ok, false);
});

test("non-allowlisted properties are rejected", () => {
  for (const props of [
    { success: true, hemoglobin: 5 },
    { success: true, testName: "Hb" },
    { success: true, patientName: "Asha" },
    { success: true, value: 13.2 },
  ]) {
    const result = validateEvent("report_processed", props);
    assert.equal(result.ok, false);
    assert.match(result.errors.join(" "), /not allowlisted/);
  }
});

test("types, enums, ranges and required properties are enforced", () => {
  assert.equal(validateEvent("report_processed", { success: "yes" }).ok, false);
  assert.equal(validateEvent("report_processed", { success: true, pages: "3" }).ok, false);
  assert.equal(validateEvent("report_processed", { success: true, pages: -1 }).ok, false);
  assert.equal(validateEvent("report_processed", { success: true, pages: 1e9 }).ok, false);
  assert.equal(validateEvent("report_processed", { success: true, modality: "fax" }).ok, false);
  assert.equal(validateEvent("report_processed", {}).ok, false, "success is required");
  assert.equal(validateEvent("report_processed", { success: true }).ok, true);
});

test("a value that looks like PII is rejected even on an allowlisted key", () => {
  const result = validateEvent("report_failed", { errorClass: "failed for asha@example.in" });
  assert.equal(result.ok, false);
  assert.match(result.errors.join(" "), /must be one of/);
});

test("track sends only validated data, with a hashed person id", async () => {
  const sent = [];
  const transport = async (payload) => {
    sent.push(payload);
    return true;
  };
  const ok = await track(
    "report_processed",
    { success: true, pages: 2, durationBucket: "10_30s" },
    { distinctId: "user_123", secret: "test-secret", transport },
  );
  assert.equal(ok, true);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].event, "report_processed");
  assert.match(sent[0].distinctId, /^hmac:[0-9a-f]{16}$/);
  assert.ok(!JSON.stringify(sent[0]).includes("user_123"));
  assert.deepEqual(sent[0].properties, { success: true, pages: 2, durationBucket: "10_30s" });
});

test("track drops invalid events without calling the transport", async () => {
  let calls = 0;
  const transport = async () => {
    calls += 1;
    return true;
  };
  assert.equal(
    await track(
      "report_processed",
      { success: true, hemoglobin: 5 },
      {
        distinctId: "u",
        secret: "s",
        transport,
      },
    ),
    false,
  );
  assert.equal(calls, 0);
});

test("track fails closed without a secret or a transport", async () => {
  const transport = async () => true;
  assert.equal(
    await track("signup_completed", {}, { distinctId: "u", secret: "", transport }),
    false,
  );
  // No POSTHOG_API_KEY in the test environment: the default transport is null.
  assert.equal(await track("signup_completed", {}, { distinctId: "u", secret: "s" }), false);
  // A transport that throws never breaks the caller.
  assert.equal(
    await track(
      "signup_completed",
      {},
      {
        distinctId: "u",
        secret: "s",
        transport: async () => {
          throw new Error("network down");
        },
      },
    ),
    false,
  );
});

test("duration buckets are short and non-identifying", () => {
  assert.equal(durationBucket(1_000), "under_10s");
  assert.equal(durationBucket(10_000), "10_30s");
  assert.equal(durationBucket(30_000), "30_60s");
  assert.equal(durationBucket(90_000), "over_60s");
});

test("every string property is a closed enum", () => {
  for (const [event, spec] of Object.entries(EVENT_SPECS)) {
    for (const [key, rule] of Object.entries(spec)) {
      if (rule.type === "string") assert.ok(rule.enum, `${event}.${key} must be an enum`);
    }
  }
});

test("errorClassOf never forwards an arbitrary message or name", () => {
  assert.equal(errorClassOf(new TypeError("Asha Verma")), "TypeError");
  assert.equal(errorClassOf(new Error("x")), "Error");
  assert.equal(errorClassOf("a string"), "Unknown");
  assert.equal(errorClassOf(null), "Unknown");
});
