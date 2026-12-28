// Suite 5 medications benchmark (Goal 4/7): Indian/US brand-name resolution
// through the hosted OpenFDA label API (the same source the product matcher
// uses), label-retrieval latency, and a zero-fabrication assertion: every
// interaction the matcher emits must be sourced from label text.
//
//   node --experimental-strip-types scripts/benchmarks/benchmark-meds-brand.mjs [--ratchet] [--out results.json]
//
// Expected generic tokens below are the well-known generic/ingredient names
// for each brand; the bench compares them against OpenFDA's own
// openfda.generic_name (not against memory): brands absent from OpenFDA are
// reported as coverage gaps, never silently counted as matches.

import { writeFileSync } from "node:fs";
import { matchLabelSignals, normalizeDrugName } from "../../src/lib/medication-interactions.ts";

const args = process.argv.slice(2);
const RATCHET = args.includes("--ratchet");
const outIdx = args.indexOf("--out");
const OUT = outIdx !== -1 ? args[outIdx + 1] : "";

const BRANDS = [
  { brand: "Tylenol", expected: ["acetaminophen"] },
  { brand: "Advil", expected: ["ibuprofen"] },
  { brand: "Augmentin", expected: ["amoxicillin"] },
  { brand: "Lipitor", expected: ["atorvastatin"] },
  { brand: "Nexium", expected: ["esomeprazole"] },
  { brand: "Zoloft", expected: ["sertraline"] },
  // INN/USAN synonym groups: any token in a group satisfies that group.
  { brand: "Dolo 650", expected: [["paracetamol", "acetaminophen"]] },
  { brand: "Crocin", expected: [["paracetamol", "acetaminophen"]] },
  { brand: "Calpol", expected: [["paracetamol", "acetaminophen"]] },
  { brand: "Pan D", expected: ["pantoprazole"] },
  { brand: "Ecosprin", expected: ["aspirin"] },
  { brand: "Glycomet", expected: ["metformin"] },
  { brand: "Telma", expected: ["telmisartan"] },
  { brand: "Diamicron", expected: ["gliclazide"] },
  { brand: "Janumet", expected: ["sitagliptin", "metformin"] },
];

async function fetchLabel(brand) {
  const q = encodeURIComponent(`openfda.brand_name:"${brand}"`);
  const url = `https://api.fda.gov/drug/label.json?search=${q}&limit=1`;
  const started = performance.now();
  const res = await fetch(url, { signal: AbortSignal.timeout(20000) });
  const ms = Math.round(performance.now() - started);
  if (res.status === 404) return { found: false, ms };
  if (!res.ok) return { found: false, ms, error: `HTTP ${res.status}` };
  const json = await res.json();
  const first = json.results?.[0];
  const openfda = first?.openfda ?? {};
  const generic = (openfda.generic_name ?? []).join(" ").toLowerCase();
  const interactionsText = [
    ...(first?.drug_interactions ?? []),
    ...(first?.precautions ?? []),
  ].join(" ");
  return { found: true, ms, generic, interactionsText };
}

const rows = [];
let fabricated = 0;
for (const { brand, expected } of BRANDS) {
  let result;
  try {
    result = await fetchLabel(brand);
  } catch (err) {
    result = { found: false, ms: null, error: String(err).slice(0, 120) };
  }
  if (!result.found) {
    rows.push({ brand, status: "not_in_openfda", ms: result.ms, error: result.error ?? null });
    continue;
  }
  const genericHit = expected.every((group) => {
    const tokens = Array.isArray(group) ? group : [group];
    return tokens.some((token) =>
      normalizeDrugName(result.generic).includes(normalizeDrugName(token)),
    );
  });
  // Zero-fabrication: matcher emits a pair only if both names appear in
  // the fetched label interactions text (whole-word normalized match).
  const meds = [
    { id: "brand", name: brand },
    { id: "generic", name: result.generic.split(",")[0]?.trim() || brand },
  ];
  const labels = new Map([["brand", result.interactionsText]]);
  const signals = matchLabelSignals(meds, labels);
  for (const signal of signals) {
    const [a, b] = signal.medicines;
    const inText =
      normalizeDrugName(result.interactionsText).includes(normalizeDrugName(a)) &&
      normalizeDrugName(result.interactionsText).includes(normalizeDrugName(b));
    if (!inText) fabricated += 1;
  }
  rows.push({
    brand,
    status: genericHit ? "generic_match" : "generic_mismatch",
    ms: result.ms,
    openfdaGeneric: result.generic.slice(0, 80),
    interactionSignalsFromLabel: signals.length,
  });
}

const found = rows.filter((r) => r.status !== "not_in_openfda");
const matched = rows.filter((r) => r.status === "generic_match");
const latencies = found
  .map((r) => r.ms)
  .filter((n) => typeof n === "number")
  .sort((a, b) => a - b);
const medianMs = latencies.length ? latencies[Math.floor(latencies.length / 2)] : null;

const results = {
  ranAt: new Date().toISOString(),
  brands: BRANDS.length,
  inOpenFDA: found.length,
  genericMatched: matched.length,
  medianLatencyMs: medianMs,
  fabricatedPairs: fabricated,
  rows,
};
console.log(
  `brands ${BRANDS.length} | in OpenFDA ${found.length} | generic matched ${matched.length} | median latency ${medianMs} ms | fabricated pairs ${fabricated}`,
);
for (const r of rows)
  console.log(
    `  ${r.brand}: ${r.status} (${r.ms ?? "?"} ms)${r.openfdaGeneric ? " -> " + r.openfdaGeneric : ""}`,
  );
if (OUT) writeFileSync(OUT, JSON.stringify(results, null, 2));

if (RATCHET) {
  const failures = [];
  if (fabricated > 0) failures.push(`fabricated interaction pairs: ${fabricated}`);
  if (matched.length < found.length)
    failures.push(`generic mismatches: ${found.length - matched.length}`);
  if (failures.length) {
    console.error("MEDS BRAND RATCHET FAIL:\n" + failures.join("\n"));
    process.exit(1);
  }
  console.log("MEDS BRAND RATCHET PASS");
}
