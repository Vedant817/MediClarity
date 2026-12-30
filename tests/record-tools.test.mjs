// Property tests for the record tools: deterministic selection, bounded and
// non-interpretive output, and nothing invented beyond the user's own rows.
import assert from "node:assert/strict";
import { test } from "node:test";
import fc from "fast-check";

import { mentionedAnalyte, runTool, selectTools } from "../src/lib/record-tools.ts";

const KNOWN = [
  "HbA1c",
  "Glucose",
  "TSH",
  "Total Cholesterol",
  "LDL Cholesterol",
  "VLDL Cholesterol",
  "Hemoglobin",
];

const data = {
  labs: [
    {
      canonicalName: "HbA1c",
      value: 7.9,
      unit: "%",
      ucumUnit: "%",
      refMin: 4,
      refMax: 5.6,
      date: "2026-01-05T00:00:00.000Z",
    },
    {
      canonicalName: "HbA1c",
      value: 7.1,
      unit: "%",
      ucumUnit: "%",
      refMin: 4,
      refMax: 5.6,
      date: "2026-04-05T00:00:00.000Z",
    },
    {
      canonicalName: "TSH",
      value: 2.1,
      unit: "mIU/L",
      ucumUnit: "mIU/L",
      date: "2026-04-05T00:00:00.000Z",
    },
    {
      canonicalName: "LDL Cholesterol",
      value: 111,
      unit: "mg/dL",
      ucumUnit: "mg/dL",
      date: "2026-04-05T00:00:00.000Z",
    },
    {
      canonicalName: "Hemoglobin",
      value: 13.2,
      unit: "g/dL",
      ucumUnit: "g/dL",
      date: "2026-04-05T00:00:00.000Z",
    },
  ],
  reportCount: 3,
  nextAppointment: { date: "2026-06-01", time: "10:30", providerId: "provider-one" },
  medications: [
    { name: "Metformin", dose: "500 mg", frequency: "twice daily" },
    { name: "Atorvastatin", dose: "10 mg" },
  ],
  knownAnalytes: KNOWN,
};

const banned =
  /diagnos|indicat|suggest|concern|\brisk\b|disease|improv|worsen|\bnormal\b|healthy|likely/i;

test("an emergency or condition question selects no tool", () => {
  for (const question of [
    "I have chest pain, what should I do",
    "do I have cancer",
    "could it be a stroke",
    "I want to kill myself",
    "can't breathe",
  ]) {
    assert.deepEqual(selectTools(question, KNOWN), [], question);
  }
});

test("record questions select their typed tools", () => {
  assert.deepEqual(selectTools("what changed with my HbA1c since last test", KNOWN), [
    { id: "compare_last_two", analyte: "HbA1c" },
  ]);
  assert.deepEqual(selectTools("what is my latest TSH", KNOWN), [
    { id: "latest_value", analyte: "TSH" },
  ]);
  assert.deepEqual(selectTools("how many reports do I have", KNOWN), [{ id: "count_reports" }]);
  assert.deepEqual(selectTools("when is my next appointment", KNOWN), [{ id: "next_appointment" }]);
  assert.deepEqual(selectTools("what medications am I taking", KNOWN), [
    { id: "active_medications" },
  ]);
  // No analyte named, no value tool; no tool at all for plain text.
  assert.deepEqual(selectTools("what changed", KNOWN), []);
  assert.deepEqual(selectTools("hello", KNOWN), []);
});

test("bare display aliases and what's-my phrasings select latest_value (Wave-6 B2 residual)", () => {
  // Bare "LDL" resolved through the curated table to its canonical name,
  // the same resolution record-retrieval uses; "what's my …" is a latest
  // ask just like "what is my …". Canonical names come only from
  // src/data/analytes.v1.json — nothing is invented here.
  for (const [question, analyte] of [
    ["What is my LDL?", "LDL Cholesterol"],
    ["LDL", "LDL Cholesterol"],
    ["LDL cholesterol", "LDL Cholesterol"],
    ["What's my LDL cholesterol?", "LDL Cholesterol"],
    ["What's my current LDL-C value?", "LDL Cholesterol"],
    ["What's my hemoglobin?", "Hemoglobin"],
    ["What’s my hemoglobin?", "Hemoglobin"],
    ["What is my VLDL cholesterol?", "VLDL Cholesterol"],
    ["What is my hemoglobin A1c?", "HbA1c"],
  ]) {
    assert.deepEqual(selectTools(question, KNOWN), [{ id: "latest_value", analyte }], question);
  }
  // The resolved tool grounds in the user's own LDL row.
  const ldl = runTool({ id: "latest_value", analyte: "LDL Cholesterol" }, data);
  assert.equal(ldl.title, "Latest LDL Cholesterol");
  assert.match(ldl.lines[0], /111 mg\/dL on 2026-04-05/);
});

test("curated aliases not on the record, and unknown names, are no match", () => {
  // LDL resolves in the curated table, but this record carries no LDL lab:
  // no tool, and no substring re-pointing (VLDL must not become LDL).
  assert.equal(mentionedAnalyte("What is my LDL?", ["HbA1c", "TSH"]), undefined);
  assert.equal(mentionedAnalyte("What is my VLDL cholesterol?", ["LDL Cholesterol"]), undefined);
  assert.deepEqual(selectTools("What is my LDL?", ["HbA1c", "TSH"]), []);
  // A name in neither the curated table nor the known set: no match.
  assert.equal(mentionedAnalyte("What is my foobar?", KNOWN), undefined);
  assert.deepEqual(selectTools("What is my foobar?", KNOWN), []);
});

test("exact longer record names beat shorter curated substrings", () => {
  // A stored non-curated analyte containing a curated alias keeps its own
  // identity ("Thyroglobulin" must not collapse to curated "Globulin").
  assert.equal(
    mentionedAnalyte("What is my latest thyroglobulin?", ["Thyroglobulin", "Globulin"]),
    "Thyroglobulin",
  );
  assert.equal(
    mentionedAnalyte("What is my latest thyroglobulin?", ["Thyroglobulin"]),
    "Thyroglobulin",
  );
  assert.deepEqual(selectTools("What is my latest thyroglobulin?", ["Thyroglobulin", "Globulin"]), [
    { id: "latest_value", analyte: "Thyroglobulin" },
  ]);
  // Curated resolution still applies when no longer exact name matches.
  assert.equal(
    mentionedAnalyte("What is my LDL?", ["LDL Cholesterol", "Globulin"]),
    "LDL Cholesterol",
  );
});

test("diagnosis and emergency refusals still select no tool for alias asks", () => {
  for (const question of [
    "do I have a disease from my LDL",
    "could it be my LDL is too high",
    "I have chest pain, what is my LDL?",
  ]) {
    assert.deepEqual(selectTools(question, KNOWN), [], question);
  }
});

test("the longest analyte name wins, and selection is bounded", () => {
  assert.equal(mentionedAnalyte("my total cholesterol went up", KNOWN), "Total Cholesterol");
  assert.equal(mentionedAnalyte("hba1c please", KNOWN), "HbA1c");
  assert.equal(mentionedAnalyte("my LDL", KNOWN), "LDL Cholesterol");
  assert.equal(mentionedAnalyte("What's my hemoglobin?", KNOWN), "Hemoglobin");
  assert.equal(mentionedAnalyte("nothing here", KNOWN), undefined);
  fc.assert(
    fc.property(fc.string({ maxLength: 120 }), (question) => {
      const calls = selectTools(question, KNOWN);
      assert.ok(calls.length <= 2);
      for (const call of calls) {
        assert.ok(
          [
            "latest_value",
            "compare_last_two",
            "count_reports",
            "next_appointment",
            "active_medications",
          ].includes(call.id),
        );
      }
    }),
    { numRuns: 300 },
  );
});

test("formatted tools are bounded, descriptive and grounded", () => {
  const cases = [
    { id: "latest_value", analyte: "HbA1c" },
    { id: "compare_last_two", analyte: "HbA1c" },
    { id: "count_reports" },
    { id: "next_appointment" },
    { id: "active_medications" },
  ];
  for (const call of cases) {
    const result = runTool(call, data);
    assert.ok(result, call.id);
    assert.doesNotMatch(result.title, banned, call.id);
    for (const line of result.lines) {
      assert.doesNotMatch(line, banned, line);
      assert.ok(line.length <= 160, line);
    }
  }

  const compare = runTool({ id: "compare_last_two", analyte: "HbA1c" }, data);
  assert.match(compare.lines[0], /7\.9% -> 7\.1% \(−0\.8\), lower than last time\./);
  assert.match(compare.lines[1], /outside the range printed by your lab/);
  assert.equal(
    compare.lines.some((line) => line.includes("9.9")),
    false,
  );
});

const empty = { labs: [], reportCount: 0, medications: [] };

test("nothing is invented when the data is absent", () => {
  assert.equal(runTool({ id: "latest_value", analyte: "HbA1c" }, empty), null);
  assert.equal(runTool({ id: "compare_last_two", analyte: "HbA1c" }, empty), null);
  assert.equal(runTool({ id: "next_appointment" }, empty), null);
  assert.equal(runTool({ id: "active_medications" }, empty), null);
  const count = runTool({ id: "count_reports" }, empty);
  assert.deepEqual(count.lines, ["You have 0 reports on file."]);
  // One point is not a comparison.
  const single = {
    ...empty,
    labs: [{ canonicalName: "HbA1c", value: 7, unit: "%", date: "2026-01-05T00:00:00.000Z" }],
  };
  assert.equal(runTool({ id: "compare_last_two", analyte: "HbA1c" }, single), null);
});

test("search_record retrieves only from the user's own documents", () => {
  const searchData = {
    ...data,
    searchDocuments: [
      { id: "r1", text: "total cholesterol high ldl", label: "Lab A", date: "2026-01-05" },
      { id: "r2", text: "thyroid tsh panel", label: "Lab B", date: "2026-04-05" },
    ],
  };
  const calls = selectTools("when was my cholesterol high", KNOWN);
  assert.ok(calls.some((call) => call.id === "search_record"));

  const result = runTool({ id: "search_record", query: "cholesterol" }, searchData);
  assert.ok(result);
  assert.equal(result.lines.length, 1);
  assert.match(result.lines[0], /Lab A · 2026-01-05/);
  assert.doesNotMatch(result.lines[0], banned);

  assert.equal(runTool({ id: "search_record", query: "nothing matches" }, searchData), null);
  assert.equal(runTool({ id: "search_record", query: "cholesterol" }, data), null);
});
