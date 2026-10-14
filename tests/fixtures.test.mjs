// T0.12 — provider fixtures.
//
// These substitutes exist so the product can be run, demonstrated, and
// regression-tested without vendor credentials. That only works if two things
// hold: the output must be deterministic, and it must be impossible to serve
// invented lab values from a real deployment.
//
// Both are asserted here rather than trusted.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

// Fixtures read process.env on every access, so each test sets the environment
// it needs. node:test runs tests concurrently by default, and two tests mutating
// process.env at once would interleave and restore each other's values — the
// first draft of this file failed exactly that way. A promise chain serialises
// every environment-mutating test.
let envLock = Promise.resolve();
function withEnv(values, run) {
  const scheduled = envLock.then(async () => {
    const previous = {};
    for (const [key, value] of Object.entries(values)) {
      previous[key] = process.env[key];
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    try {
      return await run();
    } finally {
      for (const [key, value] of Object.entries(previous)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  });
  envLock = scheduled.then(
    () => undefined,
    () => undefined,
  );
  return scheduled;
}

const DEV = {
  NODE_ENV: "development",
  ALLOW_DEVELOPMENT_FIXTURES: "true",
  MONGO_URI: "mongodb://127.0.0.1:27017/fixture-test",
};

function withFixtures(run) {
  return withEnv(DEV, run);
}

test("fixtures refuse to run in production, even when the flag is set", async () => {
  await withEnv({ ...DEV, NODE_ENV: "production" }, async () => {
    const { fixturesEnabled, fixtureLabs, fixtureOcrResult, FixtureChatModel } =
      await import("../src/lib/fixtures.ts");
    assert.equal(fixturesEnabled(), false, "fixtures must report disabled in production");
    assert.throws(() => fixtureLabs(), /cannot run in production/);
    assert.throws(() => fixtureOcrResult(), /cannot run in production/);
    assert.throws(() => new FixtureChatModel("chat"), /cannot run in production/);
  });
});

test("fixtures refuse to run when the flag is absent", async () => {
  await withEnv({ ...DEV, ALLOW_DEVELOPMENT_FIXTURES: "false" }, async () => {
    const { fixturesEnabled, fixtureSummaryReply } = await import("../src/lib/fixtures.ts");
    assert.equal(fixturesEnabled(), false);
    assert.throws(() => fixtureSummaryReply(), /ALLOW_DEVELOPMENT_FIXTURES is not enabled/);
  });
});

test("the production boot gate refuses the flag independently", async () => {
  const { assertProductionReady } = await import("../src/lib/env.ts");
  assert.throws(
    () =>
      assertProductionReady({
        NODE_ENV: "production",
        MONGO_URI: "mongodb://127.0.0.1:27017/x",
        CLERK_SECRET_KEY: "sk_test_" + "a".repeat(32),
        NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: "pk_test_" + "b".repeat(24),
        AUDIT_HASH_SECRET: "c".repeat(48),
        ALLOW_DEVELOPMENT_FIXTURES: "true",
      }),
    /ALLOW_DEVELOPMENT_FIXTURES must not be enabled in production/,
  );
});

test("extraction output is deterministic and valid against the lab schema", async () => {
  await withFixtures(async () => {
    const { fixtureExtractionReply } = await import("../src/lib/fixtures.ts");
    const { extractedLabsSchema } = await import("../src/lib/labs.ts");

    const first = fixtureExtractionReply();
    const second = fixtureExtractionReply();
    assert.equal(first, second, "the same document must always produce the same extraction");

    const parsed = extractedLabsSchema.safeParse(JSON.parse(first));
    assert.equal(parsed.success, true, parsed.success ? "" : JSON.stringify(parsed.error.issues));
    assert.ok(parsed.data.length >= 10, "the fixture should exercise a realistic panel size");

    // Every value in the fixture must actually appear in the fixture document,
    // so the two can never drift apart unnoticed.
    const { FIXTURE_REPORT_TEXT } = await import("../src/lib/fixtures.ts");
    for (const lab of parsed.data) {
      const printed = String(lab.value);
      assert.ok(
        FIXTURE_REPORT_TEXT.includes(printed),
        `${lab.test} value ${printed} is not printed in the fixture document`,
      );
    }
  });
});

test("at least one fixture value is out of range, so flagging is exercised", async () => {
  await withFixtures(async () => {
    const { fixtureExtractionReply } = await import("../src/lib/fixtures.ts");
    const labs = JSON.parse(fixtureExtractionReply());
    const flagged = labs.filter((l) => l.flag === "low" || l.flag === "high");
    assert.ok(flagged.length > 0, "a fixture with nothing out of range never exercises flagging");
    for (const lab of flagged) {
      assert.ok(lab.refMin != null || lab.refMax != null, `${lab.test} is flagged without a range`);
    }
  });
});

test("the fixture summary is informational: no diagnostic claim, no dosing", async () => {
  await withFixtures(async () => {
    const { fixtureSummaryReply } = await import("../src/lib/fixtures.ts");
    const summary = fixtureSummaryReply();

    // The disclaimer is mandatory copy, so the words "diagnosis" and "not" must
    // be allowed to appear together. What is banned is a *claim*: the summary
    // asserting a condition, an interpretation, or an action to take.
    const claims = [
      /\byou (have|are|suffer from)\b/i,
      /\b(indicates?|suggesting?|consistent with|point[s]? to|means you have)\b[^.]*\b(diagnos|condition|disease|disorder|deficiency|infection|anaemia|anemia|diabetes|leukemia|thyroid problem)/i,
      /\bdiagnos(is|ed|tic) (of|is)\b/i,
      /\bwe (diagnose|prescribe|treat)\b/i,
      /\b(prescribe|prescribed|treatment plan|start (taking|the))\b/i,
      /\b(mg|mcg|ml|daily dose|dosage)\b(?![^.]*\brange\b)/i,
    ];
    for (const pattern of claims) {
      assert.doesNotMatch(summary, pattern, `fixture summary must not claim: ${pattern}`);
    }

    // It must still carry the required disclaimer and point at a clinician.
    assert.match(summary, /not an interpretation or a diagnosis/i);
    assert.match(summary, /laboratory printed/i);
    assert.match(summary, /clinician|doctor/i);
  });
});

test("the chat model answers both prompt shapes the application sends", async () => {
  await withFixtures(async () => {
    const { FixtureChatModel } = await import("../src/lib/fixtures.ts");

    // A plain string prompt asking for extraction.
    const extract = await new FixtureChatModel("extract").invoke(
      'Return a JSON array of {"test","value"} objects.',
    );
    assert.ok(Array.isArray(JSON.parse(extract.content)));

    // The message-array shape used by the chat and chatbot routes.
    const chat = await new FixtureChatModel("chat").invoke([
      { role: "system", content: "You are a helpful assistant." },
      { role: "human", content: "What does my haemoglobin result mean?" },
    ]);
    assert.match(chat.content, /clinician|doctor/i);
    assert.doesNotMatch(chat.content, /\byou (have|are)\b/i, "chat must not claim a condition");

    // A summary prompt.
    const summary = await new FixtureChatModel("summary").invoke(
      "Write a patient-friendly summary of this report.",
    );
    assert.match(summary.content, /laboratory printed/i);
  });
});

test("the fixture document contains no real patient data", () => {
  const source = readFileSync(join(root, "src", "lib", "fixtures.ts"), "utf8");
  assert.match(source, /SYNTHETIC FIXTURE/);
  // Every identifying line is explicitly marked as fixture data.
  assert.match(source, /FIXTURE PATIENT/);
  assert.match(source, /FIXTURE CLINICIAN/);
  // A realistic-looking but invented MRN must not resemble a real identifier.
  assert.match(source, /MRN: 000000/);
  assert.ok(!/\b[A-Z]{2}\d{4}\b/.test(source), "no ABHA-like identifier may appear");
});

test("the flag has a real consumer now, so it no longer implies coverage", () => {
  // This is what made ALLOW_DEVELOPMENT_FIXTURES a no-op promise: declared in
  // the schema, read by nothing.
  const consumers = ["ocr.ts", "llm.ts", "cloudinary.ts"].map((file) =>
    readFileSync(join(root, "src", "lib", file), "utf8"),
  );
  const wired = consumers.filter((text) => text.includes("fixturesEnabled")).length;
  assert.equal(wired, 3, "OCR, the LLM, and storage must all consult the fixture switch");
});
