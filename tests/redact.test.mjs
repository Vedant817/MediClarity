// P5 T5.1 — PHI redaction, including a fuzz test with synthetic PHI.
//
// The fuzz property is the acceptance bar: whatever PII the generator planted,
// none of it may appear in the serialized redacted output.
import assert from "node:assert/strict";
import { test } from "node:test";
import fc from "fast-check";

import { hashIdentifier, redact, scrubPii } from "../src/lib/redact.ts";

test("allowlisted operational keys pass, PHI keys never do", () => {
  const out = redact({
    event: "llm.call",
    model: "qwen2.5:7b",
    durationMs: 412,
    summary: "Patient has fever",
    patientName: "Asha Verma",
    ocr: "long document text",
  });
  assert.equal(out.event, "llm.call");
  assert.equal(out.model, "qwen2.5:7b");
  assert.equal(out.durationMs, 412);
  assert.equal(out.summary, "[REDACTED:17]");
  assert.equal(out.patientName, "[REDACTED:10]");
  assert.equal(out.ocr, "[REDACTED:18]");
});

test("identifier keys are pseudonymized with HMAC, or fully redacted without a key", () => {
  const secret = "unit-test-secret";
  const a = redact({ userId: "user_123", reportId: "rep_9" }, { secret });
  assert.match(a.userId, /^hmac:[0-9a-f]{16}$/);
  assert.notEqual(a.userId, a.reportId);
  // Deterministic for correlation, opaque without the key.
  assert.equal(redact({ userId: "user_123" }, { secret }).userId, a.userId);
  assert.equal(redact({ userId: "user_123" }, { secret: "other" }).userId !== a.userId, true);
  assert.equal(redact({ userId: "user_123" }, { secret: "" }).userId, "[REDACTED:ID]");
  assert.equal(hashIdentifier("x", secret), hashIdentifier("x", secret));
});

test("free text is scrubbed for Indian PII", () => {
  const text =
    "Call +91 98765 43210 or 09876543210, mail asha.verma@example.in, ABHA 12-3456-7890-1234, Aadhaar 1234 5678 9012, DOB 1985-03-14.";
  const scrubbed = scrubPii(text, ["Asha Verma"]);
  assert.doesNotMatch(scrubbed, /98765|09876543210/);
  assert.doesNotMatch(scrubbed, /asha\.verma@example\.in/);
  assert.doesNotMatch(scrubbed, /12-3456-7890-1234/);
  assert.doesNotMatch(scrubbed, /1234 5678 9012/);
  assert.doesNotMatch(scrubbed, /1985-03-14/);
  assert.doesNotMatch(scrubbed, /asha|verma/i);
  assert.match(scrubbed, /\[REDACTED:(PHONE|EMAIL|ABHA|AADHAAR|DOB|NAME)\]/);
});

test("nested structures, arrays, depth and cycles are handled", () => {
  const input = {
    labs: [{ test: "Hb", value: 13.2, note: "patient 9876543210" }],
    deep: { a: { b: { c: { d: "x" } } } },
  };
  const out = redact(input, { maxDepth: 3 });
  assert.equal(out.labs[0].test, "Hb");
  assert.equal(out.labs[0].value, 13.2);
  assert.equal(out.labs[0].note, "patient [REDACTED:PHONE]");
  assert.equal(out.deep.a.b, "[REDACTED:DEPTH]");
  // The input is not mutated.
  assert.equal(input.labs[0].note, "patient 9876543210");

  const cyclic = { name: "x" };
  cyclic.self = cyclic;
  assert.equal(redact(cyclic).self, "[Circular]");

  // An Error nested in a payload keeps its message, scrubbed, never loses it.
  const withError = redact({ err: new Error("mail asha@example.in") });
  assert.match(withError.err.message, /\[REDACTED:EMAIL\]/);
  assert.doesNotMatch(withError.err.message, /asha@example\.in/);
});

test("numbers and booleans are kept; null and undefined survive", () => {
  const out = redact({ count: 3, ok: true, missing: null, absent: undefined });
  assert.equal(out.count, 3);
  assert.equal(out.ok, true);
  assert.equal(out.missing, null);
});

// --- fuzz: synthetic PHI must never survive ---------------------------------

const digits = (n) =>
  fc.array(fc.integer({ min: 0, max: 9 }), { minLength: n, maxLength: n }).map((a) => a.join(""));

const phoneArb = fc
  .tuple(fc.constantFrom("", "+91 ", "+91-", "0"), fc.integer({ min: 6000000000, max: 9999999999 }))
  .map(([prefix, number]) => `${prefix}${number}`);

const emailArb = fc
  .tuple(
    fc
      .array(fc.constantFrom("a", "b", "c", "d", "e", "f", "g", "h", "i", "j", "1", "2", "3"), {
        minLength: 3,
        maxLength: 8,
      })
      .map((chars) => chars.join("")),
    fc.constantFrom("example.in", "mail.test", "clinic.example"),
  )
  .map(([local, domain]) => `${local}@${domain}`);

const aadhaarArb = digits(12).map((d) => `${d.slice(0, 4)} ${d.slice(4, 8)} ${d.slice(8)}`);
const abhaArb = digits(14).map(
  (d) => `${d.slice(0, 2)}-${d.slice(2, 6)}-${d.slice(6, 10)}-${d.slice(10)}`,
);
const dobArb = fc
  .tuple(
    fc.integer({ min: 1950, max: 2010 }),
    fc.integer({ min: 1, max: 12 }),
    fc.integer({ min: 1, max: 28 }),
  )
  .map(([y, m, d]) => `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`);
const nameArb = fc.constantFrom("Asha Verma", "Rohan Mehta", "Priya Nair");

test("fuzz: no planted PHI substring survives redaction", () => {
  const caseArb = fc
    .tuple(phoneArb, emailArb, aadhaarArb, abhaArb, dobArb, nameArb)
    .map(([phone, email, aadhaar, abha, dob, name]) => ({
      record: {
        event: "test",
        note: `${name} called from ${phone}; email ${email}; Aadhaar ${aadhaar}; ABHA ${abha}; born ${dob}.`,
        patientName: name,
        contact: { phone, email },
        meta: { abha, aadhaar, nested: { dob } },
      },
      planted: [phone, email, aadhaar, abha, dob, ...name.split(" ")],
      names: [name],
    }));

  fc.assert(
    fc.property(caseArb, ({ record, planted, names }) => {
      const serialized = JSON.stringify(redact(record, { names, secret: "fuzz-secret" }));
      for (const value of planted) {
        assert.ok(
          !serialized.toLowerCase().includes(value.toLowerCase()),
          `leaked ${value} in ${serialized}`,
        );
      }
    }),
    { numRuns: 200 },
  );
});

test("numeric, binary and nested values under PHI keys are redacted", () => {
  const out = redact({
    phone: 9876543210,
    aadhaar: 123456789012,
    userId: 123,
    fileData: Buffer.from("patient bytes"),
    original: { test: "Hb", value: 13.2 },
  });
  assert.equal(out.phone, "[REDACTED]");
  assert.equal(out.aadhaar, "[REDACTED]");
  assert.equal(out.userId, "[REDACTED:ID]");
  assert.equal(out.fileData, "[REDACTED:BINARY]");
  // A PHI key taints its whole subtree.
  assert.equal(out.original.value, "[REDACTED]");
  assert.equal(out.original.test, "[REDACTED:2]");
});

test("object keys are scrubbed as data", () => {
  const out = redact({ "asha@example.in": 1, 9876543210: 2, keep: 3 });
  assert.deepEqual(
    Object.keys(out).sort(),
    ["[REDACTED:EMAIL]", "[REDACTED:PHONE]", "keep"].sort(),
  );
});

test("the fuzz guarantee holds without a names list for regex-detectable PII", () => {
  const piiCase = fc.tuple(phoneArb, emailArb, aadhaarArb, abhaArb, dobArb);
  fc.assert(
    fc.property(piiCase, ([phone, email, aadhaar, abha, dob]) => {
      const note = `call ${phone} mail ${email} id ${aadhaar} abha ${abha} born ${dob}`;
      const serialized = JSON.stringify(redact({ note, contact: { phone, email } }));
      for (const leak of [phone, email, aadhaar, abha, dob]) {
        assert.ok(
          !serialized.toLowerCase().includes(leak.toLowerCase()),
          `leaked ${leak} in ${serialized}`,
        );
      }
    }),
    { numRuns: 100 },
  );
});

test("PHI and id taint reach Errors, nested objects and map keys", () => {
  const out = redact({
    prompt: new Error("Asha Verma"),
    userId: { raw: "user_123" },
    user_123: 1,
  });
  assert.equal(out.prompt, "[REDACTED]");
  assert.equal(out.userId.raw, "[REDACTED:ID]");
  assert.ok(Object.keys(out).includes("[REDACTED:ID]"), JSON.stringify(Object.keys(out)));
});

test("shared non-cyclic references are not mistaken for cycles", () => {
  const date = new Date("2026-01-02T03:04:05.000Z");
  const shared = { note: "same object" };
  const out = redact({ createdAt: date, updatedAt: date, a: shared, b: shared });
  assert.notEqual(out.updatedAt, "[Circular]");
  assert.notEqual(out.b, "[Circular]");
  assert.deepEqual(out.a, out.b);
});

test("id taint covers Errors and numeric map keys", () => {
  const out = redact({ userId: new Error("user_123"), 12345: 1 });
  assert.equal(out.userId, "[REDACTED]");
  assert.ok(Object.keys(out).includes("[REDACTED:ID]"), JSON.stringify(Object.keys(out)));
});

test("documented residual: a name in free text under a non-PHI key is not regex-detectable", () => {
  // Without a names list the scrubber can only remove patterned PII. This test
  // records the limit on purpose so a future "fix" cannot silently claim more.
  const out = redact({ note: "Asha Verma feels better" });
  assert.equal(out.note, "Asha Verma feels better");
  // With the tenant's names supplied, it is removed.
  assert.equal(
    redact({ note: "Asha Verma feels better" }, { names: ["Asha Verma"] }).note,
    "[REDACTED:NAME] feels better",
  );
});
