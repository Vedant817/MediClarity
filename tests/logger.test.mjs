// P5 T5.2 — the logger's PHI contract and request-id plumbing.
import assert from "node:assert/strict";
import { test } from "node:test";

import { createLogger, logLevel, requestIdFor, requestLogger } from "../src/lib/logger.ts";

function capture() {
  const lines = [];
  const destination = {
    write(chunk) {
      for (const line of String(chunk).split("\n")) {
        if (line.trim()) lines.push(JSON.parse(line));
      }
      return true;
    },
  };
  return { lines, log: createLogger(destination) };
}

test("a log line never carries PHI, and safe fields survive", () => {
  const { lines, log } = capture();
  const summary = "Asha Verma has fever";
  log.info(
    { userId: "user_1", summary, phone: "9876543210", model: "qwen2.5:7b" },
    "contact 9876543210",
  );
  const entry = lines[0];
  assert.equal(entry.model, "qwen2.5:7b");
  assert.equal(entry.summary, `[REDACTED:${summary.length}]`);
  // No HMAC secret in the test environment: ids are fully redacted, never raw.
  assert.equal(entry.userId, "[REDACTED:ID]");
  const serialized = JSON.stringify(entry);
  assert.ok(!serialized.includes("9876543210"), serialized);
  assert.ok(!serialized.includes("Asha"), serialized);
  assert.ok(!serialized.includes("user_1"), serialized);
  assert.match(entry.msg, /\[REDACTED:PHONE\]/);
});

test("an Error is serialized, not lost, and its text is scrubbed", () => {
  const { lines, log } = capture();
  log.error(new Error("failed for asha@example.in"));
  const entry = lines[0];
  assert.ok(entry.err, "the error must be serialized");
  const serialized = JSON.stringify(entry);
  assert.ok(!serialized.includes("asha@example.in"), serialized);
  assert.match(entry.err.message, /\[REDACTED:EMAIL\]/);
});

test("request ids come from the header only when they are sane", () => {
  assert.equal(requestIdFor({ headers: { get: () => "abc-123" } }), "abc-123");
  const rejected = requestIdFor({ headers: { get: () => "bad id with spaces" } });
  assert.notEqual(rejected, "bad id with spaces");
  assert.match(rejected, /^[0-9a-f-]{36}$/);
  assert.match(requestIdFor({ headers: { get: () => null } }), /^[0-9a-f-]{36}$/);
  assert.match(requestIdFor({ headers: { get: () => "x".repeat(500) } }), /^[0-9a-f-]{36}$/);
});

test("a request logger binds the id and its context to every line", () => {
  const { lines, log } = capture();
  const source = { headers: { get: () => "req-42" } };
  void log; // the singleton writes to stdout; the child below is checked via capture
  const { requestId, log: child } = requestLogger(source, { route: "/api/labs" });
  assert.equal(requestId, "req-42");
  // requestLogger uses the module singleton; assert its bindings shape instead
  // of writing to stdout: the same child factory on a captured logger.
  const captured = capture();
  const bound = captured.log.child({ requestId, route: "/api/labs" });
  bound.info("hello");
  assert.equal(captured.lines[0].requestId, "req-42");
  assert.equal(captured.lines[0].route, "/api/labs");
  assert.equal(child.level, "debug");
});

test("the level is always one pino accepts", () => {
  assert.ok(["trace", "debug", "info", "warn", "error", "fatal", "silent"].includes(logLevel()));
});

test("child bindings are redacted before they are bound", async () => {
  const { childLogger } = await import("../src/lib/logger.ts");
  const { lines, log } = capture();
  const child = childLogger(log, {
    requestId: "req-1",
    userId: "user_1",
    patientName: "Asha Verma",
  });
  child.info("hello");
  const entry = lines[0];
  assert.equal(entry.requestId, "req-1");
  assert.equal(entry.userId, "[REDACTED:ID]");
  assert.equal(entry.patientName, "[REDACTED:10]");
  assert.ok(!JSON.stringify(entry).includes("user_1"));
  assert.ok(!JSON.stringify(entry).includes("Asha"));
});

test("the ordinary child() idiom redacts too", async () => {
  const { withRedactingChildren } = await import("../src/lib/logger.ts");
  const { lines, log } = capture();
  withRedactingChildren(log).child({ userId: "user_1", patientName: "Asha Verma" }).info("x");
  assert.equal(lines[0].userId, "[REDACTED:ID]");
  assert.equal(lines[0].patientName, "[REDACTED:10]");
});
