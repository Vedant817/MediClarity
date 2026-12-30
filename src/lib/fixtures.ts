// T0.12 — deterministic provider fixtures.
//
// WHY THIS EXISTS
// Without vendor credentials (Groq, Mistral, Cloudinary) the product cannot be
// run, so it cannot be exercised by a human, a QA pass, or an end-to-end test.
// That is why ALLOW_DEVELOPMENT_FIXTURES was declared in the configuration
// schema but read by nothing: the flag promised coverage that did not exist.
//
// WHAT IT IS
// Three substitutes behind the existing interfaces, so no call site changes:
//
//   - fixtureChatModel  : stands in for LangChain's chat model (`invoke(prompt)`)
//   - fixtureOcr        : stands in for Mistral OCR (`{ pages: [...] }`)
//   - fixtureStorage    : stands in for the Cloudinary uploader (disk, under
//                         .local-fixtures/, which is gitignored)
//
// SAFETY RULES, all enforced rather than documented
// 1. `assertProductionReady` refuses to boot with ALLOW_DEVELOPMENT_FIXTURES set,
//    so a deployed process cannot reach this module with fixtures active.
// 2. Every entry point re-checks that refusal independently, so even a misconfigured
//    process fails loudly instead of serving invented lab values as if they were
//    read from a patient's document.
//
// DETERMINISM
// Output depends only on the input text, never on the clock or a random seed, so
// the same document always produces the same result. That is what makes a fixture
// usable in an assertion; a random fake would make every test flaky.
//
// CLINICAL SAFETY
// The fixture values come from the WHOLE-BLOOD-COUNT style panel in
// FIXTURE_REPORT_TEXT, including one out-of-range value, so the flagging path is
// actually exercised. The summary is informational only: it describes what the
// document says and points to a clinician. It never names a condition, and it
// never suggests a dose — see tests/fixtures.test.mjs, which asserts both.
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { readRawEnv } from "./env.ts";

/**
 * Refuses to serve fixtures anywhere that could be a real deployment.
 *
 * Reads the two variables raw rather than through the schema: if the flag is
 * set in production the schema is *already* invalid, and a validating read
 * would throw a generic configuration error that hides the real cause.
 */
function assertFixturesAllowed(): void {
  if (readRawEnv("NODE_ENV") === "production") {
    throw new Error(
      "Development fixtures cannot run in production. They return invented lab values that would be indistinguishable from a patient's own results.",
    );
  }
  if (readRawEnv("ALLOW_DEVELOPMENT_FIXTURES") !== "true") {
    throw new Error(
      "ALLOW_DEVELOPMENT_FIXTURES is not enabled. Set it to true in a development environment to use fixtures.",
    );
  }
}

export function fixturesEnabled(): boolean {
  return (
    readRawEnv("ALLOW_DEVELOPMENT_FIXTURES") === "true" && readRawEnv("NODE_ENV") !== "production"
  );
}

/**
 * A synthetic lab document. Entirely invented; no real patient data, no real
 * lab is named. Reference ranges are printed in the document itself, which is
 * what the product must treat as the only legitimate source for them (N2).
 */
export const FIXTURE_REPORT_TEXT = `SAMPLE DIAGNOSTIC LABORATORY - SYNTHETIC FIXTURE
This document is generated test data. It contains no patient information.

Patient: FIXTURE PATIENT        MRN: 000000
Collected: 2026-03-04          Reported: 2026-03-04
Ordering physician: FIXTURE CLINICIAN

COMPLETE BLOOD COUNT
Haemoglobin          11.2 g/dL     13.0 - 17.0     LOW
Haematocrit          33.4 %         38.0 - 50.0     LOW
Mean Corpuscular Volume (MCV)  78 fL   80 - 100      LOW
White Cell Count      7.1 10^3/uL   4.0 - 11.0      NORMAL
Platelets            232 10^3/uL    150 - 450      NORMAL

BIOCHEMISTRY
Glucose              104 mg/dL      70 - 110       NORMAL
Creatinine           0.9 mg/dL      0.6 - 1.2      NORMAL
Sodium               139 mmol/L     136 - 145     NORMAL
Potassium            4.1 mmol/L     3.5 - 5.1      NORMAL
ALT                  27 U/L         7 - 56         NORMAL
TSH                  2.4 uIU/mL     0.4 - 4.0      NORMAL

LIPID PROFILE
Total Cholesterol    196 mg/dL      < 200         NORMAL
LDL Cholesterol      118 mg/dL      < 130         NORMAL
HDL Cholesterol      58 mg/dL       > 40          NORMAL
Triglycerides        142 mg/dL      < 150         NORMAL

End of synthetic fixture report.`;

interface FixtureLab {
  test: string;
  value: number;
  unit: string;
  refMin?: number;
  refMax?: number;
  flag: "normal" | "high" | "low";
}

/**
 * The panels above, in the shape `extractedLabSchema` expects. Kept as data
 * rather than re-parsed from the text so a fixture cannot drift from the
 * document it claims to describe.
 */
const FIXTURE_LABS: FixtureLab[] = [
  { test: "Haemoglobin", value: 11.2, unit: "g/dL", refMin: 13.0, refMax: 17.0, flag: "low" },
  { test: "Haematocrit", value: 33.4, unit: "%", refMin: 38.0, refMax: 50.0, flag: "low" },
  {
    test: "Mean Corpuscular Volume (MCV)",
    value: 78,
    unit: "fL",
    refMin: 80,
    refMax: 100,
    flag: "low",
  },
  {
    test: "White Cell Count",
    value: 7.1,
    unit: "10^3/uL",
    refMin: 4.0,
    refMax: 11.0,
    flag: "normal",
  },
  { test: "Platelets", value: 232, unit: "10^3/uL", refMin: 150, refMax: 450, flag: "normal" },
  { test: "Glucose", value: 104, unit: "mg/dL", refMin: 70, refMax: 110, flag: "normal" },
  { test: "Creatinine", value: 0.9, unit: "mg/dL", refMin: 0.6, refMax: 1.2, flag: "normal" },
  { test: "Sodium", value: 139, unit: "mmol/L", refMin: 136, refMax: 145, flag: "normal" },
  { test: "Potassium", value: 4.1, unit: "mmol/L", refMin: 3.5, refMax: 5.1, flag: "normal" },
  { test: "ALT", value: 27, unit: "U/L", refMin: 7, refMax: 56, flag: "normal" },
  { test: "TSH", value: 2.4, unit: "uIU/mL", refMin: 0.4, refMax: 4.0, flag: "normal" },
  { test: "Total Cholesterol", value: 196, unit: "mg/dL", refMax: 200, flag: "normal" },
  { test: "LDL Cholesterol", value: 118, unit: "mg/dL", refMax: 130, flag: "normal" },
  { test: "HDL Cholesterol", value: 58, unit: "mg/dL", refMin: 40, flag: "normal" },
  { test: "Triglycerides", value: 142, unit: "mg/dL", refMax: 150, flag: "normal" },
];

/** Values the product should read back out of the fixture document. */
export function fixtureLabs(): FixtureLab[] {
  assertFixturesAllowed();
  return FIXTURE_LABS.map((lab) => ({ ...lab }));
}

/** The structured-extraction reply, already in the schema's shape. */
export function fixtureExtractionReply(): string {
  assertFixturesAllowed();
  return JSON.stringify(
    FIXTURE_LABS.map((lab) => ({
      test: lab.test,
      value: lab.value,
      unit: lab.unit,
      refMin: lab.refMin ?? null,
      refMax: lab.refMax ?? null,
      flag: lab.flag,
      reportDate: "2026-03-04",
      source: "SAMPLE DIAGNOSTIC LABORATORY - SYNTHETIC FIXTURE",
      sourceLab: "Fixture Lab",
      sourceCountry: "IN",
    })),
  );
}

/**
 * The patient-facing summary. Informational only: it reports what the document
 * printed, says which values fell outside the printed ranges, and points to a
 * clinician. It does not name a condition or suggest anything to take or do
 * (playbook §1 N1 and N11).
 */
export function fixtureSummaryReply(): string {
  assertFixturesAllowed();
  return [
    "This report lists 15 test results across a blood count, biochemistry, thyroid, and lipid panel.",
    "Most results sit within the reference ranges printed on the report itself.",
    "Three results fall below the ranges printed on the document: Haemoglobin (11.2 g/dL, range 13.0-17.0), Haematocrit (33.4 %, range 38.0-50.0), and Mean Corpuscular Volume (78 fL, range 80-100).",
    "These are the values the laboratory printed. This summary explains what your document says; it is not an interpretation or a diagnosis.",
    "Please discuss these results with the clinician who ordered the test. They can explain what they mean for you and whether anything needs to be done.",
  ].join("\n\n");
}

/** A minimal stand-in for a LangChain chat model. */
export class FixtureChatModel {
  readonly task: string;

  constructor(task: string) {
    assertFixturesAllowed();
    this.task = task;
  }

  /**
   * Accepts whatever the real model accepts: a plain prompt string, or the
   * `SystemMessage | HumanMessage | AIMessage[]` array several call sites send.
   * The parameter is `unknown` on purpose — widening the interface here is what
   * lets every existing call site work unchanged.
   */
  async invoke(input: unknown): Promise<{ content: string }> {
    assertFixturesAllowed();
    const text = flattenPrompt(input);
    const wantsStructuredLabs =
      this.task === "extract" ||
      /json array/i.test(text) ||
      (/analyte|test name/i.test(text) && /\[\s*\{/.test(text));
    const content = wantsStructuredLabs ? fixtureExtractionReply() : fixtureSummaryReply();
    return { content };
  }
}

/** Reduce a prompt in any accepted shape to searchable plain text. */
function flattenPrompt(input: unknown): string {
  if (typeof input === "string") return input;
  if (Array.isArray(input)) {
    return input
      .map((message) => {
        if (typeof message === "string") return message;
        if (message && typeof message === "object" && "content" in message) {
          const content = (message as { content: unknown }).content;
          return typeof content === "string" ? content : JSON.stringify(content);
        }
        return JSON.stringify(message);
      })
      .join("\n");
  }
  if (input && typeof input === "object" && "content" in input) {
    const content = (input as { content: unknown }).content;
    return typeof content === "string" ? content : JSON.stringify(content);
  }
  return String(input ?? "");
}

/** The page shape every OCR consumer reads: `index` plus the extracted text. */
export interface FixtureOcrPage {
  index: number;
  markdown: string;
}

export interface FixtureOcrResult {
  pages: FixtureOcrPage[];
}

/**
 * Fixture OCR: returns the synthetic document as a single page.
 *
 * `src/lib/ocr.ts` casts this to the vendor response type at its boundary, so
 * consumers of `runOcr*` see exactly one type whether a vendor or the fixture
 * answered.
 */
export function fixtureOcrResult(): FixtureOcrResult {
  assertFixturesAllowed();
  return { pages: [{ index: 0, markdown: FIXTURE_REPORT_TEXT }] };
}

// --- Storage ----------------------------------------------------------------

const FIXTURE_UPLOAD_ROOT = join(process.cwd(), ".local-fixtures", "uploads");

export interface FixtureUpload {
  public_id: string;
  secure_url: string;
  resource_type: string;
  format: string;
  bytes: number;
  created_at: string;
}

function extensionFor(contentType: string): string {
  if (contentType.includes("pdf")) return "pdf";
  if (contentType.includes("png")) return "png";
  if (contentType.includes("webp")) return "webp";
  return "jpg";
}

/**
 * Disk-backed stand-in for Cloudinary. Writes under `.local-fixtures/` which is
 * gitignored, so an uploaded document can never enter the repository.
 */
export async function fixtureUpload(
  dataUri: string,
  options: { folder?: string } = {},
): Promise<FixtureUpload> {
  assertFixturesAllowed();
  const match = /^data:([\s\S]*?);base64,([\s\S]*)$/.exec(dataUri);
  if (!match) throw new Error("fixtureUpload expects a data: URI");
  const [, contentType, base64] = match;
  const folder = (options.folder ?? "reports").replace(/[^a-zA-Z0-9_-]/g, "_");
  const id = `${folder}/fixture-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  const extension = extensionFor(contentType);
  const absolute = join(FIXTURE_UPLOAD_ROOT, `${id}.${extension}`);
  mkdirSync(join(FIXTURE_UPLOAD_ROOT, folder), { recursive: true });
  const { writeFileSync } = await import("node:fs");
  writeFileSync(absolute, Buffer.from(base64, "base64"));
  const bytes = readFileSync(absolute).byteLength;
  return {
    public_id: id,
    secure_url: `file://${absolute.replace(/\\/g, "/")}`,
    resource_type: "image",
    format: extension,
    bytes,
    created_at: new Date().toISOString(),
  };
}

export async function fixtureDestroy(publicId: string): Promise<{ result: string }> {
  assertFixturesAllowed();
  for (const extension of ["pdf", "png", "webp", "jpg"]) {
    const candidate = join(FIXTURE_UPLOAD_ROOT, `${publicId}.${extension}`);
    if (existsSync(candidate)) {
      const { unlinkSync } = await import("node:fs");
      unlinkSync(candidate);
      return { result: "ok" };
    }
  }
  return { result: "not found" };
}
