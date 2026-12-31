// Goal 5/7 upload safety: HEIC magic, password-PDF detection, patient
// mismatch + sensitivity signals. Deterministic unit evidence for the
// ingest wiring (route-level dedupe/non-lab codes are covered by code
// inspection + these primitives; full ingest needs provider mocks).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { validateReportFile, stripImageMetadata } from "../src/lib/upload-security.ts";
import { extractPdfTextLayer, findSourceSpan } from "../src/lib/pdf-text-layer.ts";
import {
  extractPrintedPatientName,
  patientNameMismatch,
  sensitivityFlagsFromText,
} from "../src/lib/report-signals.ts";
import sharp from "sharp";

test("HEIC magic accepted, spoofed HEIC rejected", async () => {
  const heicBytes = new Uint8Array(32);
  heicBytes.set([0, 0, 0, 24], 0);
  heicBytes.set(new TextEncoder().encode("ftypheic"), 4);
  const file = new File([heicBytes], "photo.HEIC", { type: "image/heic" });
  await assert.doesNotReject(validateReportFile(file));

  const spoof = new File([heicBytes], "photo.heic", { type: "image/png" });
  await assert.rejects(validateReportFile(spoof), /do not match/);
});

test("real HEIC fixture: validates; strip converts or fails coded (never opaque)", async () => {
  const bytes = new Uint8Array(readFileSync("tests/fixtures/sample.heic"));
  await assert.doesNotReject(
    validateReportFile(new File([bytes], "photo.heic", { type: "image/heic" })),
  );
  try {
    const out = await stripImageMetadata(bytes, "image/heic");
    const meta = await sharp(Buffer.from(out)).metadata();
    assert.equal(meta.format, "jpeg");
  } catch (err) {
    // Bundled sharp lacks libde265 on this machine (Clinical F1): the
    // contract is a coded, actionable failure - never a bare 500.
    assert.equal(err.code, "HEIC_DECODE_UNAVAILABLE");
    assert.match(err.message, /Most Compatible/);
  }
});

test("stripImageMetadata re-encodes JPEG without EXIF payload", async () => {
  const base = await sharp({
    create: { width: 8, height: 8, channels: 3, background: { r: 10, g: 20, b: 30 } },
  })
    .jpeg()
    .toBuffer();
  const marker = new TextEncoder().encode("Exif\x00\x00GPS:28.6139-leak");
  const app1 = new Uint8Array([
    0xff,
    0xe1,
    (marker.length + 2) >> 8,
    (marker.length + 2) & 0xff,
    ...marker,
  ]);
  const withExif = new Uint8Array(base.length + app1.length);
  withExif.set(base.subarray(0, 2), 0);
  withExif.set(app1, 2);
  withExif.set(base.subarray(2), 2 + app1.length);
  const stripped = await stripImageMetadata(withExif, "image/jpeg");
  assert.ok(!Buffer.from(stripped).toString("latin1").includes("GPS:28.6139"));
  const meta = await sharp(Buffer.from(stripped)).metadata();
  assert.equal(meta.exif, undefined);
  assert.equal(meta.width, 8);
});

test("born-digital spans locate printed name + value", async () => {
  const bytes = new Uint8Array(readFileSync("tests/fixtures/born-digital-spans.pdf"));
  const layer = await extractPdfTextLayer(bytes);
  assert.ok(layer.items.length > 0, "positioned items captured");
  const span = findSourceSpan(layer.items, "Hemoglobin (Hb)", 12.3);
  assert.ok(span, "span found");
  assert.equal(span.page, 1);
  assert.match(span.quote, /Hemoglobin/);
  assert.ok(span.w > 0 && span.h > 0);
  assert.equal(findSourceSpan(layer.items, "Hemoglobin (Hb)", 999), null);
  assert.equal(findSourceSpan(layer.items, "No Such Analyte", 12.3), null);
});

test("password-protected PDF is detected by the text layer", async () => {
  const bytes = new Uint8Array(readFileSync("tests/fixtures/encrypted-report.pdf"));
  const layer = await extractPdfTextLayer(bytes);
  assert.equal(layer.passwordProtected, true);
  assert.equal(layer.usable, false);
});

test("patient name extraction + mismatch (conservative)", () => {
  assert.equal(extractPrintedPatientName("Patient: Rahul Sharma\nAge: 41"), "Rahul Sharma");
  assert.equal(extractPrintedPatientName("Patient:\nRahul Sharma"), "Rahul Sharma");
  assert.equal(extractPrintedPatientName("Name of patient: Priya Patel"), "Priya Patel");
  // Bare "Name:" is not trusted (lab/clinic names hijack it - Tech F3).
  assert.equal(extractPrintedPatientName("Lab Name: Greenpath Labs"), null);
  assert.equal(extractPrintedPatientName("Name: Priya Patel"), null);
  assert.equal(extractPrintedPatientName("no patient line here"), null);
  assert.equal(patientNameMismatch("Rahul Sharma", "Rahul Sharma"), false);
  assert.equal(patientNameMismatch("Rahul Sharma", "Priya Sharma"), true); // R08: shared surname must not suppress a given-name mismatch
  assert.equal(patientNameMismatch("Rahul Sharma", "Priya Patel"), true);
  assert.equal(patientNameMismatch("Li Wei", "Li Wang"), false); // 2-letter token counts
  assert.equal(patientNameMismatch("Rahul Kumar", "Vikram Kumar"), true); // R08: different given names flag even with a shared surname
  assert.equal(extractPrintedPatientName("Patient:\nAge: 41 Sex: M"), null); // next-line label, not a name
  assert.equal(patientNameMismatch(null, "Priya Patel"), false);
  assert.equal(patientNameMismatch("Rahul Sharma", null), false);
});

test("stripImageMetadata auto-rotates EXIF orientation", async () => {
  const base = await sharp({
    create: { width: 12, height: 6, channels: 3, background: { r: 10, g: 20, b: 30 } },
  })
    .withMetadata({ orientation: 6 })
    .jpeg()
    .toBuffer();
  const stripped = await stripImageMetadata(new Uint8Array(base), "image/jpeg");
  const meta = await sharp(Buffer.from(stripped)).metadata();
  assert.equal(meta.width, 6);
  assert.equal(meta.height, 12);
});

test("sensitivity flags: pregnancy (EN+HI), pediatric, elderly", () => {
  assert.deepEqual(sensitivityFlagsFromText("patient is pregnant", [29]), ["pregnancy_mentioned"]);
  assert.deepEqual(sensitivityFlagsFromText("गर्भवती महिला", [24]), ["pregnancy_mentioned"]);
  assert.deepEqual(sensitivityFlagsFromText("pregnancy test negative", [29]), []);
  assert.deepEqual(sensitivityFlagsFromText("not pregnant", [29]), []);
  assert.deepEqual(sensitivityFlagsFromText("routine panel", [7]), ["pediatric_patient"]);
  assert.deepEqual(sensitivityFlagsFromText("routine panel", [71]), ["elderly_patient"]);
  assert.deepEqual(sensitivityFlagsFromText("routine panel", [40]), []);
  // Inconsistent extracted ages must not raise both flags.
  assert.deepEqual(sensitivityFlagsFromText("routine panel", [7, 71]), ["pediatric_patient"]);
  assert.deepEqual(sensitivityFlagsFromText("routine panel", [71, 7]), ["pediatric_patient"]);
  assert.deepEqual(sensitivityFlagsFromText("not pregnant; wife is pregnant", [30]), [
    "pregnancy_mentioned",
  ]);
  assert.deepEqual(sensitivityFlagsFromText("pregnancy ruled out", [30]), []);
});
