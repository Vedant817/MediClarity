import assert from "node:assert/strict";
import { test } from "node:test";

import { RESEND_DEV_SANDBOX_FROM, resolveEmailConfig } from "../src/lib/email.ts";

test("resolveEmailConfig uses Resend sandbox sender in non-prod and fails closed in prod without EMAIL_FROM", () => {
  assert.equal(
    resolveEmailConfig({ apiKey: "", from: "a@example.com", nodeEnv: "development" }),
    null,
  );

  const dev = resolveEmailConfig({ apiKey: "re_test_placeholder", nodeEnv: "development" });
  assert.deepEqual(dev, {
    apiKey: "re_test_placeholder",
    from: RESEND_DEV_SANDBOX_FROM,
    usingSandboxSender: true,
  });

  assert.equal(resolveEmailConfig({ apiKey: "re_test_placeholder", nodeEnv: "production" }), null);

  const prod = resolveEmailConfig({
    apiKey: "re_test_placeholder",
    from: "MediClarity <reminders@example.com>",
    nodeEnv: "production",
  });
  assert.deepEqual(prod, {
    apiKey: "re_test_placeholder",
    from: "MediClarity <reminders@example.com>",
    usingSandboxSender: false,
  });
});
