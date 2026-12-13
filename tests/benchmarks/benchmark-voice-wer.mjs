// Suite 4 voice bench (Goal 4/7): hosted-STT word error rate on FLEURS
// test clips (en_us + hi_in, first 15 each) via the Groq Whisper API.
// NO local models (ADR-0021): audio is transcribed by the hosted API
// only. Clips are extracted from the public FLEURS parquet test splits
// (see docs/performance/BENCHMARKS.md Suite 4 for provenance); the
// bench skips loudly without GROQ_API_KEY.
//
//   node --experimental-strip-types tests/benchmarks/benchmark-voice-wer.mjs [--ratchet] [--out results.json]
//
// en_in is absent from the current google/fleurs parquet conversion, so
// en_us stands in for English and the substitution is recorded, not
// hidden. Svarah (Indian English) is gated on HF (HA-014).

import { loadDotEnvIntoProcess } from "../../src/lib/dotenv.ts";
loadDotEnvIntoProcess(".env");

import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const args = process.argv.slice(2);
const RATCHET = args.includes("--ratchet");
const outIdx = args.indexOf("--out");
const OUT = outIdx !== -1 ? args[outIdx + 1] : "";
const CLIPS = process.env.FLEURS_CLIPS_DIR ?? join(tmpdir(), "opencode", "fleurs-cache", "clips");
const MODEL = "whisper-large-v3-turbo";

const MEDICAL = {
  en: [
    "blood",
    "doctor",
    "hospital",
    "medicine",
    "disease",
    "cancer",
    "diabetes",
    "patient",
    "treatment",
    "fever",
    "pain",
    "heart",
    "brain",
    "infection",
    "vitamin",
    "surgery",
    "clinic",
    "health",
    "diet",
    "drug",
  ],
  hi: [
    "खून",
    "डॉक्टर",
    "अस्पताल",
    "दवाई",
    "दवा",
    "बीमारी",
    "बुखार",
    "दर्द",
    "इलाज",
    "रोग",
    "दिल",
    "मस्तिष्क",
    "संक्रमण",
    "विटामिन",
    "शल्य",
    "स्वास्थ्य",
  ],
};

function normalize(text, lang) {
  let t = String(text ?? "").toLowerCase();
  if (lang === "en") t = t.replace(/[^a-z0-9' ]+/g, " ");
  // Hindi: strip punctuation (incl. danda) but keep letters/marks/digits
  // so word boundaries match the English treatment (Tech minor: danda
  // removal previously only stripped ZWJ/ZWNJ).
  else t = t.replace(/[^\p{L}\p{M}\p{N} ]+/gu, " ");
  return t.replace(/\s+/g, " ").trim();
}

function editDistance(a, b) {
  const m = a.length;
  const n = b.length;
  let prev = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i += 1) {
    const cur = [i];
    for (let j = 1; j <= n; j += 1) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return prev[n];
}

const apiKey = process.env.GROQ_API_KEY;
if (!apiKey) {
  const skipped = {
    ranAt: new Date().toISOString(),
    skipped: true,
    reason: "GROQ_API_KEY absent; hosted STT measurement requires it (HA queue if needed).",
  };
  console.log(`VOICE WER SKIP: ${skipped.reason}`);
  if (OUT) writeFileSync(OUT, JSON.stringify(skipped, null, 2));
  process.exit(0);
}

const results = {
  ranAt: new Date().toISOString(),
  model: MODEL,
  provider: "groq-hosted",
  langs: {},
};
for (const lang of ["en_us", "hi_in"]) {
  const meta = JSON.parse(readFileSync(join(CLIPS, `${lang}.json`), "utf8"));
  const apiLang = lang === "hi_in" ? "hi" : "en";
  let werSum = 0;
  let cerSum = 0;
  let clips = 0;
  let medTotal = 0;
  let medHit = 0;
  const latencies = [];
  const failedClips = [];
  for (const item of meta) {
    const wavPath = join(CLIPS, item.file);
    if (!existsSync(wavPath)) continue;
    let res;
    let ms = 0;
    try {
      for (let attempt = 0; attempt < 4; attempt += 1) {
        const attemptForm = new FormData();
        attemptForm.append(
          "file",
          new Blob([readFileSync(wavPath)], { type: "audio/wav" }),
          item.file,
        );
        attemptForm.append("model", MODEL);
        attemptForm.append("language", apiLang);
        const attemptStart = performance.now();
        res = await fetch("https://api.groq.com/openai/v1/audio/transcriptions", {
          method: "POST",
          headers: { Authorization: `Bearer ${apiKey}` },
          body: attemptForm,
          signal: AbortSignal.timeout(120000),
        });
        // Latency = successful attempt only; 429 backoff sleeps are
        // free-tier pacing, recorded separately by the attempt count.
        ms = Math.round(performance.now() - attemptStart);
        if (res.status !== 429) break;
        await new Promise((r) => setTimeout(r, 5000 * (attempt + 1)));
      }
    } catch (err) {
      failedClips.push({ file: item.file, error: String(err).slice(0, 120) });
      console.log(`  ${item.file}: FETCH ERROR ${String(err).slice(0, 100)}`);
      continue;
    }
    if (!res.ok) {
      failedClips.push({ file: item.file, error: `HTTP ${res.status}` });
      console.log(`  ${item.file}: HTTP ${res.status} (${ms} ms)`);
      continue;
    }
    // Latency median counts successful attempts only (Tech minor).
    latencies.push(ms);
    const hyp = normalize((await res.json()).text ?? "", apiLang);
    const ref = normalize(item.transcript, apiLang);
    const refWords = ref.split(" ").filter(Boolean);
    const hypWords = hyp.split(" ").filter(Boolean);
    const wer = refWords.length ? editDistance(refWords, hypWords) / refWords.length : 0;
    const cer = ref.length ? editDistance([...ref], [...hyp]) / [...ref].length : 0;
    werSum += wer;
    cerSum += cer;
    clips += 1;
    for (const term of MEDICAL[apiLang]) {
      if (ref.includes(term)) {
        medTotal += 1;
        if (hyp.includes(term)) medHit += 1;
      }
    }
    console.log(`  ${item.file}: WER=${wer.toFixed(3)} CER=${cer.toFixed(3)} ${ms}ms`);
  }
  latencies.sort((a, b) => a - b);
  results.langs[lang] = {
    clips,
    failedClips,
    meanWER: clips ? Number((werSum / clips).toFixed(4)) : null,
    meanCER: clips ? Number((cerSum / clips).toFixed(4)) : null,
    medianLatencyMs: latencies.length ? latencies[Math.floor(latencies.length / 2)] : null,
    medicalTerms: { present: medTotal, recognized: medHit },
  };
  console.log(
    `${lang}: clips=${clips} meanWER=${results.langs[lang].meanWER} meanCER=${results.langs[lang].meanCER} medLatency=${results.langs[lang].medianLatencyMs}ms medical=${medHit}/${medTotal}`,
  );
}

if (OUT) writeFileSync(OUT, JSON.stringify(results, null, 2));

// Ceilings set from the creation run (2026-12-13); see BENCHMARKS Suite 4.
const CEILINGS = { en_us: { wer: 0.15, cer: 0.08 }, hi_in: { wer: 0.5, cer: 0.25 } };
if (RATCHET) {
  const failures = [];
  for (const [lang, ceil] of Object.entries(CEILINGS)) {
    const got = results.langs[lang];
    if (!got || got.clips !== 15)
      failures.push(lang + ": expected 15 clips, got " + (got?.clips ?? 0));
    else {
      if (got.meanWER > ceil.wer) failures.push(`${lang} WER ${got.meanWER} > ${ceil.wer}`);
      if (got.meanCER > ceil.cer) failures.push(`${lang} CER ${got.meanCER} > ${ceil.cer}`);
    }
  }
  if (failures.length) {
    console.error("VOICE WER RATCHET FAIL:\n" + failures.join("\n"));
    process.exit(1);
  }
  console.log("VOICE WER RATCHET PASS");
}
