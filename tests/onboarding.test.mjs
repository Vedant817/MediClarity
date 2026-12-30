// P6 T6.10 -- first-run goals, photo tips and the labeled sample.
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  goalById,
  ONBOARDING_GOAL_IDS,
  ONBOARDING_GOALS,
  PHOTO_TIPS,
  SAMPLE_REPORT,
} from "../src/lib/onboarding.ts";

test("every goal resolves, and only declared goals do", () => {
  for (const id of ONBOARDING_GOAL_IDS) {
    const goal = goalById(id);
    assert.ok(goal);
    assert.equal(goal.id, id);
    assert.ok(goal.nextTitle.length > 0);
    assert.ok(goal.nextBody.length > 0);
    assert.ok(goal.action.length > 0);
  }
  assert.equal(goalById("cure_me"), null);
  assert.equal(goalById(null), null);
  assert.equal(new Set(ONBOARDING_GOALS.map((goal) => goal.id)).size, ONBOARDING_GOALS.length);
});

test("the goal copy never promises care, a diagnosis or a plan", () => {
  const banned = /diagnos|treat|cure|prescrib|dose|care plan/i;
  for (const goal of ONBOARDING_GOALS) {
    for (const text of [goal.label, goal.description, goal.nextTitle, goal.nextBody]) {
      assert.doesNotMatch(text, banned, `${goal.id}: ${text}`);
    }
  }
});

test("the sample report is labeled and synthetic", () => {
  assert.match(SAMPLE_REPORT.label, /sample, not real patient data/i);
  assert.ok(SAMPLE_REPORT.labs.length > 0);
  for (const lab of SAMPLE_REPORT.labs) {
    assert.ok(lab.name && lab.value && lab.range && lab.status, lab.name);
    // Status is a range statement, never a condition or a judgment word.
    assert.match(lab.status, /^(within|outside) range$/);
  }
  assert.doesNotMatch(SAMPLE_REPORT.summary, /\byou have\b|\bdiagnos/i);
});

test("photo tips are concrete and there are enough of them", () => {
  assert.ok(PHOTO_TIPS.length >= 3);
  assert.ok(PHOTO_TIPS.some((tip) => /light/i.test(tip)));
  assert.ok(PHOTO_TIPS.some((tip) => /glare/i.test(tip)));
});
