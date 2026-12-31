// M01–M03 (reliability plan §5.4): extracted mentions stay pending
// until confirmed (excluded from counts/interactions), confirmation
// decides current/previous/incorrect with provenance, duplicate
// manual entries ask first, and interaction coverage states are
// honest (checked / unsupported / unavailable per medicine).
import { after, before, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { MongoMemoryServer } from "mongodb-memory-server";
import mongoose from "mongoose";
import { setSession } from "./stubs/clerk-auth.mjs";

const USER = "user_meds_confirm";

let mongod;
let connectDB;
let Medication;
let Subscription;
let realFetch;

before(async () => {
  mongod = await MongoMemoryServer.create();
  process.env.MONGO_URI = mongod.getUri("mediclarity_meds_confirm");
  ({ default: connectDB } = await import("../../src/lib/db.ts"));
  ({ default: Medication } = await import("../../src/models/medication.ts"));
  ({ default: Subscription } = await import("../../src/models/subscription.ts"));
  await connectDB();
  setSession(USER);
  await Subscription.create({
    userId: USER,
    plan: "pro",
    status: "active",
    currentPeriodEnd: new Date(Date.now() + 86_400_000),
  });
  realFetch = globalThis.fetch;
});

after(async () => {
  globalThis.fetch = realFetch;
  await mongoose.connection.dropDatabase().catch(() => {});
  await mongoose.disconnect().catch(() => {});
  await mongod?.stop();
});

beforeEach(async () => {
  await Medication.deleteMany({});
  globalThis.fetch = async (url) => {
    const text = String(url);
    if (text.includes("Metformin")) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          results: [
            {
              drug_interactions: ["Metformin may increase the effect of lisinopril."],
              effective_time: "20240115",
            },
          ],
        }),
      };
    }
    if (text.includes("Lisinopril")) {
      return {
        ok: true,
        status: 200,
        json: async () => ({ results: [{ warnings: ["Monitor potassium."] }] }),
      };
    }
    if (text.includes("Zzunknownine")) {
      return { ok: false, status: 404, json: async () => ({}) };
    }
    throw new Error("network down"); // Flakyzine and anything else
  };
});

async function createMed(overrides = {}) {
  return Medication.create({
    userId: USER,
    name: "Metformin",
    dose: "500 mg",
    frequency: "twice daily",
    status: "active",
    source: "manual",
    ...overrides,
  });
}

describe("medication confirmation (M01)", () => {
  test("pending mentions stay out of interactions until confirmed current", async () => {
    await createMed({ name: "Metformin" });
    await createMed({ name: "Lisinopril" });
    const pending = await createMed({
      name: "Pendingmed",
      status: "pending",
      source: "ocr",
      printedText: "Pendingmed 10mg",
    });
    const { GET } = await import("../../src/app/api/meds/interactions/route.ts");
    const before1 = await (await GET()).json();
    assert.equal(before1.pendingCount, 1);
    assert.equal(
      before1.coverage.some((c) => c.name === "Pendingmed"),
      false,
    );
    assert.equal(before1.checkedCount, 2);
    assert.equal(before1.signals.length, 1);

    const { POST } = await import("../../src/app/api/meds/confirm/route.ts");
    const confirmed = await POST(
      new Request("http://localhost/api/meds/confirm", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ id: String(pending._id), decision: "current" }),
      }),
    );
    assert.equal(confirmed.status, 200);
    const body = await confirmed.json();
    assert.equal(body.medication.status, "active");
    assert.ok(body.medication.confirmedAt);

    const after1 = await (await GET()).json();
    assert.equal(after1.pendingCount, 0);
    assert.equal(
      after1.coverage.some((c) => c.name === "Pendingmed"),
      true,
    );
  });

  test("previous stops, incorrect deletes, non-pending conflicts", async () => {
    const prev = await createMed({ name: "Oldmed", status: "pending", source: "ocr" });
    const wrong = await createMed({ name: "Wrongmed", status: "pending", source: "ocr" });
    const { POST } = await import("../../src/app/api/meds/confirm/route.ts");
    const post = (id, decision) =>
      POST(
        new Request("http://localhost/api/meds/confirm", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ id: String(id), decision }),
        }),
      );
    assert.equal((await (await post(prev._id, "previous")).json()).medication.status, "stopped");
    assert.equal((await post(wrong._id, "incorrect")).status, 200);
    assert.equal(await Medication.findById(wrong._id), null);
    const again = await post(prev._id, "current");
    assert.equal(again.status, 409);
    assert.equal((await again.json()).code, "NOT_PENDING");
  });

  test("PATCH cannot toggle a pending mention around confirmation", async () => {
    const pending = await createMed({ name: "Pendingmed", status: "pending", source: "ocr" });
    const { PATCH } = await import("../../src/app/api/meds/route.ts");
    const res = await PATCH(
      new Request("http://localhost/api/meds", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ id: String(pending._id), status: "active" }),
      }),
    );
    assert.equal(res.status, 409);
    assert.equal((await res.json()).code, "PENDING_CONFIRMATION");
  });
});

describe("duplicate guard (M02) and coverage honesty (M03)", () => {
  test("manual duplicate asks first, then records the explicit choice", async () => {
    await createMed({ name: "Metformin 500mg" });
    const { POST } = await import("../../src/app/api/meds/route.ts");
    const post = (body) =>
      POST(
        new Request("http://localhost/api/meds", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        }),
      );
    const clash = await post({ name: "Metformin" });
    assert.equal(clash.status, 409);
    const clashBody = await clash.json();
    assert.equal(clashBody.code, "POSSIBLE_DUPLICATE");
    assert.ok(clashBody.existing.id);

    const ok = await post({ name: "Metformin", confirmDuplicate: true });
    assert.equal(ok.status, 201);
  });

  test("coverage distinguishes checked, unsupported and unavailable labels", async () => {
    await createMed({ name: "Metformin" });
    await createMed({ name: "Zzunknownine" });
    await createMed({ name: "Flakyzine" });
    const { GET } = await import("../../src/app/api/meds/interactions/route.ts");
    const body = await (await GET()).json();
    const byName = new Map(body.coverage.map((c) => [c.name, c]));
    assert.equal(byName.get("Metformin").state, "checked");
    assert.equal(byName.get("Metformin").labelSource, "openFDA");
    assert.equal(byName.get("Metformin").labelAsOf, "2024-01-15");
    assert.equal(byName.get("Zzunknownine").state, "unsupported");
    assert.equal(byName.get("Flakyzine").state, "unavailable");
    assert.equal(body.checkedCount, 1);
    assert.equal(body.consideredCount, 3);
  });
});
