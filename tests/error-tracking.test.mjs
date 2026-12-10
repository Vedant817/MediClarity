// P5 T5.5 — a thrown error must reach error tracking scrubbed.
import assert from "node:assert/strict";
import { test } from "node:test";

import { initErrorTracking, scrubBreadcrumb, scrubErrorEvent } from "../src/lib/error-tracking.ts";

/** An event shaped like what the Sentry SDK hands to beforeSend. */
function thrownEvent() {
  return {
    message: "failed for asha@example.in from +91 98765 43210",
    user: { id: "user_123", email: "asha@example.in", ip_address: "203.0.113.7" },
    request: {
      method: "POST",
      url: "https://app.example/api/reports?token=supersecret",
      headers: { authorization: "Bearer sekret", cookie: "session=abc" },
      data: { patient: "Asha Verma" },
    },
    extra: {
      patientName: "Asha Verma",
      phone: "9876543210",
      note: "mail me@x.in",
      count: 3,
    },
    contexts: { profile: { name: "Asha Verma", dob: "1985-03-14" } },
    tags: { userId: "user_123" },
    breadcrumbs: [
      { message: "clicked for asha@example.in", data: { phone: "9876543210" } },
      { category: "http", data: { url: "https://x.in/?aadhaar=1234 5678 9012" } },
    ],
    exception: {
      values: [
        {
          type: "Error",
          value: "boom 9876543210",
          stacktrace: {
            frames: [
              {
                filename: "src/app/api/x/route.ts",
                context_line: "const email = 'asha@example.in';",
                pre_context: ["const phone = '9876543210';"],
              },
            ],
          },
        },
      ],
    },
  };
}

test("a thrown error event is scrubbed before it leaves the process", () => {
  const original = thrownEvent();
  const scrubbed = scrubErrorEvent(original);
  const serialized = JSON.stringify(scrubbed);

  for (const leak of [
    "asha@example.in",
    "9876543210",
    "user_123",
    "Asha Verma",
    "203.0.113.7",
    "supersecret",
    "Bearer sekret",
    "session=abc",
    "me@x.in",
    "1985-03-14",
    "1234 5678 9012",
  ]) {
    assert.ok(!serialized.includes(leak), `leaked ${leak}: ${serialized}`);
  }

  // The useful shape survives.
  assert.equal(scrubbed.request.url, "https://app.example/api/reports");
  assert.equal(scrubbed.request.method, "POST");
  assert.equal(scrubbed.extra.count, 3);
  assert.equal(
    scrubbed.exception.values[0].stacktrace.frames[0].filename,
    "src/app/api/x/route.ts",
  );
  assert.match(scrubbed.exception.values[0].value, /REDACTED/);

  // The input event is not mutated.
  assert.equal(original.user.id, "user_123");
  assert.equal(original.extra.patientName, "Asha Verma");
});

test("a breadcrumb keeps its category but loses its content", () => {
  const scrubbed = scrubBreadcrumb({
    category: "http",
    message: "GET asha@example.in",
    data: { phone: "9876543210", status: 500 },
  });
  assert.equal(scrubbed.category, "http");
  assert.equal(scrubbed.data.status, 500);
  const serialized = JSON.stringify(scrubbed);
  assert.ok(!serialized.includes("asha@example.in"));
  assert.ok(!serialized.includes("9876543210"));
});

test("error tracking is disabled without a DSN", async () => {
  const result = await initErrorTracking();
  assert.equal(result.started, false);
  assert.match(result.reason ?? "", /SENTRY_DSN/);
});
