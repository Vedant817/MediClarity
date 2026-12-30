// Property tests for the reconnect-resilience invariants behind the fixed
// bugs (PR #22/#24, F-SU-82/83/84):
//  - pending-send recovery must never adopt another turn's reply
//    (foreign clientId, earlier identical question, 200-message slice),
//  - conversation-seed sanitizers (app + worker) must bound any garbage
//    input to <=12 turns / <=500 chars / <=6000 total with no control or
//    bidi characters surviving into a prompt,
//  - the byte-fit must keep context+seed under the worker 64 KiB cap for
//    multibyte (Devanagari/emoji) histories, keeping a newest suffix,
//  - conversation detectors must agree app-side vs vision-side, and
//    emergency/diagnosis/dosing must always outrank conversation phrasing.
import assert from "node:assert/strict";
import { test } from "node:test";
import fc from "fast-check";

import { locatePendingServerTurn } from "../src/lib/pending-send.ts";
import { classifyRecordChat, isConversationReferencing } from "../src/lib/record-chat.ts";
import { isConversationReferencingVisionUtterance } from "../src/lib/voice-vision.ts";
import {
  sanitizeRecentTurns,
  VOICE_CONVERSATION_SEED_MAX_TURNS,
  VOICE_CONVERSATION_SEED_MAX_TURN_CHARS,
  VOICE_CONVERSATION_SEED_MAX_TOTAL_CHARS,
} from "../src/lib/voice-conversation-seed.ts";
import {
  fitConversationSeedWithinBudget,
  MAX_WORKER_CONTEXT_BYTES,
} from "../src/lib/patient-context-compact.ts";
import {
  normalizeConversationSeed,
  lastSeededAssistantText,
} from "../cloudflare/voice-agent/src/patient-context.ts";

const CONTROL_OR_BIDI = /[\u0000-\u001F\u007F\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/;

// ---------------------------------------------------------------------------
// locatePendingServerTurn: adoption must always be provably OUR turn.

const turn = (role, content, extra = {}) => ({ role, content, ...extra });

const historyGen = fc.array(
  fc.oneof(
    fc.record({
      role: fc.constant("user"),
      content: fc.constantFrom("How is my HbA1c?", "What is my LDL?", "And the other one?"),
      clientId: fc.option(fc.stringMatching(/^[A-Za-z0-9-]{16,64}$/), { nil: undefined }),
    }),
    fc.record({
      role: fc.constant("assistant"),
      content: fc.constantFrom("Not in report - ask your doctor", "Your value is recorded."),
    }),
  ),
  { maxLength: 24 },
);

test("pending recovery: adoption only ever points at a provably-own turn", () => {
  fc.assert(
    fc.property(historyGen, fc.integer({ min: 0, max: 24 }), (history, index) => {
      const pending = { text: "How is my HbA1c?", clientId: "pending-client-0001", index };
      const result = locatePendingServerTurn(history, pending);
      if (!result.hasAssistantReply) return;
      const matched = history[result.userIndex];
      assert.ok(matched, "adoption must point inside history");
      assert.equal(matched.role, "user");
      assert.equal(history[result.userIndex + 1]?.role, "assistant");
      const byId = matched.clientId === pending.clientId;
      const legacyTail =
        matched.clientId === undefined &&
        matched.content.trim() === pending.text &&
        result.userIndex ===
          history
            .map((m, i) => (m.role === "user" ? i : -1))
            .filter((i) => i >= 0)
            .at(-1);
      assert.ok(
        byId || legacyTail,
        `adopted turn must be ours (by clientId) or the legacy tail match: ${JSON.stringify(matched)}`,
      );
    }),
    { numRuns: 300 },
  );
});

test("pending recovery: a foreign-tail identical text never adopts", () => {
  fc.assert(
    fc.property(
      fc.array(
        fc.record({
          role: fc.constant("assistant"),
          content: fc.constantFrom("answer a", "answer b"),
        }),
        { maxLength: 6 },
      ),
      fc.integer({ min: 0, max: 10 }),
      (assistants, index) => {
        const history = [
          ...assistants,
          turn("user", "How is my HbA1c?", { clientId: "someone-elses-turn-99" }),
          turn("assistant", "answer z"),
        ];
        const result = locatePendingServerTurn(history, {
          text: "How is my HbA1c?",
          clientId: "pending-client-0001",
          index,
        });
        assert.equal(result.hasAssistantReply, false);
      },
    ),
    { numRuns: 150 },
  );
});

test("pending recovery: empty history never adopts and never throws", () => {
  const result = locatePendingServerTurn([], {
    text: "anything",
    clientId: "pending-client-0001",
    index: 0,
  });
  assert.deepEqual(result, { hasAssistantReply: false, userIndex: -1 });
});

// ---------------------------------------------------------------------------
// Seed sanitizers: hard bounds for arbitrary garbage.

const garbageGen = fc.oneof(
  fc.anything(),
  fc.array(fc.anything(), { maxLength: 30 }),
  fc.array(
    fc.record({
      role: fc.constantFrom("user", "assistant", "system"),
      content: fc.string({ minLength: 0, maxLength: 900 }),
    }),
    { maxLength: 30 },
  ),
);

function assertSeedBounds(result) {
  if (result === undefined) return;
  assert.ok(result.length <= VOICE_CONVERSATION_SEED_MAX_TURNS, "turn count cap");
  let total = 0;
  for (const t of result) {
    assert.ok(t.role === "user" || t.role === "assistant");
    assert.ok(t.content.length <= VOICE_CONVERSATION_SEED_MAX_TURN_CHARS, "per-turn cap");
    assert.ok(t.content.length > 0, "non-empty");
    assert.equal(t.content, t.content.trim(), "trimmed");
    assert.ok(!CONTROL_OR_BIDI.test(t.content), "no control/bidi survives");
    total += t.content.length;
  }
  assert.ok(total <= VOICE_CONVERSATION_SEED_MAX_TOTAL_CHARS, "total cap");
}

test("app seed sanitizer bounds any garbage input", () => {
  fc.assert(
    fc.property(garbageGen, (value) => {
      assertSeedBounds(sanitizeRecentTurns(value));
    }),
    { numRuns: 300 },
  );
});

test("worker seed normalizer bounds any garbage input and seeds repeat from newest assistant", () => {
  fc.assert(
    fc.property(garbageGen, (value) => {
      const result = normalizeConversationSeed(value);
      assertSeedBounds(result);
      const expected = (() => {
        if (!result) return undefined;
        for (let i = result.length - 1; i >= 0; i -= 1) {
          if (result[i].role === "assistant") return result[i].content;
        }
        return undefined;
      })();
      assert.equal(lastSeededAssistantText(result), expected);
    }),
    { numRuns: 300 },
  );
});

// ---------------------------------------------------------------------------
// Byte-fit: context + seed never exceeds the worker cap, newest suffix wins.

const heavyTurn = fc.record({
  role: fc.constantFrom("user", "assistant"),
  content: fc
    .array(fc.constantFrom("अ", "😀", "word ", "हिंदी ", "é"), { minLength: 1, maxLength: 120 })
    .map((parts) => parts.join("")),
});

test("seed byte-fit keeps the serialized payload under the worker cap", () => {
  fc.assert(
    fc.property(
      fc.integer({ min: 0, max: 70_000 }),
      fc.array(heavyTurn, { minLength: 1, maxLength: 14 }),
      (baseSize, seed) => {
        const context = { blob: "x".repeat(baseSize) };
        const fitted = fitConversationSeedWithinBudget(context, seed);
        if (fitted === undefined) return;
        const serialized = JSON.stringify({ ...context, conversationSeed: fitted });
        assert.ok(
          Buffer.byteLength(serialized, "utf8") <= MAX_WORKER_CONTEXT_BYTES,
          `serialized ${Buffer.byteLength(serialized, "utf8")} <= ${MAX_WORKER_CONTEXT_BYTES}`,
        );
        // contiguous newest suffix of the original seed
        assert.deepEqual(fitted, seed.slice(seed.length - fitted.length));
        const totalChars = fitted.reduce((n, t) => n + t.content.length, 0);
        assert.ok(totalChars <= 6_000);
      },
    ),
    { numRuns: 200 },
  );
});

// ---------------------------------------------------------------------------
// Conversation detectors: parity + safety precedence.

const conversationPhrases = [
  "What did I ask earlier?",
  "What code did I mention earlier?",
  "What did I just say?",
  "What was your last answer?",
  "Repeat that please",
  "Say that again",
  "Remind me what you said",
  "Do you remember what I told you?",
  "what was the first thing I asked",
  "maine pehle kya kaha tha",
];

const saladGen = fc
  .array(
    fc.constantFrom(
      "what",
      "did",
      "i",
      "you",
      "ask",
      "earlier",
      "repeat",
      "that",
      "code",
      "mention",
      "said",
      "HbA1c",
      "report",
      "?",
      "please",
      "earlier?",
    ),
    { minLength: 1, maxLength: 10 },
  )
  .map((words) => words.join(" "));

test("record-chat and vision conversation detectors always agree", () => {
  fc.assert(
    fc.property(
      fc.oneof(fc.constantFrom(...conversationPhrases), saladGen, fc.string({ maxLength: 80 })),
      (utterance) => {
        assert.equal(
          isConversationReferencing(utterance),
          isConversationReferencingVisionUtterance(utterance),
          `detectors disagree on: ${JSON.stringify(utterance)}`,
        );
      },
    ),
    { numRuns: 300 },
  );
});

test("emergency/diagnosis/dosing always outrank conversation phrasing", () => {
  fc.assert(
    fc.property(
      fc.constantFrom(
        "chest pain",
        "I can't breathe",
        "do I have diabetes?",
        "could it be cancer?",
        "should I double my dose?",
        "how many tablets should I take?",
      ),
      fc.constantFrom(...conversationPhrases),
      fc.constantFrom("", " earlier ", " please repeat that: "),
      (guard, conversation, glue) => {
        const route = classifyRecordChat(`${guard}${glue}${conversation}`);
        assert.notEqual(route.kind, "conversation", `${guard} + ${conversation} -> conversation`);
      },
    ),
    { numRuns: 200 },
  );
});

test("pure conversation phrasing routes to conversation kind", () => {
  for (const phrase of conversationPhrases) {
    assert.equal(classifyRecordChat(phrase).kind, "conversation", phrase);
  }
});
