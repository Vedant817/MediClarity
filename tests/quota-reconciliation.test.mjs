// F-SU-30 remainder — historical counter + paid-credit interruption drift.
// Pure planner tests over detectQuotaDrift/parseReconcileArgs from
// scripts/ops/reconcile-quotas.ts (the DB apply path is covered by
// tests/integration/quota-reconciliation.test.mjs).
import test from "node:test";
import assert from "node:assert/strict";
import { detectQuotaDrift, parseReconcileArgs } from "../scripts/ops/reconcile-quotas.ts";

const NOW = Date.parse("2026-12-26T12:00:00Z");
const CAP = "report over the monthly cap";

const report = (_id, userId, createdAt) => ({ _id, userId, createdAt });
const entry = (amount, kind, idempotencyKey, at, reason) => ({
  amount,
  kind,
  idempotencyKey,
  at,
  ...(reason ? { reason } : {}),
});
const itemsFor = (perUser, userId) => perUser.find((u) => u.userId === userId)?.items ?? [];
const kindsFor = (perUser, userId) => itemsFor(perUser, userId).map((i) => i.kind);

test("reconcile-quotas flags: dry-run by default, --apply opt-in, window validated", () => {
  assert.deepEqual(parseReconcileArgs([]), {
    apply: false,
    allowNonLocal: false,
    matchWindowHours: 24,
  });
  assert.deepEqual(
    parseReconcileArgs(["--apply", "--allow-non-local", "--match-window-hours", "48"]),
    {
      apply: true,
      allowNonLocal: true,
      matchWindowHours: 48,
    },
  );
  assert.throws(() => parseReconcileArgs(["--bogus"]), /Unknown flag/);
  assert.throws(() => parseReconcileArgs(["--match-window-hours"]), /integer between 1 and 720/);
  assert.throws(
    () => parseReconcileArgs(["--match-window-hours", "0"]),
    /integer between 1 and 720/,
  );
  assert.throws(
    () => parseReconcileArgs(["--match-window-hours", "721"]),
    /integer between 1 and 720/,
  );
  assert.throws(
    () => parseReconcileArgs(["--match-window-hours", "1.5"]),
    /integer between 1 and 720/,
  );
});

test("historical counter overcount: used above reports + live reservations", () => {
  const perUser = detectQuotaDrift(
    {
      quotaRows: [{ _id: "q-over", userId: "u_over", month: "2026-12", used: 5, pending: [] }],
      reports: [
        report("r1", "u_over", "2026-12-10T10:00:00Z"),
        report("r2", "u_over", "2026-12-11T10:00:00Z"),
      ],
      creditLedgers: [],
    },
    { nowMs: NOW },
  );
  const items = itemsFor(perUser, "u_over");
  assert.equal(items.length, 1);
  assert.equal(items[0].kind, "counter_overcount");
  assert.equal(items[0].correctable, true);
  assert.equal(items[0].observedUsed, 5);
  assert.equal(items[0].afterStaleUsed, 5);
  assert.equal(items[0].expectedUsed, 2);
  assert.equal(items[0].correction, -3);
});

test("counter undercount is bounded by unrefunded spends; in-range counters are clean", () => {
  // 3 saved reports, 1 recent unrefunded cap-spend (may have funded one):
  // plausible used is [2, 3]. used=0 undercounts by 2; used=2 is clean.
  const perUser = detectQuotaDrift(
    {
      quotaRows: [
        { _id: "q-under", userId: "u_under", month: "2026-12", used: 0, pending: [] },
        { _id: "q-ok", userId: "u_ok", month: "2026-12", used: 2, pending: [] },
      ],
      reports: [
        report("r1", "u_under", "2026-12-10T10:00:00Z"),
        report("r2", "u_under", "2026-12-11T10:00:00Z"),
        report("r3", "u_under", "2026-12-12T10:00:00Z"),
        report("r4", "u_ok", "2026-12-10T10:00:00Z"),
        report("r5", "u_ok", "2026-12-11T10:00:00Z"),
        report("r6", "u_ok", "2026-12-12T10:00:00Z"),
      ],
      creditLedgers: [
        {
          _id: "l-under",
          userId: "u_under",
          balance: 0,
          entries: [
            entry(1, "grant", "grant:u", "2026-12-01T10:00:00Z"),
            entry(-1, "consume", "consume:recent-u", "2026-12-26T11:00:00Z", CAP),
          ],
        },
        {
          _id: "l-ok",
          userId: "u_ok",
          balance: 0,
          entries: [
            entry(1, "grant", "grant:v", "2026-12-01T10:00:00Z"),
            entry(-1, "consume", "consume:recent-v", "2026-12-26T11:00:00Z", CAP),
          ],
        },
      ],
    },
    { nowMs: NOW },
  );
  const under = itemsFor(perUser, "u_under");
  assert.deepEqual(
    under.map((i) => i.kind),
    ["counter_undercount"],
  );
  assert.equal(under[0].expectedUsed, 2);
  assert.equal(under[0].correction, 2);
  assert.deepEqual(itemsFor(perUser, "u_ok"), []);
});

test("stale pending stays per-entry and saved/active reservations cause no counter drift", () => {
  const perUser = detectQuotaDrift(
    {
      quotaRows: [
        {
          _id: "q1",
          userId: "u1",
          month: "2026-12",
          used: 3,
          pending: [
            { reportId: "stale_1", expiresAt: "2026-12-26T10:00:00Z" },
            { reportId: "saved_1", expiresAt: "2026-12-26T10:00:00Z" },
            { reportId: "live_1", expiresAt: "2026-12-26T13:00:00Z" },
          ],
        },
      ],
      reports: [report("saved_1", "u1", "2026-12-26T11:00:00Z")],
      creditLedgers: [],
    },
    { nowMs: NOW },
  );
  const items = itemsFor(perUser, "u1");
  assert.deepEqual(
    items.map((i) => i.kind),
    ["stale_pending"],
  );
  assert.equal(String(items[0].reportId), "stale_1");
  assert.equal(items[0].correctable, true);
});

test("a spend matched to a later saved report is not an interruption (credit-funded range)", () => {
  const perUser = detectQuotaDrift(
    {
      quotaRows: [{ _id: "q-cap", userId: "u_cap", month: "2026-12", used: 3, pending: [] }],
      reports: [
        report("r1", "u_cap", "2026-12-18T10:00:00Z"),
        report("r2", "u_cap", "2026-12-19T10:00:00Z"),
        report("r3", "u_cap", "2026-12-20T10:10:00Z"),
        report("r4", "u_cap", "2026-12-21T10:00:00Z"),
      ],
      creditLedgers: [
        {
          _id: "l-cap",
          userId: "u_cap",
          balance: 4,
          entries: [
            entry(5, "grant", "grant:cap", "2026-12-15T10:00:00Z"),
            entry(-1, "consume", "consume:cap-1", "2026-12-20T10:00:00Z", CAP),
          ],
        },
      ],
    },
    { nowMs: NOW },
  );
  assert.deepEqual(itemsFor(perUser, "u_cap"), []);
});

test("orphaned paid credit: old unmatched spend flagged, young spend left alone", () => {
  const perUser = detectQuotaDrift(
    {
      quotaRows: [],
      reports: [],
      creditLedgers: [
        {
          _id: "l-orphan",
          userId: "u_orphan",
          balance: 3,
          entries: [
            entry(5, "grant", "grant:o", "2026-12-15T10:00:00Z"),
            entry(-1, "consume", "consume:interrupted", "2026-12-22T10:00:00Z", CAP),
            entry(-1, "consume", "consume:young", "2026-12-26T11:00:00Z", CAP),
          ],
        },
      ],
    },
    { nowMs: NOW },
  );
  const items = itemsFor(perUser, "u_orphan");
  assert.deepEqual(
    items.map((i) => i.kind),
    ["orphaned_paid_credit"],
  );
  assert.equal(items[0].consumeKey, "consume:interrupted");
  assert.equal(items[0].correctable, true);
  assert.equal(String(items[0].ledgerId), "l-orphan");
});

test("greedy matching: one saved report explains only the earliest unmatched spend", () => {
  const perUser = detectQuotaDrift(
    {
      quotaRows: [],
      reports: [report("r1", "u_greedy", "2026-12-20T10:30:00Z")],
      creditLedgers: [
        {
          _id: "l-greedy",
          userId: "u_greedy",
          balance: 3,
          entries: [
            entry(5, "grant", "grant:g", "2026-12-15T10:00:00Z"),
            entry(-1, "consume", "consume:first", "2026-12-20T10:00:00Z", CAP),
            entry(-1, "consume", "consume:second", "2026-12-20T11:00:00Z", CAP),
          ],
        },
      ],
    },
    { nowMs: NOW },
  );
  const orphans = itemsFor(perUser, "u_greedy").filter((i) => i.kind === "orphaned_paid_credit");
  assert.deepEqual(
    orphans.map((i) => i.consumeKey),
    ["consume:second"],
  );
});

test("ledger balance mismatch corrects to the entry sum; a negative sum is manual-only", () => {
  const perUser = detectQuotaDrift(
    {
      quotaRows: [],
      reports: [],
      creditLedgers: [
        {
          _id: "l-bal",
          userId: "u_bal",
          balance: 99,
          entries: [
            entry(5, "grant", "grant:b", "2026-12-15T10:00:00Z"),
            entry(-1, "consume", "consume:b-recent", "2026-12-26T11:00:00Z", CAP),
          ],
        },
        {
          _id: "l-neg",
          userId: "u_neg",
          balance: 0,
          entries: [entry(-1, "consume", "consume:neg-recent", "2026-12-26T11:00:00Z", CAP)],
        },
      ],
    },
    { nowMs: NOW },
  );
  const bal = itemsFor(perUser, "u_bal").find((i) => i.kind === "ledger_balance_mismatch");
  assert.equal(bal.correctable, true);
  assert.equal(bal.observedBalance, 99);
  assert.equal(bal.expectedBalance, 4);
  const neg = itemsFor(perUser, "u_neg").find((i) => i.kind === "ledger_balance_mismatch");
  assert.equal(neg.correctable, false);
  assert.equal(neg.expectedBalance, -1);
});

test("duplicate keys, orphan refunds and unexpected amounts are manual-review only", () => {
  const perUser = detectQuotaDrift(
    {
      quotaRows: [],
      reports: [],
      creditLedgers: [
        {
          _id: "l-weird",
          userId: "u_weird",
          balance: 1,
          entries: [
            entry(1, "grant", "grant:dup", "2026-12-15T10:00:00Z"),
            entry(1, "grant", "grant:dup", "2026-12-15T10:05:00Z"),
            entry(1, "refund", "refund:ghost", "2026-12-16T10:00:00Z", "released reservation"),
            entry(-2, "consume", "consume:weird", "2026-12-17T10:00:00Z", CAP),
          ],
        },
      ],
    },
    { nowMs: NOW },
  );
  const items = itemsFor(perUser, "u_weird");
  const kinds = new Set(items.map((i) => i.kind));
  assert.ok(kinds.has("duplicate_credit_key"));
  assert.ok(kinds.has("orphan_refund"));
  assert.ok(kinds.has("unexpected_credit_amount"));
  assert.ok(!kinds.has("orphaned_paid_credit"));
  assert.ok(!kinds.has("ledger_balance_mismatch"));
  assert.ok(items.every((i) => i.correctable === false));
});

test("invalid counters and duplicate pending entries are manual-review; users are grouped", () => {
  const perUser = detectQuotaDrift(
    {
      quotaRows: [
        { _id: "q-neg", userId: "u_neg2", month: "2026-12", used: -1, pending: [] },
        { _id: "q-frac", userId: "u_frac", month: "2026-12", used: 1.5, pending: [] },
        {
          _id: "q-dup",
          userId: "u_dup",
          month: "2026-12",
          used: 2,
          pending: [
            { reportId: "live_dup", expiresAt: "2026-12-26T13:00:00Z" },
            { reportId: "live_dup", expiresAt: "2026-12-26T13:00:00Z" },
          ],
        },
        { _id: "q-clean", userId: "u_clean", month: "2026-12", used: 1, pending: [] },
      ],
      reports: [report("r-clean", "u_clean", "2026-12-10T10:00:00Z")],
      creditLedgers: [],
    },
    { nowMs: NOW },
  );
  assert.deepEqual(kindsFor(perUser, "u_neg2"), ["invalid_counter"]);
  assert.deepEqual(kindsFor(perUser, "u_frac"), ["invalid_counter"]);
  // Distinct live reservations = 1, so used=2 overcounts by 1 on top of the
  // manual duplicate-pending flag.
  assert.deepEqual(kindsFor(perUser, "u_dup").sort(), ["counter_overcount", "duplicate_pending"]);
  assert.deepEqual(itemsFor(perUser, "u_clean"), []);
  assert.equal(
    perUser.some((u) => u.userId === "u_clean"),
    false,
  );
});
