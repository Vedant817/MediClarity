// W15: the document's own modal lab date becomes the report date when the
// upload form left it blank, so chat/reminders/reports cite ONE date.
import test from "node:test";
import assert from "node:assert/strict";
import { modalExtractedReportDate } from "../src/lib/report-date.ts";

test("returns the modal extracted date", () => {
  assert.equal(
    modalExtractedReportDate([
      { reportDate: "2026-12-15" },
      { reportDate: "2026-12-15T08:30:00Z" },
      { reportDate: "2026-12-20" },
    ]),
    "2026-12-15",
  );
});

test("ties break to the earliest date deterministically", () => {
  assert.equal(
    modalExtractedReportDate([{ reportDate: "2026-12-20" }, { reportDate: "2026-12-01" }]),
    "2026-12-01",
  );
});

test("rejects ambiguous locale dates instead of guessing (Codex P2)", () => {
  assert.equal(modalExtractedReportDate([{ reportDate: "01/02/2026" }]), null);
  assert.equal(
    modalExtractedReportDate([{ reportDate: "15/12/2026" }, { reportDate: "2026-12-15" }]),
    "2026-12-15",
  );
});

test("ignores missing and unparseable values", () => {
  assert.equal(modalExtractedReportDate([]), null);
  assert.equal(modalExtractedReportDate(null), null);
  assert.equal(modalExtractedReportDate(undefined), null);
  assert.equal(
    modalExtractedReportDate([{}, { reportDate: "" }, { reportDate: "not-a-date" }]),
    null,
  );
});
