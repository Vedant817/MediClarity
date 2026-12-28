import { test } from "node:test";
import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import { MongoMemoryServer } from "mongodb-memory-server";
import mongoose from "mongoose";
import sharp from "sharp";
import { setSession } from "./stubs/clerk-auth.mjs";

test("fixture ingest persists the same versioned settings on report and every measurement", async (t) => {
  globalThis.AsyncLocalStorage ??= AsyncLocalStorage;
  const db = await MongoMemoryServer.create();
  t.after(async () => {
    await mongoose.disconnect();
    await db.stop();
  });
  process.env.MONGO_URI = db.getUri("pipeline");
  process.env.ALLOW_DEVELOPMENT_FIXTURES = "true";
  process.env.AI_PROVIDER = "gateway";
  process.env.STORAGE_PROVIDER = "cloudinary";
  const { fixturesEnabled, fixtureDestroy } = await import("../../src/lib/fixtures.ts");
  assert.ok(fixturesEnabled());
  const { FIXTURE_REPORT_TEXT } = await import("../../src/lib/fixtures.ts");
  const { extractStructuredLabs } = await import("../../src/lib/lab-extraction.ts");
  const { normalizeLabs } = await import("../../src/lib/labs.ts");
  const { createHash } = await import("node:crypto");
  async function predict() {
    const extracted = await extractStructuredLabs(FIXTURE_REPORT_TEXT, {
      reportDate: "2026-01-01",
    });
    const rows = normalizeLabs(extracted, new Date("2026-01-01T00:00:00Z"));
    assert.ok(rows.length > 0);
    return createHash("sha256").update(JSON.stringify(rows)).digest("hex");
  }
  assert.equal(await predict(), await predict());
  const { POST } = await import("../../src/app/api/reports/ingest/route.ts");
  const { workAsyncStorage } =
    await import("next/dist/server/app-render/work-async-storage.external.js");
  const { default: Report } = await import("../../src/models/report.ts");
  const { default: LabResult } = await import("../../src/models/labResult.ts");
  const { ocrSettings } = await import("../../src/lib/ocr.ts");
  assert.deepEqual(ocrSettings(true), { ocrProvider: "pdf-text", ocrModel: null });
  const userId = "synthetic_pipeline";
  setSession(userId);
  const form = new FormData();
  const bytes = await sharp({ create: { width: 80, height: 80, channels: 3, background: "white" } })
    .png()
    .toBuffer();
  form.set("file", new File([bytes], "synthetic.png", { type: "image/png" }));
  const response = await workAsyncStorage.run({ afterContext: { after() {} } }, () =>
    POST(new Request("http://localhost/api/reports/ingest", { method: "POST", body: form })),
  );
  const report = await Report.findOne({ userId }).lean();
  if (report?.storageId) t.after(() => fixtureDestroy(report.storageId));
  assert.equal(response.status, 201);
  assert.match(report.pipeline.promptVersion, /^[a-f0-9]{64}$/);
  assert.deepEqual(report.pipeline, {
    llmProvider: "fixture",
    llmModel: "fixture",
    temperature: 0,
    seed: null,
    ocrProvider: "fixture",
    ocrModel: "fixture",
    normVersion: "2026-10-15",
    promptVersion: report.pipeline.promptVersion,
  });
  const labs = await LabResult.find({ userId, reportId: report._id }).lean();
  assert.ok(labs.length > 0);
  for (const lab of labs) {
    assert.deepEqual(lab.pipeline, report.pipeline);
    assert.equal(lab.normalization.version, lab.pipeline.normVersion);
  }
});
