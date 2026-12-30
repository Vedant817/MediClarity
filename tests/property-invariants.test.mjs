// Property tests for implicit invariants behind earlier fixed bugs:
//  - Voice context compaction must NEVER exceed its 56 KiB budget, for any
//    generated payload (incl. multibyte text), or the worker rejects the
//    whole snapshot and the voice session cannot start.
//  - OCR grounding provenance (P13 N2): a reference range may only survive
//    grounding when its numbers actually appear in the OCR text; invented
//    ranges are dropped and the flag degrades to "unknown" — never kept.
import assert from "node:assert/strict";
import { test } from "node:test";
import fc from "fast-check";

import {
  compactVoiceContext,
  MAX_COMPACTED_CONTEXT_BYTES,
} from "../src/lib/patient-context-compact.ts";
import { groundExtractedLabsToOcr } from "../src/server/llm/grounding.ts";
import { suggestOrgans } from "../src/lib/anatomy/organ-keywords.ts";
import { httpsOriginFrom, voiceConnectSrcFrom, s3ConnectSrcFrom } from "../src/lib/csp-origins.ts";
import {
  roundConvertedDisplay,
  formatConvertedValue,
  labDisplayOptions,
  labDisplay,
} from "../src/lib/lab-display.ts";
import { configuredSlotsOnDate, firstOpenDate } from "../src/lib/clinic-hours.ts";
import {
  addIsoDays,
  isAppointmentSlotPast,
  normalizeAppointmentTime,
} from "../src/lib/appointment-slot.ts";
import { planQuotaReconciliation } from "../scripts/ops/reconcile-quotas.ts";
import {
  middlewareDisposition,
  PUBLIC_PATTERNS,
  ROUTE_AUTH_API_PATTERNS,
} from "../src/lib/middleware-disposition.ts";
import { shouldRegisterServiceWorkerNow } from "../src/lib/sw-registration.ts";
import { resolveAuthToken } from "../mobile/src/token-retry.ts";
import {
  CHUNK_RETRY_STATUSES,
  CHUNK_MAX_ATTEMPTS,
  isRetryableChunkStatus,
  shouldRetryChunkStatus,
  chunkErrorRethrows,
} from "../mobile/src/upload-retry.ts";
import { consentRows, CONSENT_LABELS } from "../src/lib/consent-display.ts";
import { validateUsername } from "../mobile/src/validation.ts";
import { sha256Hex, matchesModelDigest } from "../src/lib/anatomy/model-digest.ts";
import { withinTolerance, scoreEntry, curatedCodes } from "../eval/runner/scorer.mjs";
import { paywallDialogFeedback, PAYWALL_DIALOG_MESSAGES } from "../src/lib/paywall-feedback.ts";
import { formatCorrectedValuesSection, isCorrectedLab } from "../src/lib/record-chat.ts";
import { plainTextSummary } from "../mobile/src/theme.ts";
import { ORGAN_IDS, MAX_VISUALIZATIONS_PER_REPORT } from "../src/lib/anatomy/types.ts";

const encoder = new TextEncoder();
const byteLen = (v) => encoder.encode(JSON.stringify(v)).byteLength;

const heavyText = fc
  .array(fc.constantFrom("report ", "अ ", "😀", "longsummary ".repeat(20), "x".repeat(400)), {
    minLength: 1,
    maxLength: 30,
  })
  .map((parts) => parts.join(""));

const contextGen = fc.record({
  generatedAt: fc.constant("2026-12-30T00:00:00.000Z"),
  displayName: fc.option(fc.string({ minLength: 1, maxLength: 40 }), { nil: null }),
  preferences: fc.constant({ locale: "en-IN", regionProfile: "IN", dateFormat: "DD/MM/YYYY" }),
  recentReports: fc.array(
    fc.record({
      summary: fc.option(heavyText, { nil: null }),
      reportDate: fc.constant("2026-12-01"),
      sourceLab: fc.option(fc.string({ maxLength: 20 }), { nil: null }),
    }),
    { maxLength: 12 },
  ),
  recentLabs: fc.array(
    fc.record({
      test: fc.option(fc.string({ minLength: 1, maxLength: 30 }), { nil: null }),
      value: fc.float({ min: -1000, max: 1000, noNaN: true }),
      unit: fc.option(fc.string({ maxLength: 12 }), { nil: null }),
      referenceRange: fc.record({
        min: fc.option(fc.float({ min: -100, max: 100, noNaN: true }), { nil: null }),
        max: fc.option(fc.float({ min: -100, max: 1000, noNaN: true }), { nil: null }),
      }),
      flag: fc.constantFrom("normal", "high", "low", "critical", "unknown"),
      date: fc.constant("2026-12-01"),
    }),
    { maxLength: 60 },
  ),
  recordCounts: fc.constant({
    reportCount: 3,
    labCount: 40,
    medicationCount: 2,
    appointmentCount: 1,
  }),
  // Medication fields are bounded by the production write contract
  // (meds route/model cap name at 200 chars) and compaction never trims
  // active medications — generating beyond the contract would assert a
  // bound the system never promised for impossible inputs.
  medicationHistory: fc.array(
    fc.record({
      name: fc.option(fc.string({ minLength: 1, maxLength: 200 }), { nil: null }),
      dose: fc.option(fc.string({ maxLength: 100 }), { nil: null }),
      frequency: fc.option(fc.string({ maxLength: 100 }), { nil: null }),
      startDate: fc.option(fc.string({ maxLength: 10 }), { nil: null }),
      endDate: fc.option(fc.string({ maxLength: 10 }), { nil: null }),
      status: fc.constant("active"),
    }),
    { maxLength: 20 },
  ),
  activeMedications: fc.array(
    fc.record({
      name: fc.option(fc.string({ minLength: 1, maxLength: 200 }), { nil: null }),
      dose: fc.option(fc.string({ maxLength: 100 }), { nil: null }),
      frequency: fc.option(fc.string({ maxLength: 100 }), { nil: null }),
      startDate: fc.option(fc.string({ maxLength: 10 }), { nil: null }),
    }),
    { maxLength: 20 },
  ),
  appointmentHistory: fc.array(
    fc.record({
      providerName: fc.option(fc.string({ minLength: 1, maxLength: 200 }), { nil: null }),
      specialty: fc.option(fc.string({ maxLength: 24 }), { nil: null }),
      appointmentType: fc.option(fc.string({ maxLength: 24 }), { nil: null }),
      date: fc.string({ minLength: 4, maxLength: 12 }),
      time: fc.string({ maxLength: 8 }),
      status: fc.option(fc.string({ maxLength: 12 }), { nil: null }),
    }),
    { maxLength: 20 },
  ),
  upcomingAppointments: fc.array(
    fc.record({
      providerName: fc.option(fc.string({ minLength: 1, maxLength: 200 }), { nil: null }),
      specialty: fc.option(fc.string({ maxLength: 24 }), { nil: null }),
      appointmentType: fc.option(fc.string({ maxLength: 24 }), { nil: null }),
      date: fc.string({ minLength: 4, maxLength: 12 }),
      time: fc.string({ maxLength: 8 }),
    }),
    { maxLength: 20 },
  ),
});

test("compacted voice context never exceeds the 56 KiB budget", () => {
  fc.assert(
    fc.property(contextGen, (context) => {
      const compacted = compactVoiceContext(context);
      assert.ok(
        byteLen(compacted) <= MAX_COMPACTED_CONTEXT_BYTES,
        `compacted ${byteLen(compacted)} <= ${MAX_COMPACTED_CONTEXT_BYTES}`,
      );
    }),
    { numRuns: 200 },
  );
});

test("an already-fitting context is returned byte-identical in size", () => {
  fc.assert(
    fc.property(contextGen, (context) => {
      if (byteLen(context) > MAX_COMPACTED_CONTEXT_BYTES) return;
      const compacted = compactVoiceContext(context);
      assert.equal(byteLen(compacted), byteLen(context));
    }),
    { numRuns: 100 },
  );
});

// ---------------------------------------------------------------------------
// OCR grounding provenance.

const labGen = fc.record({
  test: fc.constantFrom("Hemoglobin", "LDL", "Glucose", "TSH"),
  value: fc.integer({ min: 1, max: 999 }),
  unit: fc.constantFrom("g/dL", "mg/dL", "mmol/L"),
  refMin: fc.option(fc.integer({ min: 1, max: 500 }), { nil: null }),
  refMax: fc.option(fc.integer({ min: 501, max: 2000 }), { nil: null }),
  flag: fc.constantFrom("normal", "high", "low"),
  printedCritical: fc.constant(false),
  source: fc.constant("ocr"),
});

function numberAppearsInOcr(value, ocrText) {
  // Grounding normalizes numbers (14 -> "14.0", 1,000 -> 1000); compare on
  // digit-normalized text so grouped/decimal spellings match equivalently.
  const normalized = ocrText.replace(/(\d),(?=\d{3}\b)/g, "$1");
  const forms = [String(value), `${value}.0`];
  return forms.some((f) => normalized.includes(f));
}

test("grounded reference ranges only survive when their numbers appear in the OCR text", () => {
  fc.assert(
    fc.property(
      fc.array(labGen, { minLength: 1, maxLength: 4 }),
      fc.array(fc.string({ minLength: 0, maxLength: 60 }), { maxLength: 8 }),
      (labs, ocrLines) => {
        const ocrText = ocrLines.join("\n");
        const grounded = groundExtractedLabsToOcr(
          labs.map((l) => ({ ...l, refText: null })),
          ocrText,
        );
        assert.equal(grounded.length, labs.length);
        for (const g of grounded) {
          if (g.refMin !== undefined && g.refMin !== null) {
            assert.ok(
              numberAppearsInOcr(g.refMin, ocrText),
              `refMin ${g.refMin} must appear in OCR ${JSON.stringify(ocrText)}`,
            );
          }
          if (g.refMax !== undefined && g.refMax !== null) {
            assert.ok(
              numberAppearsInOcr(g.refMax, ocrText),
              `refMax ${g.refMax} must appear in OCR ${JSON.stringify(ocrText)}`,
            );
          }
          // Contract (grounding.ts doc): range failure (or no range at all)
          // drops the range and degrades flag to "unknown"; a value-only
          // grounding failure preserves the row/flag for auditability.
          if (g.referenceRangeSource === "missing") {
            assert.equal(g.flag, "unknown", "missing range degrades flag to unknown");
            assert.equal(g.refMin, undefined);
            assert.equal(g.refMax, undefined);
          } else {
            assert.equal(g.referenceRangeSource, "lab_provided");
          }
        }
      },
    ),
    { numRuns: 300 },
  );
});

test("grounding never invents a refText: OCR without the range drops it", () => {
  fc.assert(
    fc.property(fc.integer({ min: 2, max: 98 }), fc.integer({ min: 101, max: 900 }), (lo, hi) => {
      const [grounded] = groundExtractedLabsToOcr(
        [
          {
            test: "Hemoglobin",
            value: 14,
            unit: "g/dL",
            refMin: null,
            refMax: null,
            refText: `${lo}-${hi}`,
            flag: "normal",
            printedCritical: false,
            source: "ocr",
          },
        ],
        "Hemoglobin 14.0 g/dL",
      );
      assert.equal(grounded.refText, undefined);
      assert.equal(grounded.flag, "unknown");
    }),
    { numRuns: 100 },
  );
});

// ---------------------------------------------------------------------------
// Anatomy matcher (F-SU-63/64/65): closed taxonomy, negation, laterality.

const CORPUS = [
  ["Gastric mucosa", "stomach"],
  ["lining of the stomach", "stomach"],
  ["frontal sinus", "nose-sinus"],
  ["sphenoidal sinus", "nose-sinus"],
  ["ethmoid air cells", "nose-sinus"],
  ["left ventricle", "heart"],
  ["Right cardiac atrium", "heart"],
  ["Aortic valve", "heart"],
  ["left lobe of liver", "liver"],
  ["right hepatic lobe", "liver"],
  ["pancreatic tail", "pancreas"],
  ["head of the pancreas", "pancreas"],
  ["cortex of the left kidney", "kidney"],
  ["descending colon", "intestine"],
  ["bladder dome", "bladder"],
  ["splenic hilum", "spleen"],
];

test("anatomy matcher: every corpus phrase suggests its own organ first", () => {
  for (const [phrase, organ] of CORPUS) {
    assert.equal(suggestOrgans([], phrase)[0]?.organId, organ, phrase);
  }
});

test("anatomy matcher: negated corpus phrases suggest nothing", () => {
  fc.assert(
    fc.property(fc.constantFrom(...CORPUS.map(([p]) => p)), (phrase) => {
      assert.deepEqual(suggestOrgans([], `No ${phrase} seen`), [], `No ${phrase} seen`);
      assert.deepEqual(suggestOrgans([], `${phrase} nahi dikha`), [], `${phrase} nahi dikha`);
    }),
    { numRuns: 150 },
  );
});

test("anatomy matcher: explicit single side is preserved; both sides never pick right-kidney", () => {
  assert.equal(suggestOrgans([], "left lobe of liver")[0]?.laterality, "left");
  assert.equal(suggestOrgans([], "right hepatic lobe")[0]?.laterality, "right");
  assert.equal(suggestOrgans([], "cortex of the left kidney")[0]?.laterality, "left");
  fc.assert(
    fc.property(fc.constantFrom("left", "right"), (side) => {
      const other = side === "left" ? "right" : "left";
      const suggestions = suggestOrgans([], `${side} and ${other} kidney`);
      assert.ok(
        !suggestions.some((s) => s.organId === "right-kidney"),
        "conflicting sides must not resolve to right-kidney",
      );
    }),
    { numRuns: 50 },
  );
});

test("anatomy matcher: output contract holds for arbitrary text and labs", () => {
  const labGen = fc.record({
    test: fc.option(fc.string({ minLength: 1, maxLength: 40 }), { nil: undefined }),
    canonicalName: fc.option(fc.string({ minLength: 1, maxLength: 40 }), { nil: undefined }),
    flag: fc.option(fc.constantFrom("high", "low", "normal", "unknown"), { nil: undefined }),
  });
  fc.assert(
    fc.property(fc.array(labGen, { maxLength: 6 }), fc.string({ maxLength: 300 }), (labs, text) => {
      const suggestions = suggestOrgans(labs, text);
      assert.ok(suggestions.length <= MAX_VISUALIZATIONS_PER_REPORT, "max 3 visualizations");
      for (let i = 0; i < suggestions.length; i += 1) {
        const s = suggestions[i];
        assert.ok(ORGAN_IDS.includes(s.organId), `closed taxonomy: ${s.organId}`);
        assert.ok(s.confidence >= 0.5 && s.confidence <= 1, "confidence in [0.5, 1]");
        assert.ok(s.evidence.length <= 6, "evidence capped at 6");
        for (const e of s.evidence) {
          assert.ok(e.trim().length >= 1 && e.length <= 200, "evidence item bounds");
        }
        if (i > 0) {
          assert.ok(
            suggestions[i - 1].confidence >= s.confidence,
            "sorted by confidence descending",
          );
        }
      }
    }),
    { numRuns: 250 },
  );
});

// ---------------------------------------------------------------------------
// CSP origin derivation (F-SU-53): only well-formed HTTPS URLs contribute;
// credentials/paths/queries never leak into the policy.

test("CSP origin derivation only ever emits clean https/wss origins", () => {
  fc.assert(
    fc.property(
      fc.oneof(
        fc.constant(undefined),
        fc.string({ maxLength: 80 }),
        fc
          .record({
            scheme: fc.constantFrom("https", "http", "ws", "wss", "javascript", ""),
            host: fc.stringMatching(/^[a-z0-9.-]{1,30}$/),
            port: fc.option(fc.integer({ min: 1, max: 65535 }), { nil: undefined }),
            creds: fc.boolean(),
            path: fc.stringMatching(/^[/a-z0-9.-]{0,24}$/),
          })
          .map((p) => {
            const auth = p.creds ? "user:pass@" : "";
            const port = p.port ? `:${p.port}` : "";
            return `${p.scheme}://${auth}${p.host}${port}${p.path}`;
          }),
      ),
      (raw) => {
        const host = "[a-z0-9]([a-z0-9.-]*[a-z0-9])?\\.?";
        const checks = [
          [httpsOriginFrom(raw), new RegExp(`^https://(${host})(:\\d+)?$`)],
          [s3ConnectSrcFrom(raw), new RegExp(`^ https://(${host})(:\\d+)?$`)],
          [
            voiceConnectSrcFrom(raw),
            new RegExp(`^ https://(${host})(:\\d+)? wss://(${host})(:\\d+)?$`),
          ],
        ];
        for (const [out, re] of checks) {
          assert.ok(!out.includes("@"), `no credentials in CSP fragment: ${out}`);
          assert.ok(!out.includes("javascript:"), `no javascript: in CSP fragment: ${out}`);
          assert.ok(!/\s{2,}/.test(out.trim()) || out === "", "single-space separated");
          if (out !== "") {
            assert.ok(
              re.test(out),
              `well-formed origin fragment: ${JSON.stringify(out)} from ${JSON.stringify(raw)}`,
            );
          }
        }
        // Non-HTTPS schemes and garbage never contribute.
        if (typeof raw === "string" && !raw.trim().startsWith("https://")) {
          assert.equal(httpsOriginFrom(raw), "");
          assert.equal(voiceConnectSrcFrom(raw), "");
          assert.equal(s3ConnectSrcFrom(raw), "");
        }
      },
    ),
    { numRuns: 300 },
  );
  // Valid trailing-dot FQDN hosts are preserved (only degenerate dot-only
  // hosts are rejected), matching pre-extraction endpoint behavior.
  assert.equal(httpsOriginFrom("https://example.com."), "https://example.com.");
  assert.equal(
    voiceConnectSrcFrom("https://example.com."),
    " https://example.com. wss://example.com.",
  );
  assert.equal(httpsOriginFrom("https://."), "");
});

// ---------------------------------------------------------------------------
// Display rounding (F-SU-81): never render non-zero as zero; ≤2dp at ≥1;
// ≤2 significant figures below 1.

test("converted display rounding preserves significant digits and never zeroes", () => {
  fc.assert(
    fc.property(
      fc.oneof(
        fc.float({ min: -1e6, max: 1e6, noNaN: true }),
        fc.double({ min: -1, max: 1, noNaN: true }),
        fc.double({ min: -1e-12, max: 1e-12, noNaN: true }),
      ),
      (value) => {
        const rounded = roundConvertedDisplay(value);
        assert.ok(Number.isFinite(rounded) || !Number.isFinite(value));
        if (value !== 0 && Number.isFinite(value)) {
          assert.notEqual(rounded, 0, `non-zero ${value} must never round to 0`);
          assert.equal(Math.sign(rounded), Math.sign(value), "sign preserved");
        }
        if (Math.abs(value) >= 1) {
          const cents = rounded * 100;
          assert.ok(
            Math.abs(cents - Math.round(cents)) < 1e-6,
            `${value} -> ${rounded} has >2 decimal places`,
          );
        } else if (value !== 0) {
          const sig = Number(rounded.toPrecision(2));
          assert.ok(Math.abs(sig - rounded) <= Math.abs(rounded) * 1e-9 + 1e-300, "2 sig figs");
        }
        // String adapter agrees and never prints "0" for non-zero input.
        const text = formatConvertedValue(value);
        if (value !== 0) assert.notEqual(text, "0");
      },
    ),
    { numRuns: 300 },
  );
  assert.equal(roundConvertedDisplay(0), 0);
  assert.equal(roundConvertedDisplay(Number.NaN), Number.NaN);
  // null coerces to 0 via Number(null) — the mobile mirror returns "0".
  assert.equal(formatConvertedValue(null), "0");
  assert.equal(formatConvertedValue(undefined), "");
  assert.equal(formatConvertedValue("abc"), "abc");
});

// ---------------------------------------------------------------------------
// Lab display precedence (F-SU-33/37 family): a corrected row must DISPLAY
// the corrected current value, never the pre-correction printed original;
// the SI toggle only appears when it would show something different.

const labDisplayGen = fc.record({
  value: fc.oneof(
    fc.float({ min: -1000, max: 1000, noNaN: true }),
    fc.string({ minLength: 1, maxLength: 12 }),
  ),
  unit: fc.option(fc.string({ maxLength: 12 }), { nil: null }),
  original: fc.option(
    fc.record({
      value: fc.oneof(
        fc.float({ min: -1000, max: 1000, noNaN: true }),
        fc.string({ minLength: 1, maxLength: 12 }),
      ),
      unit: fc.option(fc.string({ maxLength: 12 }), { nil: null }),
    }),
    { nil: null },
  ),
  ucumUnit: fc.option(fc.string({ maxLength: 12 }), { nil: null }),
  canonicalValue: fc.option(fc.float({ min: -1000, max: 1000, noNaN: true }), { nil: null }),
  confidence: fc.option(fc.constantFrom("corrected", "extracted", "verified"), { nil: null }),
  correctionCount: fc.option(fc.integer({ min: 0, max: 5 }), { nil: undefined }),
});

test("lab display: corrected rows always show the corrected value, never the original", () => {
  fc.assert(
    fc.property(labDisplayGen, (lab) => {
      const corrected = (lab.correctionCount ?? 0) > 0 || lab.confidence === "corrected";
      const options = labDisplayOptions(lab);
      if (corrected) {
        assert.equal(options.printed.value, lab.value);
        assert.equal(options.printed.unit, lab.unit ?? "");
      } else if (lab.original != null) {
        assert.equal(options.printed.value, lab.original.value);
        assert.equal(options.printed.unit, lab.original.unit ?? lab.unit ?? "");
      } else {
        assert.equal(options.printed.value, lab.value);
      }
    }),
    { numRuns: 250 },
  );
});

test("lab display: SI toggle only when an original exists and forms differ; si mode falls back to printed", () => {
  fc.assert(
    fc.property(labDisplayGen, (lab) => {
      const options = labDisplayOptions(lab);
      if (lab.original == null) {
        assert.equal(options.canToggle, false, "no original => nothing to toggle");
      }
      if (options.canToggle) {
        const printed = labDisplay(lab, "printed");
        const si = labDisplay(lab, "si");
        assert.ok(
          printed.value !== si.value || printed.unit !== si.unit,
          "toggle must show something different",
        );
      }
      if (!options.canToggle) {
        assert.deepEqual(labDisplay(lab, "si"), labDisplay(lab, "printed"));
      }
    }),
    { numRuns: 250 },
  );
});

// ---------------------------------------------------------------------------
// Availability seek (F-SU-55): firstOpenDate returns the FIRST horizon date
// with an unbooked, non-past slot — or null only when the whole horizon
// has none. Oracle recomputed here from the primitive slot/normalize/past
// helpers, not by re-calling the function under test.

const SLOT_POOL = ["09:00", "10:00", "11:00", "14:00", "15:00", "16:30"];

test("firstOpenDate returns the first date with an available slot, else null", () => {
  const scheduleGen = fc.array(
    fc.record({
      weekday: fc.integer({ min: 0, max: 6 }),
      slots: fc.subarray(SLOT_POOL, { minLength: 0 }),
    }),
    { minLength: 1, maxLength: 7 },
  );
  fc.assert(
    fc.property(
      scheduleGen,
      fc.integer({ min: 0, max: 13 }),
      fc.array(fc.subarray(SLOT_POOL, { minLength: 0 }), { maxLength: 14 }),
      fc.constantFrom(
        "2026-01-05T00:00:00.000Z",
        "2026-06-15T10:30:00.000Z",
        "2027-03-01T23:59:00.000Z",
      ),
      (schedule, startOffset, bookedSets, nowIso) => {
        const startDate = addIsoDays("2026-01-05", startOffset);
        const now = new Date(nowIso);
        const bookedByDate = new Map();
        for (let i = 0; i < bookedSets.length; i += 1) {
          bookedByDate.set(addIsoDays(startDate, i), bookedSets[i]);
        }
        const hasOpen = (date) => {
          const booked = new Set((bookedByDate.get(date) ?? []).map(normalizeAppointmentTime));
          return configuredSlotsOnDate(schedule, date).some(
            (time) => !booked.has(time) && !isAppointmentSlotPast(date, time, now),
          );
        };
        const result = firstOpenDate(schedule, startDate, bookedByDate, 14, now);
        if (result === null) {
          for (let i = 0; i < 14; i += 1) {
            assert.equal(
              hasOpen(addIsoDays(startDate, i)),
              false,
              `horizon day ${i} must be closed`,
            );
          }
        } else {
          assert.ok(hasOpen(result), "result date must have an open slot");
          const resultOffset = Math.round(
            (Date.parse(`${result}T00:00:00Z`) - Date.parse(`${startDate}T00:00:00Z`)) / 86_400_000,
          );
          assert.ok(resultOffset >= 0 && resultOffset < 14, "result inside horizon");
          for (let i = 0; i < resultOffset; i += 1) {
            assert.equal(
              hasOpen(addIsoDays(startDate, i)),
              false,
              `earlier day ${i} must be closed`,
            );
          }
        }
      },
    ),
    { numRuns: 250 },
  );
});

// ---------------------------------------------------------------------------
// Quota reconciliation planning (F-SU-30): stale pending entries are exactly
// the expired ones whose report never landed; active + stale partition the
// pending list; existing reports are never stale; unparseable expiries are
// never treated as expired.

test("quota plan partitions pending into stale (expired+missing) and active counts", () => {
  const NOW = Date.parse("2026-12-30T12:00:00.000Z");
  const entryGen = fc.record({
    reportId: fc.oneof(
      fc.string({ minLength: 1, maxLength: 8 }),
      fc.integer({ min: 0, max: 99999 }),
    ),
    expiresAt: fc.oneof(
      fc.integer({ min: NOW - 10_000_000, max: NOW + 10_000_000 }).map((ms) => new Date(ms)),
      fc
        .integer({ min: NOW - 10_000_000, max: NOW + 10_000_000 })
        .map((ms) => new Date(ms).toISOString()),
      fc.constant("not-a-date"),
    ),
  });
  const rowGen = fc.record({
    _id: fc.string({ minLength: 1, maxLength: 10 }),
    userId: fc.string({ minLength: 1, maxLength: 10 }),
    month: fc.constant("2026-12"),
    used: fc.integer({ min: 0, max: 100 }),
    pending: fc.array(entryGen, { maxLength: 8 }),
  });
  fc.assert(
    fc.property(
      fc.array(rowGen, { maxLength: 5 }),
      fc.array(fc.string({ minLength: 1, maxLength: 8 }), { maxLength: 10 }),
      (rowsInput, existingIds) => {
        // Production quota rows carry unique _id (Mongo documents); dedupe
        // generated collisions so the plan-by-id oracle stays well-defined.
        const seenIds = new Set();
        const rows = rowsInput.filter((r) => {
          const key = String(r._id);
          if (seenIds.has(key)) return false;
          seenIds.add(key);
          return true;
        });
        const existing = new Set(existingIds.map(String));
        const plans = planQuotaReconciliation(rows, existing, NOW);
        const planById = new Map(plans.map((p) => [p.quotaId, p]));
        for (const row of rows) {
          const pending = row.pending ?? [];
          const expectedStale = pending.filter((e) => {
            const ms = new Date(e.expiresAt).getTime();
            return Number.isFinite(ms) && ms <= NOW && !existing.has(String(e.reportId));
          });
          const plan = planById.get(row._id);
          if (expectedStale.length === 0) {
            assert.equal(plan, undefined, "no plan without stale entries");
            continue;
          }
          assert.ok(plan, "plan emitted when stale entries exist");
          assert.equal(plan.userId, row.userId);
          assert.equal(plan.month, row.month);
          assert.equal(plan.staleEntries.length, expectedStale.length);
          assert.equal(
            plan.activePendingCount,
            pending.length - expectedStale.length,
            "active + stale partitions pending",
          );
          for (const stale of plan.staleEntries) {
            assert.ok(!existing.has(String(stale.reportId)), "existing reports never stale");
            assert.ok(new Date(stale.expiresAt).getTime() <= NOW, "stale entries are expired");
          }
        }
      },
    ),
    { numRuns: 250 },
  );
});

// ---------------------------------------------------------------------------
// Corrected-values section (F-SU-80 family): only corrected, named labs are
// listed (tier OR count), capped at 80 lines; empty when none qualify.

test("corrected section lists exactly the corrected named labs, capped at 80", () => {
  const labGen = fc.record({
    canonicalName: fc.option(fc.constantFrom("Hemoglobin", "LDL", "TSH"), { nil: undefined }),
    test: fc.option(fc.constantFrom("Hb", "Cholesterol"), { nil: undefined }),
    value: fc.option(fc.float({ min: -100, max: 1000, noNaN: true }), { nil: null }),
    unit: fc.option(fc.constantFrom("g/dL", "mg/dL"), { nil: null }),
    flag: fc.option(fc.constantFrom("normal", "high", "low"), { nil: null }),
    confidence: fc.option(fc.constantFrom("corrected", "extracted", "verified"), {
      nil: undefined,
    }),
    correctionCount: fc.option(fc.integer({ min: 0, max: 4 }), { nil: undefined }),
    reportLabel: fc.option(fc.constantFrom("CBC · Jan", "Lipid panel"), { nil: undefined }),
    date: fc.option(fc.constant("2026-01-15"), { nil: undefined }),
  });
  fc.assert(
    fc.property(fc.array(labGen, { maxLength: 120 }), (labs) => {
      const section = formatCorrectedValuesSection(labs);
      const qualifying = labs.filter((l) => (l.canonicalName || l.test) && isCorrectedLab(l));
      if (qualifying.length === 0) {
        assert.equal(section, "");
        return;
      }
      const lines = section.split("\n").slice(1);
      assert.equal(lines.length, Math.min(80, qualifying.length));
      for (const line of lines) {
        assert.ok(line.includes("(corrected by you)"), `line marker: ${line}`);
      }
    }),
    { numRuns: 200 },
  );
  // Tier alone or count alone each suffice; neither flag does not.
  assert.equal(isCorrectedLab({ confidence: "corrected", correctionCount: 0 }), true);
  assert.equal(isCorrectedLab({ confidence: "extracted", correctionCount: 2 }), true);
  assert.equal(isCorrectedLab({ confidence: "extracted", correctionCount: 0 }), false);
  assert.equal(isCorrectedLab({}), false);
});

// ---------------------------------------------------------------------------
// Mobile plain-text summaries (F-SU-62): markdown structure must not leak
// raw markers to patients; stripping is idempotent and preserves words.

test("plainTextSummary strips markdown structure and is idempotent", () => {
  const mdGen = fc
    .array(
      fc.constantFrom(
        "# Heading SENTINEL",
        "## Sub heading",
        "**bold words**",
        "*italic*",
        "`code`",
        "- list item",
        "> quoted",
        "[link text](https://example.com)",
        "plain SENTINEL sentence.",
        "| a | b |",
        "|---|---|",
        "1. numbered",
      ),
      { minLength: 1, maxLength: 8 },
    )
    .map((lines) => lines.join("\n"));
  fc.assert(
    fc.property(mdGen, (md) => {
      const out = plainTextSummary(md);
      assert.ok(!/^\s*#{1,6}\s+/m.test(out), `no heading markers: ${JSON.stringify(out)}`);
      assert.ok(!out.includes("**"), `no bold markers: ${JSON.stringify(out)}`);
      assert.ok(!out.includes("`"), `no backticks: ${JSON.stringify(out)}`);
      assert.equal(plainTextSummary(out), out, "idempotent");
      if (md.includes("SENTINEL")) {
        assert.ok(out.includes("SENTINEL"), "content words survive stripping");
      }
    }),
    { numRuns: 250 },
  );
});

// ---------------------------------------------------------------------------
// Middleware disposition (F-SU-56): dashboard + unclassified APIs protect;
// classified APIs and unknown pages fall through (404 for bad URLs, never
// a sign-in redirect); home redirects only when signed in.

function sampleForPattern(pattern) {
  return pattern.endsWith("(.*)") ? `${pattern.slice(0, -4)}x` : pattern;
}

test("middleware disposition: every public/route-auth API sample falls through", () => {
  for (const pattern of [...PUBLIC_PATTERNS, ...ROUTE_AUTH_API_PATTERNS]) {
    const path = sampleForPattern(pattern);
    if (!path.startsWith("/api")) continue;
    assert.equal(middlewareDisposition(path, false), "passthrough", `${pattern} -> ${path}`);
  }
});

test("middleware disposition: dashboard always protects, unknown pages/APIs classify correctly", () => {
  fc.assert(
    fc.property(
      // Exclude segments that themselves start with a protected prefix:
      // "/api-3" and "/dashboard-3" DO start with /api and /dashboard, so
      // "protect" is the correct disposition for them, not passthrough.
      fc
        .stringMatching(/^[a-z0-9-]{1,16}$/)
        .filter((s) => !s.startsWith("api") && !s.startsWith("dashboard")),
      fc.integer({ min: 0, max: 999 }),
      fc.boolean(),
      (segment, n, signedIn) => {
        assert.equal(middlewareDisposition(`/dashboard/${segment}`, signedIn), "protect");
        assert.equal(middlewareDisposition(`/dashboard`, signedIn), "protect");
        // Unknown page paths fall through (404), never protect.
        assert.equal(middlewareDisposition(`/${segment}-${n}`, signedIn), "passthrough");
        // Unclassified API paths protect.
        assert.equal(middlewareDisposition(`/api/zzqx-${segment}-${n}`, signedIn), "protect");
      },
    ),
    { numRuns: 250 },
  );
  assert.equal(middlewareDisposition("/", true), "redirect-dashboard");
  assert.equal(middlewareDisposition("/", false), "passthrough");
  // Exact classified API stays out of middleware protection (in-route 401).
  assert.equal(middlewareDisposition("/api/voice/session", false), "passthrough");
  assert.equal(middlewareDisposition("/api/voice/context", false), "passthrough");
  assert.equal(middlewareDisposition("/api/health", false), "passthrough");
});

// ---------------------------------------------------------------------------
// Service-worker registration timing (F-SU-57): register immediately only
// when the document is already complete; every other state defers to the
// load listener (never lost, never early).

test("SW registration decision: immediate iff readyState is exactly complete", () => {
  fc.assert(
    fc.property(fc.string({ maxLength: 30 }), (readyState) => {
      assert.equal(shouldRegisterServiceWorkerNow(readyState), readyState === "complete");
    }),
    { numRuns: 200 },
  );
  assert.equal(shouldRegisterServiceWorkerNow("complete"), true);
  assert.equal(shouldRegisterServiceWorkerNow("interactive"), false);
  assert.equal(shouldRegisterServiceWorkerNow("loading"), false);
});

// ---------------------------------------------------------------------------
// Mobile auth-token retry (F-SU-61): bounded attempts through the Clerk
// session-restore window; provider throws count as misses, never propagate;
// delays happen only between attempts.

test("token retry: first non-empty token wins within the attempt budget", async () => {
  const outcomeGen = fc.constantFrom("null", "empty", "throw", "token");
  await fc.assert(
    fc.asyncProperty(
      fc.array(outcomeGen, { maxLength: 8 }),
      fc.integer({ min: 1, max: 6 }),
      async (outcomes, attempts) => {
        let calls = 0;
        let sleeps = 0;
        const fetchToken = async () => {
          const outcome = outcomes[Math.min(calls, outcomes.length - 1)] ?? "null";
          calls += 1;
          if (outcome === "throw") throw new Error("provider exploded");
          return outcome === "token" ? "tok-abc" : outcome === "empty" ? "" : null;
        };
        const result = await resolveAuthToken(fetchToken, {
          attempts,
          delayMs: 1,
          sleep: async () => {
            sleeps += 1;
          },
        });
        const firstTokenAt = outcomes.findIndex((o) => o === "token");
        if (firstTokenAt >= 0 && firstTokenAt < attempts) {
          assert.equal(result, "tok-abc");
          assert.equal(calls, firstTokenAt + 1, "stops at first token");
          assert.equal(sleeps, firstTokenAt, "sleeps only between attempts");
        } else {
          assert.equal(result, null);
          assert.equal(calls, attempts, "exhausts exactly the budget");
          assert.equal(sleeps, attempts - 1, "no sleep after final attempt");
        }
      },
    ),
    { numRuns: 250 },
  );
});

// ---------------------------------------------------------------------------
// Consent rows (F-SU-60): every canonical kind renders exactly once;
// essential is locked on; missing records default non-essential to granted
// with the withdraw hint; present records reflect their granted state.

test("consent rows cover every canonical kind with correct defaults and locking", () => {
  const entryGen = fc.record({
    kind: fc.constantFrom(...Object.keys(CONSENT_LABELS), "unknown_kind"),
    version: fc.string({ minLength: 1, maxLength: 12 }),
    granted: fc.boolean(),
  });
  fc.assert(
    fc.property(fc.array(entryGen, { maxLength: 8 }), (entries) => {
      const rows = consentRows(entries);
      assert.deepEqual(
        rows.map((r) => r.kind),
        Object.keys(CONSENT_LABELS),
        "one row per canonical kind, in label order",
      );
      for (const row of rows) {
        const first = entries.find((e) => e.kind === row.kind);
        if (row.kind === "essential_processing") {
          assert.equal(row.locked, true);
          assert.equal(row.checked, true, "essential always on");
          assert.equal(row.suffix, first ? ` Current policy version: ${first.version}.` : "");
        } else {
          assert.equal(row.locked, false);
          if (first) {
            assert.equal(row.checked, first.granted);
            assert.equal(row.suffix, ` Current policy version: ${first.version}.`);
          } else {
            assert.equal(row.checked, true, "missing record defaults to granted");
            assert.equal(row.suffix, " Currently on by default — turn off to withdraw.");
          }
        }
        assert.equal(row.label, CONSENT_LABELS[row.kind].label);
        assert.equal(row.hint, CONSENT_LABELS[row.kind].hint);
      }
    }),
    { numRuns: 250 },
  );
});

// ---------------------------------------------------------------------------
// Mobile username rules (F-SU-67) + anatomy model digest pin (F-SU-66).

test("username validation: valid iff length>=4, restricted charset, not all-numeric", () => {
  fc.assert(
    fc.property(fc.string({ maxLength: 24 }), (handle) => {
      const err = validateUsername(handle);
      const expectedValid =
        handle.length >= 4 && /^[A-Za-z0-9_-]+$/.test(handle) && !/^\d+$/.test(handle);
      assert.equal(err === null, expectedValid, `handle=${JSON.stringify(handle)} err=${err}`);
    }),
    { numRuns: 300 },
  );
});

test("model digest: pin matches only the exact bytes (known vectors + tamper)", async () => {
  assert.equal(sha256Hex.length >= 0, true);
  assert.equal(
    await sha256Hex(new Uint8Array()),
    "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
  );
  assert.equal(
    await sha256Hex(new TextEncoder().encode("abc")),
    "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
  );
  await fc.assert(
    fc.asyncProperty(fc.uint8Array({ minLength: 1, maxLength: 512 }), async (bytes) => {
      const digest = await sha256Hex(bytes);
      assert.match(digest, /^[0-9a-f]{64}$/);
      assert.equal(await matchesModelDigest(bytes, digest), true);
      const tampered = Uint8Array.from(bytes);
      tampered[tampered.length - 1] ^= 0xff;
      assert.equal(await matchesModelDigest(tampered, digest), false);
      assert.equal(await matchesModelDigest(bytes, digest.toUpperCase()), false);
    }),
    { numRuns: 120 },
  );
});

// ---------------------------------------------------------------------------
// Eval scorer (F-SU-19): invented ranges and non-curated codes are issues;
// tolerance is reflexive and monotone; missing range degrades flag checks.

test("withinTolerance: reflexive, undefined rules, monotone in tol", () => {
  fc.assert(
    fc.property(
      fc.float({ noNaN: true, min: -1e6, max: 1e6 }),
      fc.float({ noNaN: true, min: -1e3, max: 1e3 }),
      fc.float({ noNaN: true, min: 0, max: 1 }),
      fc.float({ noNaN: true, min: 0, max: 1 }),
      (expected, delta, tol, extra) => {
        assert.equal(withinTolerance(expected, expected, tol), true, "reflexive");
        const actual = expected + delta;
        if (withinTolerance(actual, expected, tol)) {
          assert.equal(
            withinTolerance(actual, expected, tol + extra),
            true,
            "monotone: widening tol preserves acceptance",
          );
        }
      },
    ),
    { numRuns: 150 },
  );
  assert.equal(withinTolerance(undefined, undefined), true);
  assert.equal(withinTolerance(undefined, 1), false);
  assert.equal(withinTolerance(1, undefined), false);
});

test("scoreEntry flags invented ranges and non-curated codes", () => {
  // No printed interval => the dataset convention is flag "unknown".
  const baseEntry = { test: "Hemoglobin", value: 14, unit: "g/dL", flag: "unknown" };
  const baseActual = (overrides = {}) => ({
    value: 14,
    unit: "g/dL",
    refMin: undefined,
    refMax: undefined,
    flag: "unknown",
    canonicalName: undefined,
    loinc: null,
    localCode: "MC-UNMAPPED-HGB",
    normalization: { loincMapping: "none" },
    referenceRangeSource: "missing",
    ...overrides,
  });
  // Perfect row: no invented range issues.
  assert.deepEqual(scoreEntry(baseEntry, baseActual()), []);
  // Invented refMax with no printed interval is always an issue.
  const invented = scoreEntry(baseEntry, baseActual({ refMax: 15.5, flag: "normal" }));
  assert.ok(
    invented.some((i) => i.includes("although none was printed")),
    invented.join("; "),
  );
  // Non-curated standard code is always an issue.
  fc.assert(
    fc.property(fc.stringMatching(/^[0-9]{4,5}-[0-9]$/), (code) => {
      fc.pre(!curatedCodes.has(code));
      const issues = scoreEntry(baseEntry, baseActual({ loinc: code }));
      assert.ok(
        issues.some((i) => i.includes("not in the curated table")),
        `uncurated code ${code} must be flagged`,
      );
    }),
    { numRuns: 100 },
  );
  // Printed interval but missing/lab_provided source mismatch is an issue.
  const withRange = scoreEntry(
    { ...baseEntry, expect: { refMin: 12, refMax: 15.5 } },
    baseActual({ refMin: 12, refMax: 15.5, flag: "normal", referenceRangeSource: "missing" }),
  );
  assert.ok(
    withRange.some((i) => i.startsWith("range_source")),
    withRange.join("; "),
  );
});

// ---------------------------------------------------------------------------
// Paywall dialog feedback (F-SU-54): a paywall raised inside the report
// dialog must always pair the page-top card with a visible in-dialog
// message — never one without the other.

test("paywall feedback always pairs card with a non-empty in-dialog message", () => {
  fc.assert(
    fc.property(fc.constantFrom(...Object.keys(PAYWALL_DIALOG_MESSAGES)), (feature) => {
      const feedback = paywallDialogFeedback(feature);
      assert.equal(feedback.paywall, feature);
      assert.equal(feedback.actionError, PAYWALL_DIALOG_MESSAGES[feature]);
      assert.ok(feedback.actionError.length > 0, "in-dialog message present");
      assert.ok(feedback.actionError.includes("Pro"), "message names the upgrade");
    }),
    { numRuns: 50 },
  );
  assert.equal(
    paywallDialogFeedback("share").actionError,
    "Sharing requires Pro. Upgrade to create expiring share links.",
  );
  assert.equal(
    paywallDialogFeedback("packet").actionError,
    "Doctor packets are part of Pro for records with more than one report. Upgrade to unlock.",
  );
});

// ---------------------------------------------------------------------------
// Chunk upload retry decisions (F-SU-58 family): only transient statuses
// retry, never past the budget; deterministic errors surface immediately.

test("chunk retry: transient statuses retry within budget, deterministic ones never do", () => {
  fc.assert(
    fc.property(
      fc.integer({ min: 0, max: 599 }),
      fc.integer({ min: 0, max: 3 }),
      (status, attempt) => {
        const retryable = CHUNK_RETRY_STATUSES.includes(status);
        assert.equal(isRetryableChunkStatus(status), retryable);
        assert.equal(
          shouldRetryChunkStatus(status, attempt),
          retryable && attempt < CHUNK_MAX_ATTEMPTS - 1,
        );
      },
    ),
    { numRuns: 300 },
  );
});

test("chunk retry: deterministic errors always rethrow; transient only at budget end", () => {
  fc.assert(
    fc.property(
      fc.oneof(fc.integer({ min: 0, max: 599 }), fc.constant(null)),
      fc.integer({ min: 0, max: 3 }),
      (status, attempt) => {
        const deterministic = status !== null && status !== 0 && status !== 401;
        const expected = deterministic || attempt >= CHUNK_MAX_ATTEMPTS - 1;
        assert.equal(chunkErrorRethrows(status, attempt), expected);
      },
    ),
    { numRuns: 300 },
  );
});
