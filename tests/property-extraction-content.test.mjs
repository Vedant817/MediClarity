// Property tests for the extraction and content classes, from the fixed bugs
// "lenient per-item lab extraction" (1b6fe8c) and "clean excerpts / rendered
// markdown" (fd6a5a2).
import assert from "node:assert/strict";
import { test } from "node:test";
import fc from "fast-check";

import { parseLabsLenient } from "../src/lib/lab-extraction.ts";
import {
  stripMarkdownForSpeech,
  toCaptionExcerpt,
  toPlainExcerpt,
} from "../src/lib/summary-excerpt.ts";

const validLab = fc.record({
  test: fc.stringMatching(/^[A-Za-z][A-Za-z0-9 ,.-]{0,30}$/),
  value: fc.double({ min: -1000, max: 1000, noNaN: true, noDefaultInfinity: true }),
});
const invalidLab = fc.oneof(
  fc.constant(null),
  fc.integer(),
  fc.constant({}),
  fc.record({ test: fc.constant(""), value: fc.constant("x") }),
  fc.array(fc.integer(), { maxLength: 3 }),
);
const item = fc.oneof(validLab, invalidLab);

test("a bad item never discards its valid siblings", () => {
  fc.assert(
    fc.property(fc.array(item, { maxLength: 10 }), (items) => {
      const raw = JSON.stringify(items);
      const validCount = items.filter(
        (entry) =>
          entry !== null &&
          typeof entry === "object" &&
          !Array.isArray(entry) &&
          typeof entry.test === "string" &&
          entry.test.length > 0 &&
          typeof entry.value === "number" &&
          Number.isFinite(entry.value),
      ).length;
      if (validCount === 0) {
        if (items.length === 0) assert.deepEqual(parseLabsLenient(raw), []);
        else assert.throws(() => parseLabsLenient(raw));
        return;
      }
      const parsed = parseLabsLenient(raw);
      assert.equal(parsed.length, validCount);
      for (const lab of parsed) {
        assert.equal(typeof lab.test, "string");
        assert.ok(Number.isFinite(lab.value));
      }
    }),
    { numRuns: 200 },
  );
});

test("arbitrary text is either a clean parse or a deliberate error", () => {
  fc.assert(
    fc.property(fc.string({ maxLength: 200 }), (raw) => {
      try {
        const parsed = parseLabsLenient(raw);
        assert.ok(Array.isArray(parsed));
      } catch (error) {
        // Malformed JSON throws the parser's error, a bad shape throws the
        // documented one: either way it is a handled Error, never a crash.
        assert.ok(error instanceof Error);
      }
    }),
    { numRuns: 200 },
  );
});

const markdown = fc
  .array(
    fc.constantFrom(
      "**bold**",
      "# heading",
      "| a | b |",
      "|---|---|",
      "- bullet",
      "1. item",
      "> quote",
      "`code`",
      "[link](https://example.test)",
      "plain words",
      "  ",
      "\n",
      "<br>",
      "~~strike~~",
      "🔹",
    ),
    { maxLength: 20 },
  )
  .map((parts) => parts.join(" "));
const maxChars = fc.integer({ min: 1, max: 300 });

test("excerpts are bounded and carry no markdown syntax", () => {
  fc.assert(
    fc.property(markdown, maxChars, (text, limit) => {
      const plain = toPlainExcerpt(text, limit);
      assert.ok(plain.length <= limit + 1, `${plain.length} > ${limit + 1}`);
      assert.doesNotMatch(plain, /[*#|`~]/, plain);
      const caption = toCaptionExcerpt(text, limit);
      assert.ok(caption.length <= limit + 1);
      assert.doesNotMatch(caption, /\|/);
      const speech = stripMarkdownForSpeech(text);
      assert.doesNotMatch(speech, /\|/);
      assert.doesNotMatch(speech, /\*\*/);
    }),
    { numRuns: 300 },
  );
});

test("non-string input is empty, never a crash", () => {
  for (const value of [null, undefined, 42, {}, [], true]) {
    assert.equal(toPlainExcerpt(value), "");
    assert.equal(toCaptionExcerpt(value), "");
    assert.equal(stripMarkdownForSpeech(value), "");
  }
});
