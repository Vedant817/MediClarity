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
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const defaultRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

// Task IDs are only meaningful in the playbook's phase section.
const PHASE_SECTION_HEADING = "## 8. Phases";

function argValue(name) {
  const argv = process.argv.slice(2);
  const index = argv.indexOf(`--${name}`);
  return index !== -1 && argv[index + 1] ? argv[index + 1] : undefined;
}

const playbookPath = argValue("playbook") ?? join(defaultRoot, "MEDICLARITY_BUILD_PLAYBOOK.md");
const progressPath = argValue("progress") ?? join(defaultRoot, "docs", "agent", "PROGRESS.md");

const headingRe = /\*\*T(\d+\.\d+[a-z]?)(?:\s+[^*\n]+?)?\*\*/g;
const rowRe = /^\|/;

function extractIds(text, regex, groupIsId) {
  const ids = [];
  for (const match of text.matchAll(regex)) {
    ids.push(groupIsId ? match[1] : `T${match[1]}`);
  }
  return ids;
}

// Ledger rows may be written with leading empty cells; the row ID is the first
// non-empty cell that is exactly a task ID (dependencies in later cells do not
// count as rows).
function ledgerRowIds(progressText) {
  const ids = [];
  for (const line of progressText.split(/\r?\n/)) {
    if (!rowRe.test(line)) continue;
    for (const cell of line.split("|").map((c) => c.trim())) {
      if (cell === "") continue;
      if (/^T\d+\.\d+$/.test(cell)) ids.push(cell);
      break; // only the first non-empty cell can be the row ID
    }
  }
  return ids;
}

const playbookText = readFileSync(playbookPath, "utf8");
const sectionStart = playbookText.indexOf(PHASE_SECTION_HEADING);
if (sectionStart === -1) {
  console.error(`FAIL: playbook section "${PHASE_SECTION_HEADING}" not found`);
  process.exit(1);
}
const playbookIds = extractIds(playbookText.slice(sectionStart), headingRe, false);
const progressText = readFileSync(progressPath, "utf8");
const ledgerIds = ledgerRowIds(progressText);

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
  console.error(
    `FAIL: playbook contains duplicate task headings (${expected} headings, ${uniquePlaybook} unique IDs)`,
  );
}

// Hardening (gauntlet F-SU-10, 2026-12-11): the ID-diff above cannot see a
// ledger whose status cells lie. Two more invariants on the real ledger:
//   A) a DONE row must carry a non-empty Verifiers cell (evidence debt must
//      be visible, not blank);
//   B) the "Last updated ... @ <sha>" header must name a commit that is an
//      ancestor of HEAD (no invented or unreachable sync points).
// Rule B runs only on the real files (skipped for --playbook/--progress
// fixtures, which have no git history).
function ledgerStatusRows(text) {
  const rows = [];
  for (const line of text.split(/\r?\n/)) {
    if (!rowRe.test(line)) continue;
    const cells = line.split("|").map((c) => c.trim());
    const firstIdx = cells.findIndex((c) => c !== "");
    if (firstIdx === -1 || !/^T\d+\.\d+$/.test(cells[firstIdx])) continue;
    rows.push({
      id: cells[firstIdx],
      status: cells[firstIdx + 2] ?? "",
      verifiers: cells[firstIdx + 7] ?? "",
    });
  }
  return rows;
}

const doneWithoutVerifiers = ledgerStatusRows(progressText)
  .filter((r) => r.status.startsWith("DONE"))
  .filter((r) => !r.verifiers || r.verifiers === "–" || r.verifiers === "-")
  .map((r) => r.id);
if (doneWithoutVerifiers.length > 0) {
  failed = true;
  console.error(`FAIL: DONE rows with an empty Verifiers cell: ${doneWithoutVerifiers.join(", ")}`);
}

if (!argValue("playbook") && !argValue("progress")) {
  const header = progressText.split(/\r?\n/).find((l) => l.includes("Last updated:")) ?? "";
  const sha = /@\s*`?([0-9a-f]{7,40})(?![0-9a-f])/.exec(header)?.[1];
  if (!sha) {
    failed = true;
    console.error("FAIL: PROGRESS.md header must name the synced commit as `@ <sha>`");
  } else {
    try {
      execFileSync("git", ["merge-base", "--is-ancestor", sha, "HEAD"], {
        cwd: defaultRoot,
        stdio: "ignore",
      });
    } catch {
      failed = true;
      console.error(
        `FAIL: PROGRESS.md header commit ${sha} is not an ancestor of HEAD (stale or unreachable sync point)`,
      );
    }
  }
}

if (failed) process.exit(1);
console.log(`OK: ledger matches the playbook — ${uniquePlaybook} tasks, each listed exactly once.`);
