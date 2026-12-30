import { createHash } from "node:crypto";
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  MODEL_REGISTRY,
  RIGHT_KIDNEY_MODEL,
  registeredOrganIds,
} from "../src/lib/anatomy/registry.ts";
import { ORGAN_IDS } from "../src/lib/anatomy/types.ts";

const MODELS_DIR = join(process.cwd(), "public", "models");

function loadManifest() {
  const raw = readFileSync(join(MODELS_DIR, "manifest.json"), "utf8");
  return JSON.parse(raw);
}

test("manifest covers the full taxonomy", () => {
  const manifest = loadManifest();
  assert.deepEqual(Object.keys(manifest).sort(), [...ORGAN_IDS].sort());
});

test("verified organs have real local GLB files", () => {
  const manifest = loadManifest();
  for (const organId of registeredOrganIds()) {
    const row = manifest[organId];
    assert.ok(row, `${organId} missing from manifest`);
    if (row.status === "pending") continue;
    assert.equal(row.status, "local", organId);
    assert.equal(row.attribution, MODEL_REGISTRY[organId].attribution);
    const bytes = readFileSync(join(MODELS_DIR, row.file));
    assert.equal(bytes.subarray(0, 4).toString("ascii"), "glTF", `${organId} bad magic`);
    assert.equal(bytes.length, row.bytes);
    assert.equal(bytes.length, bytes.readUInt32LE(8));
    assert.ok(bytes.length > 10_000, `${organId} suspiciously small`);
    assert.equal(row.license, MODEL_REGISTRY[organId].license);
  }
});

test("registry CDN urls match the manifest source urls", () => {
  const manifest = loadManifest();
  for (const organId of registeredOrganIds()) {
    const row = manifest[organId];
    if (row.status !== "local") continue;
    assert.equal(MODEL_REGISTRY[organId].glb, row.url, `${organId} registry/manifest drift`);
    assert.equal(
      MODEL_REGISTRY[organId].fallbackGlb,
      `/models/${row.file}`,
      `${organId} fallback drift`,
    );
  }
});

test("registry mesh status mirrors the manifest", () => {
  const manifest = loadManifest();
  for (const organId of registeredOrganIds()) {
    const row = manifest[organId];
    const entry = MODEL_REGISTRY[organId];
    if (row.status === "local") {
      assert.equal(entry.meshStatus, "local", `${organId} meshStatus drift`);
    } else {
      assert.equal(entry.meshStatus, "pending", `${organId} meshStatus drift`);
    }
  }
});

const RIGHT_KIDNEY_SHA256 = "d80ee5a109a5cd5c90ca0770d1087e28786e2c545747cbae15a5ea22b4b0af86";

test("right kidney is a pending taxonomy entry, local-only and hash-pinned in the manifest", () => {
  assert.equal(RIGHT_KIDNEY_MODEL.organId, "right-kidney");
  assert.equal(MODEL_REGISTRY["right-kidney"], RIGHT_KIDNEY_MODEL);
  assert.equal(RIGHT_KIDNEY_MODEL.meshStatus, "pending");
  assert.equal(RIGHT_KIDNEY_MODEL.license, "CC-BY 4.0");
  assert.equal(RIGHT_KIDNEY_MODEL.glb, "/models/right-kidney.glb");
  assert.equal(RIGHT_KIDNEY_MODEL.fallbackGlb, "/models/right-kidney.glb");
  assert.equal(RIGHT_KIDNEY_MODEL.attribution, MODEL_REGISTRY.kidney.attribution);
  assert.ok(
    !existsSync(join(MODELS_DIR, "right-kidney.glb")),
    "Review asset must stay out of public",
  );
  // Pending local models (stomach/thyroid/nose-sinus) carry a manifest row
  // with status pending and sha256, but no GLB file in public/. Mirror that.
  assert.deepEqual(loadManifest()["right-kidney"], {
    url: "/models/right-kidney.glb",
    license: "CC-BY 4.0",
    attribution: MODEL_REGISTRY.kidney.attribution,
    sha256: RIGHT_KIDNEY_SHA256,
    status: "pending",
  });
  const file = join("output", "atlas-review", "right-kidney.glb");
  if (!existsSync(file)) return;
  const bytes = readFileSync(file);
  assert.equal(bytes.length, 1383740);
  assert.equal(bytes.subarray(0, 4).toString("ascii"), "glTF");
  assert.equal(bytes.length, bytes.readUInt32LE(8));
  assert.equal(createHash("sha256").update(bytes).digest("hex"), RIGHT_KIDNEY_SHA256);
  const doc = JSON.parse(bytes.toString("utf8", 20, 20 + bytes.readUInt32LE(12)));
  assert.doesNotMatch(doc.asset.copyright ?? "", /Z-Anatomy/);
  assert.equal(doc.buffers.length, 1);
  assert.equal(doc.buffers[0].uri, undefined);
  assert.ok(!doc.images?.length && !doc.animations);
  for (const name of [
    "VH_F_outer_cortex_of_kidney_R",
    "VH_F_kidney_capsule_R",
    "VH_F_hilum_of_kidney_R",
  ]) {
    const nodes = doc.nodes.filter((node) => node.name === name && node.mesh !== undefined);
    assert.equal(nodes.length, 1, name);
    assert.ok(doc.meshes[nodes[0].mesh].primitives.length, name);
  }
});

test("atlas models are self-contained, credited and under 500 KiB each", () => {
  for (const id of ["thyroid", "stomach", "nose-sinus"]) {
    const row = loadManifest()[id];
    assert.equal(row.license, "CC-BY-SA 4.0");
    assert.equal(row.status, "pending");
    assert.match(row.sha256, /^[a-f0-9]{64}$/);
    assert.ok(!existsSync(join(MODELS_DIR, id + ".glb")), "Review assets must stay out of public");
    const file = join("output", "atlas-review", id + ".glb");
    if (!existsSync(file)) continue;
    const bytes = readFileSync(file);
    assert.ok(bytes.length < 500 * 1024);
    assert.equal(createHash("sha256").update(bytes).digest("hex"), row.sha256);
    const doc = JSON.parse(bytes.toString("utf8", 20, 20 + bytes.readUInt32LE(12)));
    assert.match(doc.asset.copyright, /Z-Anatomy.*BodyParts3D.*CC BY-SA 4.0/);
    assert.equal(doc.buffers.length, 1);
    assert.equal(doc.buffers[0].uri, undefined);
    assert.ok(!doc.images && !doc.animations);
    assert.ok(doc.nodes.every((node) => node.name.startsWith("ZA_") && node.mesh !== undefined));
  }
});
