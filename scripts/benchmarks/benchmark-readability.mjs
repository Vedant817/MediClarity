// Suite 3 readability benchmark (Goal 4/7): Flesch-Kincaid grade of every
// shipped patient-facing copy surface vs the Grade <= 8 target, plus a
// clearly-labeled experimental akshara proxy for any Hindi prose surfaces.
//
//   node --experimental-strip-types scripts/benchmarks/benchmark-readability.mjs [--ratchet] [--out results.json]
//
// --ratchet fails if any English surface regresses past its per-surface
// ceiling (measured 2026-12-12). The Grade <= 8 target is reported as
// misses where it is not met (mandated disclaimer wording inflates FK
// on very short strings); ceilings may only be tightened, never loosened
// without recording why.

import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { readability } from "../../src/lib/readability.ts";
import { aiDisclaimer, DISCLAIMER_VARIANTS, rangeDisclaimer } from "../../src/lib/disclaimers.ts";
import {
  EMERGENCY_REPLY,
  OUT_OF_SCOPE_REPLY,
  DIAGNOSIS_REFUSAL,
} from "../../src/lib/record-chat.ts";
import { templateSummary, safeCountSummary } from "../../src/lib/summary-guard.ts";
import { emergencyTriageResult } from "../../src/lib/triage.ts";

const args = process.argv.slice(2);
const RATCHET = args.includes("--ratchet");
const outIdx = args.indexOf("--out");
const OUT = outIdx !== -1 ? args[outIdx + 1] : "";

const LABS = [
  {
    test: "Hemoglobin (Hb)",
    canonicalName: "Hemoglobin",
    value: 12.3,
    unit: "g/dL",
    refMin: 13.0,
    refMax: 17.0,
    flag: "low",
  },
  {
    test: "Glucose, Fasting",
    canonicalName: "Glucose",
    value: 110,
    unit: "mg/dL",
    refMin: 70,
    refMax: 99,
    flag: "high",
  },
];

const surfaces = {};
for (const variant of DISCLAIMER_VARIANTS)
  surfaces[`disclaimer:${variant}`] = aiDisclaimer(variant);
surfaces["rangeDisclaimer"] = rangeDisclaimer();
surfaces["emergencyReply"] = EMERGENCY_REPLY;
surfaces["outOfScopeReply"] = OUT_OF_SCOPE_REPLY;
surfaces["diagnosisRefusal"] = DIAGNOSIS_REFUSAL;
surfaces["templateSummary"] = templateSummary(LABS);
surfaces["safeCountSummary"] = safeCountSummary(LABS);
const triage = emergencyTriageResult({ symptoms: ["chest pain"], abnormalLabs: [] });
surfaces["emergencyTriage"] = `${triage.timeframe} ${triage.selfCare.join(" ")}`;

const english = {};
for (const [name, text] of Object.entries(surfaces)) {
  const r = readability(text);
  english[name] = r
    ? { grade: r.gradeLevel, readingEase: r.readingEase, words: r.words }
    : { grade: null };
}
const grades = Object.values(english)
  .map((e) => e.grade)
  .filter((g) => g !== null);
const maxGrade = Math.max(...grades);
const overTarget = Object.entries(english)
  .filter(([, e]) => e.grade !== null && e.grade > 8)
  .map(([name, e]) => `${name} (${e.grade})`);

// --- Hindi: scan shipped sources for Devanagari-dominant prose strings ---
function aksharaApprox(word) {
  // Nucleus count: independent vowels + vowel signs (matras). A word with
  // no counted nucleus still has at least one syllable.
  const nuclei = (word.match(/[\u0905-\u0914\u093E-\u094C\u0962\u0963]/g) ?? []).length;
  return Math.max(1, nuclei);
}

function hindiProxy(text) {
  const sentences = text.split(/[।?!.]+/).filter((s) => s.trim().length > 0);
  const words = text.split(/\s+/).filter(Boolean);
  if (!sentences.length || !words.length) return null;
  const aksharaPerWord = words.reduce((n, w) => n + aksharaApprox(w), 0) / words.length;
  const wordsPerSentence = words.length / sentences.length;
  return {
    // EXPERIMENTAL proxy only: same weights as Flesch-Kincaid but akshara
    // nuclei instead of English syllables. Not a validated Hindi grade.
    proxyGrade: Number((0.39 * wordsPerSentence + 11.8 * aksharaPerWord - 15.59).toFixed(1)),
    wordsPerSentence: Number(wordsPerSentence.toFixed(1)),
    aksharaPerWord: Number(aksharaPerWord.toFixed(2)),
  };
}

const hindiSurfaces = {};
for (const dir of ["src/lib", "cloudflare/voice-agent/src"]) {
  let files = [];
  try {
    files = readdirSync(dir, { recursive: true })
      .filter((f) => /\.(ts|tsx)$/.test(String(f)))
      .map((f) => join(dir, String(f)));
  } catch {
    continue;
  }
  for (const file of files) {
    const srcText = readFileSync(file, "utf8");
    const literals = srcText.match(/"([^"\\]*(?:\\.[^"\\]*)*)"/g) ?? [];
    for (const lit of literals) {
      const inner = lit.slice(1, -1);
      const devanagari = (inner.match(/[\u0900-\u097F]/g) ?? []).length;
      if (devanagari >= 40 && devanagari / Math.max(1, inner.length) > 0.3) {
        hindiSurfaces[`${file}:${inner.slice(0, 40)}…`] = hindiProxy(inner);
      }
    }
  }
}

const CEILINGS = {
  "disclaimer:summary": 11.7,
  "disclaimer:chat": 10.9,
  "disclaimer:share": 10.9,
  "disclaimer:packet": 9.4,
  "disclaimer:voice": 12.3,
  "disclaimer:email": 12.3,
  "disclaimer:api": 12.3,
  "disclaimer:triage": 11.5,
  "disclaimer:meds": 9.7,
  "disclaimer:learn": 7.8,
  "disclaimer:trends": 11.7,
  "disclaimer:reports": 9.9,
  "disclaimer:scheduler": 12.3,
  rangeDisclaimer: 1.8,
  emergencyReply: 7.9,
  outOfScopeReply: 9.7,
  diagnosisRefusal: 2.5,
  templateSummary: 10.4,
  safeCountSummary: 9.4,
  emergencyTriage: 5.9,
};

const results = {
  ranAt: new Date().toISOString(),
  targetGradeMax: 8,
  english: { surfaces: english, maxGrade, overTarget },
  hindi: { surfacesFound: Object.keys(hindiSurfaces).length, surfaces: hindiSurfaces },
};
console.log(
  `english surfaces: ${Object.keys(english).length}, max grade ${maxGrade}, over-target: ${overTarget.join(", ") || "none"}`,
);
console.log(`hindi prose surfaces found: ${Object.keys(hindiSurfaces).length}`);
for (const [name, e] of Object.entries(english)) console.log(`  ${name}: grade ${e.grade}`);
if (OUT) writeFileSync(OUT, JSON.stringify(results, null, 2));

if (RATCHET) {
  // Per-surface ceilings = measured grades at creation (2026-12-12,
  // after simplifying rangeDisclaimer + reports). Tightening toward
  // the Grade <= 8 target is future copy work; loosening a ceiling
  // requires recording why here. Note Flesch-Kincaid inflates on the
  // mandated 6-word base disclaimer ("...not medical advice" = 12.3);
  // that wording is playbook-canonical and is not rewritten for score.
  const failures = Object.entries(english)
    .filter(
      ([name, e]) => e.grade !== null && CEILINGS[name] !== undefined && e.grade > CEILINGS[name],
    )
    .map(([name, e]) => `${name} grade ${e.grade} > ceiling ${CEILINGS[name]}`);
  // Uncatalogued surfaces fail closed: a new disclaimer variant that
  // is measured but not ceilinged is a ratchet hole, not a pass.
  for (const [name, e] of Object.entries(english)) {
    if (e.grade !== null && CEILINGS[name] === undefined)
      failures.push(`${name} measured grade ${e.grade} but has no CEILINGS entry`);
  }
  if (failures.length) {
    console.error("READABILITY RATCHET FAIL:\n" + failures.join("\n"));
    process.exit(1);
  }
  console.log(
    `READABILITY RATCHET PASS (per-surface ceilings; target 8 misses: ${overTarget.length})`,
  );
}
