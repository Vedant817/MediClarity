import test from "node:test";
import assert from "node:assert/strict";
import {
  classifyRecordChat,
  compactChatHistory,
  formatCorrectedValuesSection,
  isCorrectedLab,
  systemPromptFor,
} from "../src/lib/record-chat.ts";

test("routes emergencies and diagnosis away from the model", () => {
  assert.equal(classifyRecordChat("I have crushing chest pain").kind, "emergency");
  assert.equal(classifyRecordChat("do I have anemia?").kind, "diagnosis");
});

test("routes last two / latest / first-ever as record lookups", () => {
  assert.equal(classifyRecordChat("results from the last two reports").kind, "record");
  assert.equal(classifyRecordChat("what is in my most recent report").kind, "record");
  assert.equal(classifyRecordChat("tell me about my first-ever report").kind, "record");
  assert.equal(
    classifyRecordChat("results from the last two reports").recordIntent.scope.type,
    "last_n",
  );
  assert.equal(classifyRecordChat("my first-ever report").recordIntent.scope.type, "oldest");
});

test("keeps general education off the patient labs", () => {
  const route = classifyRecordChat("What is LDL cholesterol?");
  assert.equal(route.kind, "general_education");
  assert.equal(route.attachReports, false);
  assert.equal(route.attachLabs, false);
});

test("direct named-test asks route to the record, not education/mixed (Wave-6 B2)", () => {
  // "What is my LDL cholesterol?" used to hit the EDUCATION trigger
  // ("what is") and route to `mixed`, whose prompt only allows values
  // from SELECTED REPORT DETAIL — the model refused a corrected LDL
  // that a list phrasing in the same session returned fine. A direct
  // personal value ask for a known lab is a record lookup.
  for (const question of [
    "What is my LDL cholesterol?",
    "What's my LDL cholesterol value?",
    "What is my LDL?",
    "What is my current LDL cholesterol value?",
    "What is my current Hemoglobin value?",
    "What was my HDL cholesterol?",
    "What is my Vitamin D?",
  ]) {
    const route = classifyRecordChat(question);
    assert.equal(route.kind, "record", question);
    assert.equal(route.attachReports, true, question);
    assert.equal(route.attachLabs, true, question);
    assert.equal(route.recordIntent.includeLabHistory, true, question);
  }
});

test("direct asks carrying advice still split into mixed", () => {
  assert.equal(
    classifyRecordChat("What is my LDL cholesterol and how can I lower it?").kind,
    "mixed",
  );
  assert.equal(classifyRecordChat("What is my LDL, should I worry?").kind, "mixed");
});

test("splits personal results plus how-to into mixed", () => {
  const route = classifyRecordChat("Is my cholesterol high and how can I lower it?");
  assert.equal(route.kind, "mixed");
  assert.equal(route.attachReports, true);
});

test("routes meds and appointments without pulling every report", () => {
  const meds = classifyRecordChat("What medications am I on?");
  assert.equal(meds.kind, "navigation");
  assert.equal(meds.attachMeds, true);
  assert.equal(meds.attachReports, false);
  const visits = classifyRecordChat("Do I have any upcoming appointments?");
  assert.equal(visits.kind, "navigation");
  assert.equal(visits.attachAppointments, true);
});

test("rejects unrelated tasks instead of answering from labs", () => {
  assert.equal(
    classifyRecordChat("Write me a python script to scrape stock prices").kind,
    "out_of_scope",
  );
});

test("corrected labs win over the stale ingest summary in chat context", () => {
  // Wave-3/4 regression: HDL corrected 36 -> 44 mg/dL, but chat quoted the
  // pre-correction summary value. The stored `value` is the corrected one
  // (PATCH overwrites it; the printed row stays in `original`), so the
  // context must carry it after the summary with a precedence marker.
  const summary = "HDL Cholesterol: 0.93095423 mmol/L (low)";
  const labs = [
    {
      canonicalName: "HDL Cholesterol",
      value: 44,
      unit: "mg/dL",
      flag: "normal",
      confidence: "corrected",
      correctionCount: 1,
      reportLabel: "MOST RECENT",
      date: "2026-09-10",
    },
    {
      canonicalName: "Hemoglobin",
      value: 13.2,
      unit: "g/dL",
      flag: "normal",
      confidence: "text",
      correctionCount: 0,
    },
  ];
  const section = formatCorrectedValuesSection(labs);
  assert.match(section, /^CORRECTED VALUES \(supersede any different value/);
  assert.match(
    section,
    /MOST RECENT · 2026-09-10 · HDL Cholesterol: 44 mg\/dL \[normal\] \(corrected by you\)/,
  );
  assert.doesNotMatch(section, /Hemoglobin/);
  // Assembled the way the route assembles it: summary first, corrected
  // section after it, summary text itself untouched.
  const context = `${summary}\n\n${section}`;
  assert.ok(context.indexOf(summary) < context.indexOf("CORRECTED VALUES"));
  assert.match(context, /HDL Cholesterol: 0\.93095423 mmol\/L \(low\)/);
});

test("correctionCount alone marks a legacy corrected row (reports-UI signal)", () => {
  assert.equal(isCorrectedLab({ confidence: "ocr", correctionCount: 2 }), true);
  assert.equal(isCorrectedLab({ confidence: "corrected", correctionCount: 0 }), true);
  assert.equal(isCorrectedLab({ confidence: "text", correctionCount: 0 }), false);
  assert.equal(isCorrectedLab({}), false);
  const section = formatCorrectedValuesSection([
    {
      canonicalName: "AST",
      test: "AST",
      value: 32,
      unit: "U/L",
      flag: "normal",
      confidence: "ocr",
      correctionCount: 1,
      date: new Date("2026-01-10T00:00:00Z"),
    },
  ]);
  assert.match(section, /2026-01-10 · AST: 32 U\/L \[normal\] \(corrected by you\)/);
});

test("no corrections means no section, so uncorrected context is unchanged", () => {
  assert.equal(formatCorrectedValuesSection([]), "");
  assert.equal(
    formatCorrectedValuesSection([
      { canonicalName: "Hemoglobin", value: 13.2, unit: "g/dL", confidence: "text" },
      { canonicalName: "Platelets", value: 250, unit: "x10^9/L", correctionCount: 0 },
    ]),
    "",
  );
});

test("record system prompts carry the corrected-values precedence rule", () => {
  assert.match(systemPromptFor("record"), /CORRECTED VALUES section[\s\S]*supersedes/);
  assert.match(systemPromptFor("mixed"), /CORRECTED VALUES supersede/);
  assert.doesNotMatch(systemPromptFor("general_education"), /CORRECTED VALUES/);
  assert.doesNotMatch(systemPromptFor("navigation"), /CORRECTED VALUES/);
});

test("compacts chat history so older turns cannot blow the window", () => {
  const messages = Array.from({ length: 20 }, (_, index) => ({
    role: index % 2 ? "assistant" : "user",
    content: `${index}:` + "x".repeat(2_000),
  }));
  const compact = compactChatHistory(messages);
  assert.ok(compact.length <= 8);
  assert.ok(compact.reduce((total, message) => total + message.content.length, 0) <= 4_000);
  assert.match(compact.at(-1).content, /^19:/);
});
