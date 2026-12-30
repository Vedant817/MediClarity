// Goal 6/7 payments hardening: past_due grace within the paid period,
// idempotent invoice capture, and the invoice list endpoint.
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { MongoMemoryServer } from "mongodb-memory-server";
import mongoose from "mongoose";
import { setSession } from "./stubs/clerk-auth.mjs";

const ALICE = "user_bill_alice";

let mongod;
let connectDB;
let Subscription, Invoice, BillingProfile;
let getEntitlements, recordInvoice;

before(async () => {
  mongod = await MongoMemoryServer.create();
  process.env.MONGO_URI = mongod.getUri("mediclarity_billing");
  ({ default: connectDB } = await import("../../src/lib/db.ts"));
  ({ default: Subscription } = await import("../../src/models/subscription.ts"));
  ({ default: Invoice } = await import("../../src/models/invoice.ts"));
  ({ default: BillingProfile } = await import("../../src/models/billingProfile.ts"));
  ({ getEntitlements } = await import("../../src/lib/entitlements.ts"));
  ({ recordInvoice } = await import("../../src/lib/invoices.ts"));
  await connectDB();
});

after(async () => {
  await mongoose.connection.dropDatabase().catch(() => {});
  await mongoose.disconnect().catch(() => {});
  await mongod?.stop();
});

describe("dunning grace", () => {
  test("past_due inside the paid period keeps entitlements; after period end it downgrades", async () => {
    await Subscription.create({
      userId: ALICE,
      plan: "pro",
      status: "past_due",
      provider: "razorpay",
      currentPeriodEnd: new Date(Date.now() + 86400000),
    });
    const grace = await getEntitlements(ALICE);
    assert.equal(grace.plan, "pro");
    assert.equal(grace.trends, true);

    await Subscription.updateOne(
      { userId: ALICE },
      { $set: { currentPeriodEnd: new Date(Date.now() - 86400000) } },
    );
    // Direct DB writes bypass webhook invalidation; mimic sync's hook.
    const { invalidateEntitlements } = await import("../../src/lib/entitlements.ts");
    invalidateEntitlements(ALICE);
    const downgraded = await getEntitlements(ALICE);
    assert.equal(downgraded.plan, "free");
    assert.equal(downgraded.trends, false);
  });
});

describe("downgrade read-only meds", () => {
  test("free user can still GET their own existing medication record", async () => {
    const { default: Medication } = await import("../../src/models/medication.ts");
    await Medication.create({
      userId: ALICE,
      name: "Metformin",
      dose: "500mg",
      frequency: "twice daily",
      status: "active",
      source: "manual",
    });
    setSession(ALICE);
    const { GET } = await import("../../src/app/api/meds/route.ts");
    const res = await GET(new Request("http://localhost/api/meds"));
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.medications.length, 1);
    assert.equal(body.medications[0].name, "Metformin");
  });
});

describe("invoice capture", () => {
  test("redelivery upserts one row; list endpoint joins GSTIN from profile", async () => {
    const base = {
      userId: ALICE,
      provider: "razorpay",
      providerInvoiceId: "inv_1",
      number: "INV-1",
      status: "issued",
      amountMinor: 149900,
      currency: "INR",
    };
    await recordInvoice(base);
    await recordInvoice({ ...base, status: "paid" });
    assert.equal(await Invoice.countDocuments({ providerInvoiceId: "inv_1" }), 1);
    assert.equal((await Invoice.findOne({ providerInvoiceId: "inv_1" }).lean()).status, "paid");

    await BillingProfile.create({
      userId: ALICE,
      legalName: "Alice Traders",
      gstin: "29ABCDE1234F1Z5",
    });
    setSession(ALICE);
    const { GET } = await import("../../src/app/api/billing/invoices/route.ts");
    const res = await GET(new Request("http://localhost/api/billing/invoices"));
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.gstin, "29ABCDE1234F1Z5");
    assert.equal(body.legalName, "Alice Traders");
    assert.equal(body.invoices.length, 1);
    assert.equal(body.invoices[0].status, "paid");

    setSession(null);
    const unauth = await GET(new Request("http://localhost/api/billing/invoices"));
    assert.equal(unauth.status, 401);
  });
});
