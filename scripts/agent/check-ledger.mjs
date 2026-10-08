// Ledger consistency check (T0.1 acceptance).
//
// Extracts every task ID from the playbook's task headings (`**T0.1 Title**`
// or `**T13.1** text`) and from the PROGRESS.md Tasks table rows
// (`| T0.1 | ... |`), then diffs the two sets:
//   - every playbook task must appear in the ledger exactly once
//   - every ledger row must correspond to a playbook task (no extras)
// Exits non-zero with a report when the ledger is inconsistent.
//
// Optional args (used by tests): --playbook <path> --progress <path>
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const defaultRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

function argValue(name) {
  const argv = process.argv.slice(2);
  const index = argv.indexOf(`--${name}`);
  return index !== -1 && argv[index + 1] ? argv[index + 1] : undefined;
}

const playbookPath = argValue("playbook") ?? join(defaultRoot, "MEDICLARITY_BUILD_PLAYBOOK.md");
const progressPath = argValue("progress") ?? join(defaultRoot, "docs", "agent", "PROGRESS.md");

const headingRe = /\*\*T(\d+\.\d+[a-z]?)(?:\s+[^*\n]+?)?\*\*/g;
const rowRe = /^\|\s*(T\d+\.\d+)\s*\|/gm;

function extractIds(text, regex, groupIsId) {
  const ids = [];
  for (const match of text.matchAll(regex)) {
    ids.push(groupIsId ? match[1] : `T${match[1]}`);
  }
  return ids;
}

const playbookIds = extractIds(readFileSync(playbookPath, "utf8"), headingRe, false);
const progressText = readFileSync(progressPath, "utf8");
const ledgerIds = extractIds(progressText, rowRe, true);

const playbookSet = new Set(playbookIds);
const ledgerCount = new Map();
for (const id of ledgerIds) ledgerCount.set(id, (ledgerCount.get(id) ?? 0) + 1);

const missing = [...playbookSet].filter((id) => !ledgerCount.has(id));
const duplicated = [...ledgerCount.entries()].filter(([, n]) => n > 1).map(([id]) => id);
const extra = [...ledgerCount.keys()].filter((id) => !playbookSet.has(id));

let failed = false;
if (missing.length > 0) {
  failed = true;
  console.error(`FAIL: playbook tasks missing from PROGRESS.md: ${missing.join(", ")}`);
}
if (duplicated.length > 0) {
  failed = true;
  console.error(`FAIL: tasks listed more than once in PROGRESS.md: ${duplicated.join(", ")}`);
}
if (extra.length > 0) {
  failed = true;
  console.error(`FAIL: ledger rows with no playbook task: ${extra.join(", ")}`);
}

const expected = playbookIds.length;
const uniquePlaybook = playbookSet.size;
if (expected !== uniquePlaybook) {
  failed = true;
  console.error(`FAIL: playbook contains duplicate task headings (${expected} headings, ${uniquePlaybook} unique IDs)`);
}

if (failed) process.exit(1);
console.log(`OK: ledger matches the playbook — ${uniquePlaybook} tasks, each listed exactly once.`);
