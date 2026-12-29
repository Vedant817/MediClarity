// P4 T4.8 — every patient-facing surface carries the shared disclaimer (N4).
//
// Two layers:
//   1. the copy itself: every variant is information-only and never reassuring;
//   2. the surface list: each file named here imports the shared system instead
//      of hand-copying a paragraph. The list mirrors docs/clinical/SURFACES.md;
//      adding a surface without adding it here is the exact failure this test
//      exists to catch.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { test } from "node:test";

import { aiDisclaimer, DISCLAIMER_VARIANTS, ensureDisclaimer } from "../src/lib/disclaimers.ts";

const SURFACES = [
  // server-side text surfaces
  ["src/app/api/chat/route.ts", "aiDisclaimer("],
  ["src/app/api/translate/route.ts", "aiDisclaimer("],
  ["src/app/api/summaries/route.ts", "ensureDisclaimer("],
  // The sync route delegates to the shared pipeline, which applies the
  // disclaimer (lab-structure.ts below); jobs use the same pipeline.
  ["src/app/api/v1/structure/route.ts", "structureDocumentBytes("],
  ["src/lib/lab-structure.ts", "ensureDisclaimer("],
  ["src/lib/record-chat.ts", "aiDisclaimer("],
  ["src/lib/report-summary.ts", "ensureDisclaimer("],
  ["src/lib/triage.ts", "aiDisclaimer("],
  ["src/lib/doctor-packet.ts", "aiDisclaimer("],
  ["src/lib/voice-vision.ts", "aiDisclaimer("],
  // rendered surfaces
  ["src/components/InformationOnlyNotice.tsx", "AiDisclaimer"],
  ["src/components/voice/LiveCameraVoice.tsx", "AiDisclaimer"],
  ["src/app/(app)/dashboard/chat/page.tsx", "AiDisclaimer"],
  ["src/app/(app)/dashboard/learn/page.tsx", "AiDisclaimer"],
  ["src/app/(app)/dashboard/meds/page.tsx", "AiDisclaimer"],
  ["src/app/(app)/dashboard/reports/page.tsx", "AiDisclaimer"],
  ["src/app/(app)/dashboard/trends/page.tsx", "AiDisclaimer"],
  ["src/app/share/[token]/page.tsx", "AiDisclaimer"],
  ["src/app/accuracy/page.tsx", "AiDisclaimer"],
  ["src/app/lab-tests/page.tsx", "AiDisclaimer"],
  ["src/app/lab-tests/[slug]/page.tsx", "AiDisclaimer"],
  ["src/app/api-docs/page.tsx", "AiDisclaimer"],
  ["src/app/sample/page.tsx", "AiDisclaimer"],
];

test("every disclaimer variant is information-only and never reassuring", () => {
  const reassuring = ["nothing to worry", "you're fine", "don't worry", "probably", "normal"];
  for (const variant of DISCLAIMER_VARIANTS) {
    const copy = aiDisclaimer(variant);
    assert.match(copy, /^For information only/, `${variant}: not an information-only notice`);
    assert.match(copy, /not medical advice/, `${variant}: does not say it is not medical advice`);
    for (const phrase of reassuring) {
      assert.ok(!copy.toLowerCase().includes(phrase), `${variant}: contains "${phrase}"`);
    }
  }
});

test("the server-side guard appends exactly once", () => {
  const notice = aiDisclaimer("summary");
  assert.equal(ensureDisclaimer("", "summary"), notice);
  assert.equal(ensureDisclaimer("A summary.", "summary"), `A summary.\n\n${notice}`);
  const once = ensureDisclaimer("A summary.", "summary");
  assert.equal(ensureDisclaimer(once, "summary"), once, "guarding twice must not duplicate");
  // A case difference is still recognised as present.
  assert.equal(
    ensureDisclaimer(`A summary.\n\n${notice.toUpperCase()}`, "summary"),
    `A summary.\n\n${notice.toUpperCase()}`,
  );
});

test("every surface uses the shared disclaimer instead of a copy-pasted line", () => {
  for (const [file, marker] of SURFACES) {
    assert.ok(existsSync(file), `${file} is listed in SURFACES.md but missing`);
    const source = readFileSync(file, "utf8");
    assert.ok(
      source.includes(marker),
      `${file} does not use the shared disclaimer (expected "${marker}")`,
    );
  }
});

test("the surfaces document points at the shared system", () => {
  const doc = readFileSync("docs/clinical/SURFACES.md", "utf8");
  assert.match(doc, /AiDisclaimer/);
  assert.match(doc, /src\/lib\/disclaimers\.ts/);
});
