// A02 runnable asset-inventory verification (Stage 5): manifest
// completeness (license/attribution/source for every organ),
// sha256 pins for shipped local GLBs, the GLB node contract for
// catalogued parts, pending assets absent from public/, and
// hotspot label/position sanity. Human sign-off (HA-023/024) is
// NOT simulated here — these checks are the machine-runnable half.
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { MODEL_REGISTRY, registeredOrganIds } from "../src/lib/anatomy/registry.ts";
import { partsFor } from "../src/lib/anatomy/parts.ts";
import { ORGAN_IDS } from "../src/lib/anatomy/types.ts";

const MODELS_DIR = join(process.cwd(), "public", "models");

function loadManifest() {
  return JSON.parse(readFileSync(join(MODELS_DIR, "manifest.json"), "utf8"));
}

function glbJson(bytes) {
  const jsonLength = bytes.readUInt32LE(12);
  return JSON.parse(bytes.toString("utf8", 20, 20 + jsonLength));
}

test("every organ carries license, attribution and a source url in the manifest", () => {
  const manifest = loadManifest();
  assert.deepEqual(Object.keys(manifest).sort(), [...ORGAN_IDS].sort());
  for (const organId of ORGAN_IDS) {
    const row = manifest[organId];
    assert.ok(row.license?.trim(), `${organId} license`);
    assert.ok(row.attribution?.trim(), `${organId} attribution`);
    assert.ok(row.url?.trim(), `${organId} source url`);
    assert.equal(row.license, MODEL_REGISTRY[organId].license, `${organId} license drift`);
    assert.equal(
      row.attribution,
      MODEL_REGISTRY[organId].attribution,
      `${organId} attribution drift`,
    );
  }
});

test("shipped local GLBs match their manifest sha256 pins", () => {
  const manifest = loadManifest();
  for (const organId of registeredOrganIds()) {
    const row = manifest[organId];
    if (row.status !== "local") continue;
    assert.match(row.sha256 ?? "", /^[a-f0-9]{64}$/, `${organId} sha256 pin present`);
    const bytes = readFileSync(join(MODELS_DIR, row.file));
    assert.equal(
      createHash("sha256").update(bytes).digest("hex"),
      row.sha256,
      `${organId} GLB bytes drifted from pin`,
    );
  }
});

test("node contract: every catalogued part node exists in the shipped GLB", () => {
  const manifest = loadManifest();
  // Merged-mesh organs intentionally carry no part catalog (manual
  // exploration only — a remaining node name is not a region).
  const manualOnly = new Set(["lung", "brain"]);
  for (const organId of registeredOrganIds()) {
    const row = manifest[organId];
    const parts = partsFor(organId);
    if (row.status !== "local") continue;
    if (manualOnly.has(organId)) {
      assert.equal(parts.length, 0, `${organId} merged mesh stays manual-only`);
      continue;
    }
    const bytes = readFileSync(join(MODELS_DIR, row.file));
    const doc = glbJson(bytes);
    const meshNodes = new Set(
      (doc.nodes ?? []).filter((n) => n.mesh !== undefined).map((n) => n.name),
    );
    assert.ok(parts.length > 0, `${organId} catalogued parts expected`);
    for (const part of parts) {
      assert.ok(part.label.trim(), `${organId} part label`);
      for (const nodeName of part.nodes) {
        assert.ok(meshNodes.has(nodeName), `${organId} missing mesh node ${nodeName}`);
      }
    }
    // Self-contained: no external buffers/images/animations to fetch.
    for (const buffer of doc.buffers ?? []) {
      assert.equal(buffer.uri, undefined, `${organId} buffer must be embedded`);
    }
    assert.ok(!doc.images?.length, `${organId} must not reference external images`);
  }
});

test("pending organs ship no GLB in public/ and keep a sha256 pin", () => {
  const manifest = loadManifest();
  for (const organId of ORGAN_IDS) {
    const row = manifest[organId];
    if (row.status !== "pending") continue;
    assert.match(row.sha256 ?? "", /^[a-f0-9]{64}$/, `${organId} pending sha256 pin`);
    const fallback = MODEL_REGISTRY[organId].fallbackGlb;
    assert.ok(
      !existsSync(join(MODELS_DIR, fallback.replace("/models/", ""))),
      `${organId} pending asset must not be in public/`,
    );
  }
});

test("every registry hotspot has a label and a finite 3d position", () => {
  for (const organId of registeredOrganIds()) {
    for (const [key, hotspot] of Object.entries(MODEL_REGISTRY[organId].hotspots)) {
      assert.ok(hotspot.label.trim(), `${organId}.${key} label`);
      assert.equal(hotspot.position.length, 3, `${organId}.${key} position arity`);
      assert.ok(
        hotspot.position.every((n) => Number.isFinite(n)),
        `${organId}.${key} position finite`,
      );
    }
  }
});
