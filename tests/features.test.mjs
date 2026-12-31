// Gap E / ADR-0016: secondary-feature flags default on, disable cleanly.
import test from "node:test";
import assert from "node:assert/strict";
import {
  FEATURE_NAMES,
  featureDisabledResponse,
  isFeatureEnabled,
  shouldRunEnrichment,
} from "../src/lib/features.ts";

const KEYS = [
  "FEATURE_VOICE",
  "FEATURE_VOICE_VISION",
  "FEATURE_APPOINTMENTS",
  "FEATURE_MEDICATIONS",
  "FEATURE_RECORD_CHAT",
  "FEATURE_LAB_API",
  "FEATURE_VISIT_PREPARATION",
  "FEATURE_HEALTH_TIMELINE",
  "FEATURE_GLOSSARY",
  "FEATURE_HEALTH_TASKS",
  "FEATURE_LANGUAGE_ACCESS",
  "FEATURE_FAMILY_VAULT",
  "FEATURE_DOCUMENT_ORGANIZER",
  "FEATURE_EMERGENCY_CARD",
];

function withEnv(vars, fn) {
  const saved = {};
  for (const k of KEYS) saved[k] = process.env[k];
  for (const k of KEYS) delete process.env[k];
  Object.assign(process.env, vars);
  try {
    return fn();
  } finally {
    for (const k of KEYS) delete process.env[k];
    for (const [k, v] of Object.entries(saved)) if (v !== undefined) process.env[k] = v;
  }
}

test("all secondary features default on (current behavior preserved)", () => {
  withEnv({}, () => {
    for (const name of FEATURE_NAMES) {
      // Stage-3 flags are default-OFF (reliability plan): explicit
      // FEATURE_<NAME>=true is required to enable them.
      const stage3 =
        name === "visitPreparation" ||
        name === "healthTimeline" ||
        name === "glossary" ||
        name === "healthTasks" ||
        name === "languageAccess" ||
        name === "familyVault" ||
        name === "documentOrganizer" ||
        name === "emergencyCard";
      const expected = stage3 ? false : true;
      assert.equal(isFeatureEnabled(name), expected, name);
    }
  });
});

test("visitPreparation is default-off and requires an explicit true", () => {
  withEnv({ FEATURE_VISIT_PREPARATION: "true" }, () => {
    assert.equal(isFeatureEnabled("visitPreparation"), true);
  });
  withEnv({ FEATURE_VISIT_PREPARATION: "false" }, () => {
    assert.equal(isFeatureEnabled("visitPreparation"), false);
  });
});

test("emergencyCard is default-off and requires an explicit true", () => {
  withEnv({ FEATURE_EMERGENCY_CARD: "true" }, () => {
    assert.equal(isFeatureEnabled("emergencyCard"), true);
  });
  withEnv({ FEATURE_EMERGENCY_CARD: "false" }, () => {
    assert.equal(isFeatureEnabled("emergencyCard"), false);
  });
});

test("documentOrganizer is default-off and requires an explicit true", () => {
  withEnv({ FEATURE_DOCUMENT_ORGANIZER: "true" }, () => {
    assert.equal(isFeatureEnabled("documentOrganizer"), true);
  });
  withEnv({ FEATURE_DOCUMENT_ORGANIZER: "false" }, () => {
    assert.equal(isFeatureEnabled("documentOrganizer"), false);
  });
});

test("familyVault is default-off and requires an explicit true", () => {
  withEnv({ FEATURE_FAMILY_VAULT: "true" }, () => {
    assert.equal(isFeatureEnabled("familyVault"), true);
  });
  withEnv({ FEATURE_FAMILY_VAULT: "false" }, () => {
    assert.equal(isFeatureEnabled("familyVault"), false);
  });
});

test("languageAccess is default-off and requires an explicit true", () => {
  withEnv({ FEATURE_LANGUAGE_ACCESS: "true" }, () => {
    assert.equal(isFeatureEnabled("languageAccess"), true);
  });
  withEnv({ FEATURE_LANGUAGE_ACCESS: "false" }, () => {
    assert.equal(isFeatureEnabled("languageAccess"), false);
  });
});

test("healthTasks is default-off and requires an explicit true", () => {
  withEnv({ FEATURE_HEALTH_TASKS: "true" }, () => {
    assert.equal(isFeatureEnabled("healthTasks"), true);
  });
  withEnv({ FEATURE_HEALTH_TASKS: "false" }, () => {
    assert.equal(isFeatureEnabled("healthTasks"), false);
  });
});

test("glossary is default-off and requires an explicit true", () => {
  withEnv({ FEATURE_GLOSSARY: "true" }, () => {
    assert.equal(isFeatureEnabled("glossary"), true);
  });
  withEnv({ FEATURE_GLOSSARY: "false" }, () => {
    assert.equal(isFeatureEnabled("glossary"), false);
  });
});

test("healthTimeline is default-off and requires an explicit true", () => {
  withEnv({ FEATURE_HEALTH_TIMELINE: "true" }, () => {
    assert.equal(isFeatureEnabled("healthTimeline"), true);
  });
  withEnv({ FEATURE_HEALTH_TIMELINE: "false" }, () => {
    assert.equal(isFeatureEnabled("healthTimeline"), false);
  });
});

test("each flag disables only its own feature", () => {
  withEnv({ FEATURE_VOICE: "false" }, () => {
    assert.equal(isFeatureEnabled("voice"), false);
    assert.equal(isFeatureEnabled("appointments"), true);
    assert.equal(isFeatureEnabled("recordChat"), true);
  });
  withEnv({ FEATURE_VOICE_VISION: "false" }, () => {
    assert.equal(isFeatureEnabled("voiceVision"), false);
    assert.equal(isFeatureEnabled("voice"), true);
  });
  withEnv({ FEATURE_LAB_API: "false" }, () => {
    assert.equal(isFeatureEnabled("labApi"), false);
    assert.equal(isFeatureEnabled("medications"), true);
  });
});

test("featureDisabledResponse is a 404 with a machine-readable body", async () => {
  const res = featureDisabledResponse("voice");
  assert.equal(res.status, 404);
  const body = await res.json();
  assert.deepEqual(body, { error: "feature_disabled", feature: "voice" });
});

test("education entitlement cannot reopen enrichment when the flag is off", () => {
  const proLike = { medications: true, education: true };
  withEnv({ FEATURE_MEDICATIONS: "false" }, () => {
    assert.equal(shouldRunEnrichment(proLike), false);
    assert.equal(shouldRunEnrichment({ medications: false, education: true }), false);
  });
  withEnv({}, () => {
    assert.equal(shouldRunEnrichment(proLike), true);
    assert.equal(shouldRunEnrichment({ medications: false, education: false }), false);
  });
});
