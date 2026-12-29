import { test } from "node:test";
import assert from "node:assert/strict";
import { MongoMemoryServer } from "mongodb-memory-server";
import mongoose from "mongoose";
import { setSession } from "./stubs/clerk-auth.mjs";

test("3D reads the owner's current labs and OCR, ignoring old evidence and generated locations", async (t) => {
  const db = await MongoMemoryServer.create();
  t.after(async () => {
    await mongoose.disconnect();
    await db.stop();
  });
  process.env.MONGO_URI = db.getUri("anatomy_guidance");
  process.env.FEATURE_ANATOMY_GUIDANCE = "true";
  const { default: connect } = await import("../../src/lib/db.ts");
  await connect();
  const { default: Report } = await import("../../src/models/report.ts");
  const { default: Subscription } = await import("../../src/models/subscription.ts");
  const { default: Lab } = await import("../../src/models/labResult.ts");
  process.env.NODE_ENV = "development";
  process.env.FEATURE_LOCAL_ATLAS_REVIEW = "true";
  const api = await import("../../src/app/api/visualize/route.ts");
  assert.equal(api.GET, undefined, "private files must have no download route");
  const { POST } = api;
  const userId = "synthetic_owner";
  const report = await Report.create({
    userId,
    ocr: "Left ventricle.",
    summary: "Pancreatic tail.",
    visualizations: [
      { organId: "liver", subRegion: "right-lobe", confidence: 1, evidence: ["obsolete"] },
    ],
  });
  const lab = await Lab.create({
    userId,
    reportId: report._id,
    test: "Glucose",
    canonicalName: "Glucose",
    date: new Date(),
    value: 12,
    unit: "mg/dL",
    flag: "low",
    source: "ocr",
    normalization: {
      version: "test",
      aliasMatched: true,
      unitConverted: false,
      loincMapping: "none",
    },
    referenceRangeSource: "lab_provided",
    original: { value: 12, test: "Glucose", unit: "mg/dL" },
  });
  const read = (host = "localhost") =>
    POST(
      new Request("http://localhost/api/visualize", {
        method: "POST",
        headers: { host },
        body: JSON.stringify({ reportId: report.id, userId }),
      }),
    );
  setSession(null);
  assert.equal((await read()).status, 401);
  setSession(userId);
  assert.equal((await read()).status, 402);
  await Subscription.create({
    userId,
    plan: "pro",
    status: "active",
    currentPeriodEnd: new Date(Date.now() + 86400000),
  });
  const data = await (await read()).json();
  assert.equal(data.usedLlm, false);
  assert.deepEqual(data.visualizations.map((s) => s.organId).sort(), ["heart", "pancreas"]);
  await Lab.updateOne({ _id: lab._id }, { $set: { flag: "normal" } });
  const corrected = await (await read()).json();
  assert.deepEqual(
    corrected.visualizations.map((s) => s.subRegion),
    ["left-ventricle"],
  );
  await Report.updateOne(
    { _id: report._id },
    { $set: { ocr: "Gastric mucosa. Frontal sinus. Left thyroid lobe." } },
  );
  process.env.FEATURE_LOCAL_ATLAS_REVIEW = "false";
  assert.equal((await (await read()).json()).allowReview, undefined);
  process.env.FEATURE_LOCAL_ATLAS_REVIEW = "true";
  assert.equal((await (await read("external.example")).json()).allowReview, undefined);
  const atlas = await (await read()).json();
  assert.equal(atlas.allowReview, true);
  process.env.NODE_ENV = "production";
  const production = await (await read()).json();
  assert.equal(production.allowReview, undefined);
  assert.equal(production.visualizations.length, 3);
  assert.ok(production.visualizations.every((s) => s.subRegion === null));
  process.env.NODE_ENV = "development";
  assert.deepEqual(Object.fromEntries(atlas.visualizations.map((s) => [s.organId, s.subRegion])), {
    stomach: "stomach-lining",
    "nose-sinus": "frontal-sinus",
    thyroid: null,
  });
  process.env.FEATURE_ANATOMY_GUIDANCE = "false";
  assert.equal((await (await read()).json()).visualizations[0].subRegion, null);
  const other = "synthetic_reader";
  await Subscription.create({
    userId: other,
    plan: "pro",
    status: "active",
    currentPeriodEnd: new Date(Date.now() + 86400000),
  });
  setSession(other);
  const denied = await read();
  assert.equal(denied.status, 404);
  assert.equal((await denied.json()).allowReview, undefined);
});
