// Suite 10 funnel instrumentation audit (Goal 4/7): deterministic static
// checks that the product funnel is instrumented end-to-end with
// allowlisted, PHI-free events. Live funnel *rates* (conversion %)
// require production traffic + a configured PostHog transport and are
// reported as gaps, not fabricated from synthetic runs.
//
//   node --experimental-strip-types tests/benchmarks/benchmark-funnel.mjs [--ratchet] [--out results.json]

import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { EVENT_SPECS } from "../../src/lib/analytics.ts";

const args = process.argv.slice(2);
const RATCHET = args.includes("--ratchet");
const outIdx = args.indexOf("--out");
const OUT = outIdx !== -1 ? args[outIdx + 1] : "";

const FUNNEL_REQUIRED = [
  "signup_completed",
  "report_upload_started",
  "report_processed",
  "report_failed",
  "results_viewed",
  "paywall_shown",
  "checkout_started",
  "subscription_started",
];

const PHI_KEY_PATTERN =
  /(summary|ocr|reportText|patientName|labValue|testName|diagnosis|condition|medicationName|doseMg|transcript|email)/i;

/** Extract balanced-paren call segments, string-aware (parens inside
 * quotes/templates don't count). Cap 6000 chars per segment. */
function trackCallSegments(text) {
  const segments = [];
  let idx = 0;
  while (true) {
    const start = text.indexOf("track(", idx);
    if (start === -1) break;
    let depth = 0;
    let end = start;
    let quote = null;
    for (; end < Math.min(text.length, start + 6000); end += 1) {
      const ch = text[end];
      if (quote) {
        if (ch === "\\") end += 1;
        else if (ch === quote) quote = null;
        continue;
      }
      if (ch === '"' || ch === "'" || ch === "`") quote = ch;
      else if (ch === "(") depth += 1;
      else if (ch === ")") {
        depth -= 1;
        if (depth === 0) {
          end += 1;
          break;
        }
      }
    }
    segments.push(text.slice(start, end));
    idx = end;
  }
  return segments;
}

function walk(dir) {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(full));
    else if (/\.(ts|tsx)$/.test(entry.name)) out.push(full);
  }
  return out;
}

const failures = [];
const present = FUNNEL_REQUIRED.filter((e) => e in EVENT_SPECS);
for (const e of FUNNEL_REQUIRED) {
  if (!(e in EVENT_SPECS)) failures.push(`funnel event missing from allowlist: ${e}`);
}

// Every literal track("...") call site must use an allowlisted event,
// and no call site may pass PHI-shaped property keys.
const callSites = [];
for (const file of walk("src")) {
  const text = readFileSync(file, "utf8");
  for (const m of text.matchAll(/track\(\s*["']([a-z_]+)["']/g)) {
    callSites.push({ event: m[1], file });
    if (!(m[1] in EVENT_SPECS)) failures.push(`non-allowlisted event ${m[1]} at ${file}`);
  }
  for (const segment of trackCallSegments(text)) {
    if (PHI_KEY_PATTERN.test(segment))
      failures.push(`PHI-shaped property in track call at ${file}: ${segment.slice(0, 120)}`);
  }
}

// report_processed spec itself must carry no clinical properties.
const processedProps = Object.keys(EVENT_SPECS.report_processed ?? {});
for (const key of processedProps) {
  if (PHI_KEY_PATTERN.test(key)) failures.push(`report_processed allows PHI property: ${key}`);
}

const gaps = [];
const emitted = [...new Set(callSites.map((c) => c.event))];
for (const e of FUNNEL_REQUIRED) {
  if (!emitted.includes(e)) {
    gaps.push(
      `event ${e} is allowlisted but has no emission call site in src (allowlisted != emitted)`,
    );
  }
}
if (!("lab_corrected" in EVENT_SPECS) && !("result_corrected" in EVENT_SPECS)) {
  gaps.push("user-correction event absent from EVENT_SPECS (correction rate not instrumented)");
}
gaps.push(
  "time-to-first-value rate requires live transport timestamps (synthetic timing deferred to signed-in upload e2e)",
);

const results = {
  ranAt: new Date().toISOString(),
  funnelEventsAllowlisted: present,
  funnelEventsEmitted: [...new Set(callSites.map((c) => c.event))],
  funnelEventsRequired: FUNNEL_REQUIRED,
  literalCallSites: callSites.length,
  failures,
  gaps,
};
console.log(`funnel events present: ${present.length}/${FUNNEL_REQUIRED.length}`);
console.log(`literal track() call sites: ${callSites.length}`);
for (const g of gaps) console.log(`GAP: ${g}`);
if (OUT) writeFileSync(OUT, JSON.stringify(results, null, 2));

if (RATCHET && failures.length) {
  console.error("FUNNEL RATCHET FAIL:\n" + failures.join("\n"));
  process.exit(1);
}
console.log(
  failures.length ? `FUNNEL FAIL (${failures.length})` : "FUNNEL PASS (instrumentation audit)",
);
