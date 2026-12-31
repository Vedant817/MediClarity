// RELIABILITY_AND_FEATURE_IMPLEMENTATION_PLAN §4.1 containment regressions.
// R03: measurement comparators (<, >, ≤, ≥) must survive packet text
// cleaning; the audit observed "A <5 mg/L, B >12 mg/L" collapsing to
// "A 12 mg/L" because the tag stripper ate "<5 mg/L, B >" as markup.
// R04: a packet built for one selected report must scope its cover
// period and source list to that report (plus explicitly selected
// rows) — never to account-wide history, and never labelling the
// upload instant as the report date.
import test from "node:test";
import assert from "node:assert/strict";
import { jsPDF } from "jspdf";
import {
  buildDoctorPacket,
  cleanPacketText,
  formatPacketValue,
  splitSummaryBlocks,
} from "../src/lib/doctor-packet.ts";
import { pdfPages } from "../scripts/dev/pdf-text.mjs";

test("R03: cleanPacketText preserves < and > measurement comparators", () => {
  const cleaned = cleanPacketText("A <5 mg/L, B >12 mg/L");
  assert.ok(cleaned.includes("<5"), `lost < comparator: ${cleaned}`);
  assert.ok(cleaned.includes(">12"), `lost > comparator: ${cleaned}`);
  assert.ok(cleaned.includes("A"), `lost label A: ${cleaned}`);
  assert.ok(cleaned.includes("B"), `lost label B: ${cleaned}`);
});

test("R03: cleanPacketText still strips real HTML tags", () => {
  assert.equal(cleanPacketText("a <b>bold</b> b <i>x</i>"), "a bold b x");
  assert.equal(cleanPacketText("one<br>two"), "one\ntwo");
});

test("R03: ≤ and ≥ map to ASCII <= and >= (WinAnsi cannot encode them)", () => {
  const cleaned = cleanPacketText("range ≤5 and ≥12, temp −2.5 ±0.2 µmol/L");
  assert.ok(cleaned.includes("<=5"), `≤ not preserved: ${cleaned}`);
  assert.ok(cleaned.includes(">=12"), `≥ not preserved: ${cleaned}`);
  assert.ok(cleaned.includes("-2.5"), `minus sign not preserved: ${cleaned}`);
  assert.ok(cleaned.includes("±0.2"), `± lost (WinAnsi-safe, must stay): ${cleaned}`);
  assert.ok(cleaned.includes("µmol/L"), `µ lost (WinAnsi-safe, must stay): ${cleaned}`);
});

test("R03: comparators survive summary table parsing and value formatting", () => {
  const blocks = splitSummaryBlocks(
    "| Test | Result |\n|---|---|\n| A | <5 mg/L |\n| B | >12 mg/L |",
  );
  const table = blocks.find((b) => b.kind === "table");
  assert.ok(table, "expected a table block");
  assert.deepEqual(table.rows, [
    ["A", "<5 mg/L"],
    ["B", ">12 mg/L"],
  ]);
  assert.equal(
    formatPacketValue({ test: "A", value: "<0.01", unit: "mg/L", flag: "normal" }),
    "<0.01 mg/L",
  );
});

/** Minimal PacketDoc stub recording every drawn string. */
function fakeDoc() {
  const texts = [];
  let pages = 1;
  const noop = () => undefined;
  return {
    texts,
    setFont: noop,
    setFontSize: noop,
    setTextColor: noop,
    setDrawColor: noop,
    setFillColor: noop,
    setLineWidth: noop,
    splitTextToSize: (text) => [String(text)],
    text: (text) => {
      texts.push(String(text));
    },
    line: noop,
    rect: noop,
    addPage: () => {
      pages += 1;
    },
    setPage: noop,
    getNumberOfPages: () => pages,
  };
}

const REPORT_A_LABS = [
  {
    test: "Analyte A",
    canonicalName: "analyte-a",
    value: 5,
    unit: "mg/L",
    refMin: 0,
    refMax: 10,
    flag: "normal",
    date: "2026-12-01",
    sourceLab: "Selected Lab",
  },
];

test("R04: labs-only packet scopes cover period and sources to the selected report", () => {
  const doc = fakeDoc();
  buildDoctorPacket(doc, {
    createdAt: "2026-12-31T10:00:00.000Z", // upload instant — must not be labelled the report date
    reportDay: "2026-12-01",
    summary: "",
    labs: REPORT_A_LABS,
    history: [],
  });
  const drawn = doc.texts.join("\n");
  assert.ok(drawn.includes("2026-12-01"), `cover period missing report day:\n${drawn}`);
  assert.ok(
    !drawn.includes("Report date: 2026-12-31"),
    `upload instant labelled as report date:\n${drawn}`,
  );
  assert.ok(drawn.includes("Selected Lab"), `selected report source missing:\n${drawn}`);
});

test("R04: packet never prints the account holder name as the patient", () => {
  const doc = fakeDoc();
  buildDoctorPacket(doc, {
    createdAt: "2026-12-31T10:00:00.000Z",
    summary: "",
    labs: REPORT_A_LABS,
  });
  const drawn = doc.texts.join("\n");
  assert.ok(!drawn.includes("Prepared for:"), `unexpected patient line:\n${drawn}`);
});

test("C02: a stale summary is labelled in the packet, never presented as current", () => {
  const doc = fakeDoc();
  buildDoctorPacket(doc, {
    createdAt: "2026-12-31T10:00:00.000Z",
    summary: "Analyte A was 5 mg/L.",
    summaryStale: true,
    labs: REPORT_A_LABS,
    history: [],
  });
  const drawn = doc.texts.join("\n");
  assert.ok(
    drawn.includes("written before the latest correction"),
    `stale note missing:\n${drawn}`,
  );
});

test("F03: selected visit questions and confirmed medicines render in the packet", () => {
  const doc = fakeDoc();
  buildDoctorPacket(doc, {
    createdAt: "2026-12-31T10:00:00.000Z",
    summary: "Analyte A was 5 mg/L.",
    labs: REPORT_A_LABS,
    history: [],
    visitQuestions: ["Should I repeat this test in <3 months?", "Chosen question two?"],
    medications: [{ name: "ConfirmedMed", dose: "5 mg", frequency: "daily" }],
  });
  const drawn = doc.texts.join("\n");
  const mineIdx = drawn.indexOf("Chosen question two?");
  const reviewedIdx = drawn.indexOf("Reviewed prompts:");
  assert.ok(
    drawn.includes("Should I repeat this test in <3 months?"),
    `selected question missing:\n${drawn}`,
  );
  assert.ok(drawn.includes("ConfirmedMed"), `confirmed medicine missing:\n${drawn}`);
  assert.ok(
    mineIdx !== -1 && reviewedIdx !== -1 && mineIdx < reviewedIdx,
    "selected questions must precede reviewed prompts",
  );
  assert.ok(
    drawn.includes("Which results need follow-up?"),
    "reviewed prompts retained below selected",
  );
});

test("F03: legacy packets without visitQuestions keep the fixed list only", () => {
  const doc = fakeDoc();
  buildDoctorPacket(doc, {
    createdAt: "2026-12-31T10:00:00.000Z",
    summary: "Analyte A was 5 mg/L.",
    labs: REPORT_A_LABS,
    history: [],
  });
  const drawn = doc.texts.join("\n");
  assert.ok(drawn.includes("Which results need follow-up?"));
  assert.ok(!drawn.includes("Reviewed prompts:"));
});

test("R03: comparators survive a real PDF text round-trip", async () => {
  const pdf = new jsPDF({ unit: "pt", format: "a4" });
  buildDoctorPacket(pdf, {
    createdAt: "2026-12-31T10:00:00.000Z",
    reportDay: "2026-12-01",
    summary: "Results: A <5 mg/L, B >12 mg/L, C ≤5 mg/L, D ≥12 mg/L.",
    labs: [
      {
        test: "Analyte A",
        canonicalName: "analyte-a",
        value: "<5",
        unit: "mg/L",
        refMin: 0,
        refMax: 10,
        flag: "high",
        date: "2026-12-01",
        sourceLab: "Selected Lab",
      },
    ],
    history: [],
  });
  const pages = await pdfPages(pdf.output("arraybuffer"));
  const text = pages.join("\n");
  for (const expected of ["<5", ">12", "<=5", ">=12"]) {
    assert.ok(
      text.includes(expected),
      `missing ${expected} in extracted PDF text:\n${text.slice(0, 800)}`,
    );
  }
});
