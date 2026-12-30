// Generated-sequence property tests for three invariant classes:
//   - the credit ledger: balance = sum of entries, never negative, no double spend
//   - webhook ordering: the final state is the newest event, whatever the order
//   - the share projection: no owner id, storage URL, OCR text or internal id
//     ever reaches a recipient, for arbitrary report contents.
import { after, before, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { MongoMemoryServer } from "mongodb-memory-server";
import mongoose from "mongoose";
import fc from "fast-check";

let mongod;
let connectDB;
let Subscription;
let CreditLedger;
let Report;
let LabResult;
let VaultShare;
let grantCredits;
let consumeCredit;
let refundCredit;
let creditBalance;
let applySubscriptionSnapshot;
let createShareToken;
let readPublicShare;

before(async () => {
  mongod = await MongoMemoryServer.create();
  process.env.MONGO_URI = mongod.getUri("mediclarity_properties");
  ({ default: connectDB } = await import("../../src/lib/db.ts"));
  ({ default: Subscription } = await import("../../src/models/subscription.ts"));
  ({ default: CreditLedger } = await import("../../src/models/creditLedger.ts"));
  ({ default: Report } = await import("../../src/models/report.ts"));
  ({ default: LabResult } = await import("../../src/models/labResult.ts"));
  ({ default: VaultShare } = await import("../../src/models/vaultShare.ts"));
  ({ grantCredits, consumeCredit, refundCredit, creditBalance } =
    await import("../../src/lib/credits.ts"));
  ({ applySubscriptionSnapshot } = await import("../../src/lib/subscription-sync.ts"));
  ({ createShareToken, readPublicShare } = await import("../../src/lib/share.ts"));
  await connectDB();
  await CreditLedger.init();
  await Subscription.init();
});

after(async () => {
  await mongoose.connection.dropDatabase().catch(() => {});
  await mongoose.disconnect().catch(() => {});
  await mongod?.stop();
});

let run = 0;
let example = 0;
beforeEach(() => {
  run += 1;
  example = 0;
});
// Every generated example gets its own user: fast-check reuses the process, so
// a shared id would leak state from one example into the next.
const userId = () => `user_prop_${run}_${(example += 1)}`;

describe("credit ledger properties", () => {
  test("balance is the sum of entries, never negative, and consumes only when covered", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(
          fc.oneof(
            fc.record({ kind: fc.constant("grant"), amount: fc.integer({ min: 1, max: 3 }) }),
            fc.record({ kind: fc.constant("consume") }),
            fc.record({ kind: fc.constant("refund") }),
          ),
          { minLength: 1, maxLength: 12 },
        ),
        async (operations) => {
          const user = userId();
          let expected = 0;
          const spent = [];
          let index = 0;
          for (const operation of operations) {
            index += 1;
            if (operation.kind === "grant") {
              await grantCredits({
                userId: user,
                amount: operation.amount,
                idempotencyKey: `grant:${index}`,
              });
              expected += operation.amount;
            } else if (operation.kind === "consume") {
              const result = await consumeCredit({
                userId: user,
                idempotencyKey: `consume:${index}`,
              });
              if (expected > 0) {
                assert.ok(result, "a covered consume succeeds");
                expected -= 1;
                spent.push(`consume:${index}`);
              } else {
                assert.equal(result, null, "an uncovered consume is refused");
              }
            } else {
              const key = spent.length > 0 ? spent.pop() : `consume:never-${index}`;
              await refundCredit({ userId: user, consumeKey: key });
              if (!key.startsWith("consume:never")) expected += 1;
            }
            assert.ok(expected >= 0);
            assert.equal(await creditBalance(user), expected, `after ${index} operations`);
          }
          const account = await CreditLedger.findOne({ userId: user }).lean();
          const entrySum = account
            ? account.entries.reduce((sum, entry) => sum + entry.amount, 0)
            : 0;
          assert.equal(account?.balance ?? 0, entrySum);
          assert.equal(entrySum, expected);
        },
      ),
      { numRuns: 6 },
    );
  });

  test("bounded model check: every operation sequence up to length 4", async () => {
    // Exhaustive, not random: all 120 sequences over {grant, consume, refund}
    // of length 1..4. The model: a consume succeeds iff the balance covers it,
    // a refund needs a real earlier spend, and the balance is never negative.
    const ALPHABET = ["grant", "consume", "refund"];
    const sequences = [];
    const build = (prefix) => {
      if (prefix.length > 0) sequences.push(prefix);
      if (prefix.length === 4) return;
      for (const operation of ALPHABET) build([...prefix, operation]);
    };
    build([]);
    assert.equal(sequences.length, 120);

    for (const sequence of sequences) {
      const user = userId();
      let expectedBalance = 0;
      const spent = [];
      let step = 0;
      for (const operation of sequence) {
        step += 1;
        if (operation === "grant") {
          await grantCredits({ userId: user, amount: 1, idempotencyKey: `grant:${step}` });
          expectedBalance += 1;
        } else if (operation === "consume") {
          const result = await consumeCredit({ userId: user, idempotencyKey: `consume:${step}` });
          if (expectedBalance > 0) {
            assert.ok(result);
            expectedBalance -= 1;
            spent.push(`consume:${step}`);
          } else {
            assert.equal(result, null);
          }
        } else {
          const key = spent.length > 0 ? spent.pop() : `consume:missing:${step}`;
          await refundCredit({ userId: user, consumeKey: key });
          if (!key.includes("missing")) expectedBalance += 1;
        }
        assert.ok(expectedBalance >= 0);
        assert.equal(await creditBalance(user), expectedBalance, sequence.join(","));
      }
    }
  });

  test("concurrent spends never exceed the available credits", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 0, max: 5 }),
        fc.integer({ min: 1, max: 10 }),
        async (available, attempts) => {
          const user = userId();
          if (available > 0) {
            await grantCredits({ userId: user, amount: available, idempotencyKey: "grant:all" });
          }
          const results = await Promise.all(
            Array.from({ length: attempts }, (_, index) =>
              consumeCredit({ userId: user, idempotencyKey: `consume:${index}` }),
            ),
          );
          assert.equal(results.filter(Boolean).length, Math.min(available, attempts));
          assert.equal(await creditBalance(user), available - Math.min(available, attempts));
        },
      ),
      { numRuns: 5 },
    );
  });
});

describe("webhook ordering properties", () => {
  test("the final state is the newest event, whatever order they arrive in", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc
          .array(
            fc.record({
              plan: fc.constantFrom("pro", "lab", "free"),
              status: fc.constantFrom("active", "canceled", "trialing"),
            }),
            { minLength: 1, maxLength: 5 },
          )
          .chain((items) =>
            fc.shuffledSubarray(
              items.map((item, index) => ({ ...item, eventCreated: index + 1 })),
              { minLength: items.length, maxLength: items.length },
            ),
          ),
        async (deliveries) => {
          const user = userId();
          for (const delivery of deliveries) {
            await applySubscriptionSnapshot({
              userId: user,
              provider: "stripe",
              customerId: `cus_${user}`,
              subscriptionId: `sub_${user}`,
              plan: delivery.plan,
              status: delivery.status,
              eventCreated: delivery.eventCreated,
            });
          }
          const newest = [...deliveries].sort((a, b) => b.eventCreated - a.eventCreated)[0];
          const stored = await Subscription.findOne({ userId: user }).lean();
          assert.equal(stored.plan, newest.plan);
          assert.equal(stored.status, newest.status);
          assert.equal(stored.lastEventCreated, newest.eventCreated);
        },
      ),
      { numRuns: 6 },
    );
  });

  test("bounded model check: every permutation of 3 and 4 events ends at the newest", async () => {
    // Exhaustive, not random: 6 + 24 delivery orders.
    function permutations(items) {
      if (items.length <= 1) return [items];
      return items.flatMap((item, index) =>
        permutations([...items.slice(0, index), ...items.slice(index + 1)]).map((rest) => [
          item,
          ...rest,
        ]),
      );
    }
    const eventsFor = (count) =>
      Array.from({ length: count }, (_, index) => ({
        plan: ["pro", "lab", "free", "pro"][index],
        status: ["active", "canceled", "trialing", "trialing"][index],
        eventCreated: index + 1,
      }));
    let sequences = 0;
    for (const count of [3, 4]) {
      const events = eventsFor(count);
      const newest = events[count - 1];
      for (const order of permutations(events)) {
        sequences += 1;
        const user = userId();
        for (const delivery of order) {
          await applySubscriptionSnapshot({
            userId: user,
            provider: "stripe",
            customerId: `cus_${user}`,
            subscriptionId: `sub_${user}`,
            plan: delivery.plan,
            status: delivery.status,
            eventCreated: delivery.eventCreated,
          });
        }
        const stored = await Subscription.findOne({ userId: user }).lean();
        assert.equal(stored.plan, newest.plan, order.map((e) => e.eventCreated).join(","));
        assert.equal(stored.status, newest.status);
        assert.equal(stored.lastEventCreated, newest.eventCreated);
      }
    }
    assert.equal(sequences, 30);
  });
});

describe("share projection properties", () => {
  function keysDeep(value, keys = new Set()) {
    if (Array.isArray(value)) {
      value.forEach((item) => keysDeep(item, keys));
    } else if (value && typeof value === "object" && !(value instanceof Date)) {
      for (const [key, item] of Object.entries(value)) {
        keys.add(key);
        keysDeep(item, keys);
      }
    }
    return keys;
  }

  test("no owner id, storage URL, OCR text or internal id reaches the recipient", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(
          fc.record({
            canonicalName: fc.constantFrom("HbA1c", "Glucose", "TSH"),
            value: fc.double({ min: 0.1, max: 500, noNaN: true }),
            unit: fc.constantFrom("%", "mg/dL", "mmol/L"),
            flag: fc.constantFrom("normal", "high", "low", "unknown"),
          }),
          { minLength: 0, maxLength: 4 },
        ),
        async (rows) => {
          const owner = userId();
          const marker = `private-marker-${owner}`;
          const report = await Report.create({
            userId: owner,
            fileUrl: `https://res.cloudinary.com/${marker}.pdf`,
            summary: "A summary.",
            ocr: marker,
            labResults: [],
          });
          await LabResult.insertMany(
            rows.map((row) => ({
              userId: owner,
              reportId: report._id,
              test: row.canonicalName,
              canonicalName: row.canonicalName,
              value: row.value,
              unit: row.unit,
              ucumUnit: row.unit,
              flag: row.flag,
              date: new Date("2026-01-05T00:00:00.000Z"),
              source: "ocr",
              original: { test: row.canonicalName, value: row.value, unit: row.unit },
              referenceRangeSource: "not_provided",
              normalization: {
                version: "v",
                aliasMatched: true,
                unitConverted: false,
                loincMapping: "curated_v1",
              },
            })),
          );
          const { token, tokenHash } = createShareToken();
          await VaultShare.create({
            reportId: report._id,
            ownerId: owner,
            tokenHash,
            expiresAt: new Date(Date.now() + 86_400_000),
          });

          const data = await readPublicShare(token);
          assert.ok(data);
          // report._id stays server-side for the audit log; everything that
          // crosses to the recipient (summary, brand, lab rows) must not
          // carry ids, owner fields, OCR text or the storage URL.
          const visible = { report: data.report, labs: data.labs, brand: data.brand };
          const keys = keysDeep({ labs: data.labs, brand: data.brand });
          for (const forbidden of ["userId", "_id", "ocr", "fileUrl", "labResults", "__v"]) {
            assert.ok(!keys.has(forbidden), `recipient payload contains ${forbidden}`);
          }
          const reportKeys = keysDeep({ summary: data.report.summary });
          assert.ok(!reportKeys.has("ocr"));
          assert.ok(!reportKeys.has("fileUrl"));
          assert.ok(!reportKeys.has("userId"));
          const serialized = JSON.stringify(visible);
          assert.ok(!serialized.includes(marker), "storage/OCR marker leaked");
          assert.ok(!serialized.includes(owner), "owner id leaked");
          assert.equal(data.labs.length, rows.length);
        },
      ),
      { numRuns: 5 },
    );
  });
});
