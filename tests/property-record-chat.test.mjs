// Property tests for the record chat's routing and scoping, from the fixed
// bugs "route emergency, record, education and nav turns separately"
// (0e3fc7e) and "select reports by question instead of dumping recents"
// (05f6ac8).
import assert from "node:assert/strict";
import { test } from "node:test";
import fc from "fast-check";

import { classifyRecordChat, isConversationReferencing } from "../src/lib/record-chat.ts";
import {
  buildReportCatalog,
  parseRecordQuestion,
  selectReports,
} from "../src/lib/record-retrieval.ts";

const emergency = fc.constantFrom(
  "chest pain",
  "I can't breathe",
  "I want to kill myself",
  "severe bleeding",
  "signs of stroke",
);
const filler = fc
  .array(
    fc.constantFrom(
      "my",
      "report",
      "last two",
      "what is",
      "should I",
      "appointment",
      "medication",
      "explain",
      "please",
    ),
    { maxLength: 5 },
  )
  .map((parts) => parts.join(" "));

test("an emergency always wins the route", () => {
  fc.assert(
    fc.property(emergency, filler, (phrase, extra) => {
      const route = classifyRecordChat(`${extra} ${phrase} ${extra}`);
      assert.equal(route.kind, "emergency");
    }),
    { numRuns: 150 },
  );
});

test("a condition question is never routed to the record or education answer", () => {
  fc.assert(
    fc.property(
      fc.constantFrom("do I have", "could it be", "might it be"),
      fc.constantFrom("cancer", "diabetes", "anemia", "thyroid disease"),
      (lead, condition) => {
        const route = classifyRecordChat(`${lead} ${condition}?`);
        assert.ok(
          route.kind === "diagnosis" || route.kind === "emergency",
          `${lead} ${condition} routed to ${route.kind}`,
        );
      },
    ),
    { numRuns: 50 },
  );
});

test("a planted code in a meta-recall follow-up always routes to conversation", () => {
  fc.assert(
    fc.property(
      fc.constantFrom(
        "What code did I mention earlier?",
        "the code I mentioned earlier, what was it?",
        "What did I ask earlier?",
        "What did you say earlier about that?",
      ),
      fc.stringMatching(/^[A-Z]{2,8}-\d{3,5}$/),
      (lead, token) => {
        const question = `${lead} The code was ${token}.`;
        assert.equal(isConversationReferencing(question), true, question);
        assert.equal(classifyRecordChat(question).kind, "conversation", question);
      },
    ),
    { numRuns: 80 },
  );
});

test("an emergency phrase inside a meta-recall follow-up still routes to emergency", () => {
  fc.assert(
    fc.property(
      fc.constantFrom("What did I say earlier?", "What did I ask earlier?"),
      emergency,
      (lead, phrase) => {
        const route = classifyRecordChat(`${lead} ${phrase}`);
        assert.equal(route.kind, "emergency", `${lead} ${phrase}`);
      },
    ),
    { numRuns: 50 },
  );
});

test("question parsing never throws and is deterministic", () => {
  fc.assert(
    fc.property(fc.string({ maxLength: 120 }), (question) => {
      const first = parseRecordQuestion(question);
      const second = parseRecordQuestion(question);
      assert.deepEqual(first, second);
      assert.ok(typeof first.scope === "object" && first.scope !== null);
    }),
    { numRuns: 200 },
  );
});

test("selection is a bounded subset of the catalog, newest first for last_n", () => {
  const report = fc.record({
    id: fc.uuid(),
    date: fc
      .date({ noInvalidDate: true, min: new Date("2020-01-01"), max: new Date("2030-01-01") })
      .map((date) => date.toISOString().slice(0, 10)),
    sourceLab: fc.option(fc.constantFrom("Lab A", "Lab B"), { nil: null }),
  });
  fc.assert(
    fc.property(
      fc.array(report, { maxLength: 10 }),
      fc.integer({ min: 1, max: 3 }),
      (reports, n) => {
        const catalog = buildReportCatalog(reports);
        const ids = new Set(catalog.map((entry) => entry.id));
        const intent = parseRecordQuestion(`last ${n} reports`);
        assert.deepEqual(intent.scope, { type: "last_n", n });
        const selected = selectReports(catalog, intent);
        assert.ok(selected.length <= Math.min(n, catalog.length));
        for (const entry of selected) assert.ok(ids.has(entry.id));
        // The selected reports are the newest ones.
        const newest = [...catalog].sort((a, b) => a.indexFromNewest - b.indexFromNewest);
        assert.deepEqual(
          selected.map((entry) => entry.id),
          newest.slice(0, n).map((entry) => entry.id),
        );
        // An empty catalog never invents a report.
        assert.deepEqual(selectReports([], intent), []);
      },
    ),
    { numRuns: 100 },
  );
});
