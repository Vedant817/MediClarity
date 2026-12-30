// Fetch + verify free-licensed organ GLBs into public/models.
// - HRA CDN files: CC-BY 4.0, direct links discovered via the HRA reference-organs API.
// - Local adaptations are rebuilt separately from a pinned archive (ATTRIBUTION.md).
// Verifies GLB magic bytes before writing; writes public/models/manifest.json.
// Models are illustrative reference geometry only, not patient-specific;
// the viewer must always show the educational disclaimer with them.
// Local files may be meshopt-optimized (smaller than CDN originals): re-runs
// KEEP local bytes after a magic check; pass --force to re-fetch raw CDN bytes.
// Usage: node scripts/dev/fetch-anatomy-models.mjs [--force]
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync, existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const outDir = join(root, "public", "models");

const HRA = "https://cdn.humanatlas.io/digital-objects/ref-organ";

// Review geometry and provenance before accepting a changed offline export.
const atlasHashes = {
  stomach: "15b94dca359ac7ce6897159dcfe48630c3b730310d1ff14112f71b5b1f5f228d",
  thyroid: "11db8821c081bf36189c07f87f5ec37f8e042e2edb72fa61e8867a968080da6a",
  "nose-sinus": "1a630a97e790173ba26cf33aaa14204190248c6bb6416e488f20e2d6275e74b5",
};

/** organId -> {url, license, attribution} — keep in sync with src/lib/anatomy/registry.ts */
const SOURCES = {
  heart: {
    url: `${HRA}/heart-female/v1.3/assets/3d-vh-f-heart.glb`,
    license: "CC-BY 4.0",
    attribution: "Human Reference Atlas 3D Reference Object Library (CC-BY 4.0)",
  },
  lung: {
    url: `${HRA}/lung-female/v1.4/assets/3d-vh-f-lung.glb`,
    license: "CC-BY 4.0",
    attribution: "Human Reference Atlas 3D Reference Object Library (CC-BY 4.0)",
  },
  kidney: {
    url: `${HRA}/kidney-female-left/v1.3/assets/3d-vh-f-kidney-l.glb`,
    license: "CC-BY 4.0",
    attribution: "Human Reference Atlas 3D Reference Object Library (CC-BY 4.0)",
  },
  liver: {
    url: `${HRA}/liver-female/v1.2/assets/3d-vh-f-liver.glb`,
    license: "CC-BY 4.0",
    attribution: "Human Reference Atlas 3D Reference Object Library (CC-BY 4.0)",
  },
  intestine: {
    url: `${HRA}/large-intestine-female/v1.3/assets/3d-sbu-f-large-intestine.glb`,
    license: "CC-BY 4.0",
    attribution: "Human Reference Atlas 3D Reference Object Library (CC-BY 4.0)",
  },
  pancreas: {
    url: `${HRA}/pancreas-female/v1.3/assets/3d-vh-f-pancreas.glb`,
    license: "CC-BY 4.0",
    attribution: "Human Reference Atlas 3D Reference Object Library (CC-BY 4.0)",
  },
  brain: {
    url: `${HRA}/brain-female/v1.4/assets/3d-allen-f-brain.glb`,
    license: "CC-BY 4.0",
    attribution: "Human Reference Atlas 3D Reference Object Library (CC-BY 4.0)",
  },
  bladder: {
    url: `${HRA}/urinary-bladder-female/v1.2/assets/3d-vh-f-urinary-bladder.glb`,
    license: "CC-BY 4.0",
    attribution: "Human Reference Atlas 3D Reference Object Library (CC-BY 4.0)",
  },
  spleen: {
    url: `${HRA}/spleen-female/v1.3/assets/3d-vh-f-spleen.glb`,
    license: "CC-BY 4.0",
    attribution: "Human Reference Atlas 3D Reference Object Library (CC-BY 4.0)",
  },
  // Pending local-only entry like the atlas models below: the pinned file
  // lives in output/atlas-review/, never public/ (sha256 branch below).
  "right-kidney": {
    url: "/models/right-kidney.glb",
    license: "CC-BY 4.0",
    attribution: "Human Reference Atlas 3D Reference Object Library (CC-BY 4.0)",
    sha256: "d80ee5a109a5cd5c90ca0770d1087e28786e2c545747cbae15a5ea22b4b0af86",
  },
  ...Object.fromEntries(
    Object.entries(atlasHashes).map(([id, sha256]) => [
      id,
      {
        url: `/models/${id}.glb`,
        license: "CC-BY-SA 4.0",
        attribution:
          "Z-Anatomy (Kousaku Okubo, Gauthier Kervyn), based on BodyParts3D © The Database Center for Life Science",
        sha256,
      },
    ]),
  ),
};

function isGlb(buffer) {
  // Binary GLB magic is the ASCII string "glTF" (0x67 0x6C 0x54 0x46).
  return buffer.length >= 12 && buffer.subarray(0, 4).toString("ascii") === "glTF";
}

const force = process.argv.includes("--force");
mkdirSync(outDir, { recursive: true });
const manifest = {};
const manifestPath = join(outDir, "manifest.json");
const previous = existsSync(manifestPath) ? JSON.parse(readFileSync(manifestPath, "utf8")) : {};
let failedRequired = 0;

for (const [organId, source] of Object.entries(SOURCES)) {
  const file = `${organId}.glb`;
  const dest = join(outDir, file);
  try {
    if (source.sha256) {
      if (existsSync(dest)) throw new Error("Remove review-only model from public before building");
      const local = join(root, "output", "atlas-review", file);
      if (
        existsSync(local) &&
        createHash("sha256").update(readFileSync(local)).digest("hex") !== source.sha256
      )
        throw new Error("Atlas file differs from the reviewed export");
      manifest[organId] = { ...source, status: "pending" };
      console.log(
        `REVIEW ${organId} (${existsSync(local) ? "local hash verified" : "not installed"})`,
      );
      continue;
    }
    if (!force && existsSync(dest)) {
      const bytes = statSync(dest).size;
      const binary = readFileSync(dest);
      if (!isGlb(binary)) throw new Error("existing file failed GLB magic check");
      manifest[organId] = {
        file,
        bytes,
        url: source.url,
        license: source.license,
        attribution: source.attribution,
        status: "local",
        verifiedAt:
          previous[organId]?.bytes === bytes
            ? previous[organId].verifiedAt
            : new Date().toISOString(),
      };
      console.log(`KEEP ${organId} (${(bytes / 1024 / 1024).toFixed(2)} MB)`);
      continue;
    }
    const response = await fetch(source.url, { signal: AbortSignal.timeout(120000) });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const buffer = Buffer.from(await response.arrayBuffer());
    if (!isGlb(buffer))
      throw new Error(`bad magic: ${JSON.stringify(buffer.subarray(0, 4).toString())}`);
    writeFileSync(dest, buffer);
    manifest[organId] = {
      file,
      bytes: buffer.length,
      url: source.url,
      license: source.license,
      attribution: source.attribution,
      status: "local",
      verifiedAt: new Date().toISOString(),
    };
    console.log(`OK ${organId} (${(buffer.length / 1024 / 1024).toFixed(2)} MB)`);
  } catch (error) {
    failedRequired += 1;
    manifest[organId] = {
      file,
      url: source.url,
      license: source.license,
      attribution: source.attribution,
      status: "failed",
      error: String((error && error.message) || error).slice(0, 160),
    };
    console.log(`FAIL ${organId}: ${error.message}`);
  }
}

writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
console.log(
  failedRequired === 0
    ? "All required assets verified."
    : `${failedRequired} required asset(s) FAILED.`,
);
process.exit(failedRequired === 0 ? 0 : 1);
