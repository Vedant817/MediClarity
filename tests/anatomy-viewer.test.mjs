import test from "node:test";
import assert from "node:assert/strict";
import { getOrganModel } from "../src/lib/anatomy/registry.ts";
import { shouldRenderMesh } from "../src/lib/anatomy/viewer.ts";
import { ORGAN_IDS, visualizationSuggestionSchema } from "../src/lib/anatomy/types.ts";

test("renders mesh only for verified organs", () => {
  for (const id of ORGAN_IDS) {
    const pending = ["thyroid", "stomach", "nose-sinus", "right-kidney"].includes(id);
    assert.equal(shouldRenderMesh(getOrganModel(id)), !pending);
    assert.equal(shouldRenderMesh({ ...getOrganModel(id), meshStatus: "pending" }), false);
  }
});

test("manual organ picks validate and every organ is pickable", () => {
  for (const organId of ORGAN_IDS) {
    const manual = {
      organId,
      subRegion: null,
      relatedTo: null,
      confidence: 0,
      evidence: [],
      laterality: "unknown",
    };
    assert.equal(visualizationSuggestionSchema.safeParse(manual).success, true, organId);
    assert.ok(getOrganModel(organId));
  }
});
