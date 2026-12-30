import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { suggestOrgans } from "../src/lib/anatomy/organ-keywords.ts";
import { partsFor, reportPart, RIGHT_KIDNEY_PARTS } from "../src/lib/anatomy/parts.ts";
import { ORGAN_IDS } from "../src/lib/anatomy/types.ts";

for (const [phrase, organ, label] of [
  ["Gastric mucosa", "stomach", "Stomach lining"],
  ["lining of the stomach", "stomach", "Stomach lining"],
  ["frontal sinus", "nose-sinus", "Frontal sinus"],
  ["sphenoidal sinus", "nose-sinus", "Sphenoid sinus"],
  ["ethmoid air cells", "nose-sinus", "Ethmoid air cells"],
  ["nasal mucosa", "nose-sinus", "Nasal lining"],
  ["nasal septal cartilage", "nose-sinus", "Septal cartilage"],
  ["left ventricle", "heart", "Left ventricle"],
  ["Right cardiac atrium", "heart", "Right atrium"],
  ["Aortic valve", "heart", "Aortic valve"],
  ["left lobe of liver", "liver", "Left lobe"],
  ["right hepatic lobe", "liver", "Right lobe"],
  ["pancreatic tail", "pancreas", "Tail"],
  ["head of the pancreas", "pancreas", "Head"],
  ["cortex of the left kidney", "kidney", "Left kidney cortex"],
  ["descending colon", "intestine", "Descending colon"],
  ["bladder dome", "bladder", "Dome"],
  ["splenic hilum", "spleen", "Hilum"],
  ["renal surface of the spleen", "spleen", "Renal surface"],
  ["gastric surface of spleen", "spleen", "Gastric surface"],
  ["bladder base", "bladder", "Base"],
  ["trigone of the urinary bladder", "bladder", "Trigone"],
  ["left renal capsule", "kidney", "Left kidney capsule"],
  ["hilum of the left kidney", "kidney", "Left kidney hilum"],
  ["caecum", "intestine", "Cecum"],
  ["rectum", "intestine", "Rectum"],
  ["ascending colon", "intestine", "Ascending colon"],
  ["transverse colon", "intestine", "Transverse colon"],
  ["sigmoid colon", "intestine", "Sigmoid colon"],
  ["pancreas: neck", "pancreas", "Neck"],
  ["body of pancreas", "pancreas", "Body"],
  ["caudate lobe of the liver", "liver", "Caudate lobe"],
  ["Liver: right lobe", "liver", "Right lobe"],
  ["left atrium", "heart", "Left atrium"],
  ["right ventricle", "heart", "Right ventricle"],
  ["mitral valve", "heart", "Mitral valve"],
  ["pulmonary valve", "heart", "Pulmonary valve"],
  ["tricuspid valve", "heart", "Tricuspid valve"],
])
  test("explicit wording selects " + phrase, () => {
    const [s] = suggestOrgans([], phrase);
    assert.equal(s.organId, organ);
    assert.equal(reportPart(s)?.label, label);
    assert.deepEqual(s.evidence, ['Text: "' + phrase + '"']);
    assert.equal(reportPart({ ...s, evidence: ["Lab: Creatinine (high)"] }), undefined);
    assert.equal(reportPart({ ...s, evidence: [] }), undefined);
    assert.equal(reportPart({ ...s, laterality: "central" }), undefined);
    assert.equal(reportPart({ ...s, subRegion: "constructor" }), undefined);
  });

test("every part exists in the shipped GLB, and is owned by exactly one control", () => {
  let count = 0;
  let verified = 0;
  for (const organ of ORGAN_IDS) {
    const parts = partsFor(organ);
    if (!parts.length) continue;
    count += parts.length;
    const review = ["thyroid", "stomach", "nose-sinus", "right-kidney"].includes(organ);
    const path = (review ? "output/atlas-review/" : "public/models/") + organ + ".glb";
    if (review && !existsSync(path)) continue;
    const glb = readFileSync(path);
    const json = JSON.parse(glb.toString("utf8", 20, 20 + glb.readUInt32LE(12)));
    const used = new Set();
    for (const part of parts) {
      verified++;
      for (const name of part.nodes) {
        const nodes = json.nodes.filter((node) => node.name === name && node.mesh !== undefined);
        assert.equal(nodes.length, 1, name);
        assert.ok(json.meshes[nodes[0].mesh].primitives.length, name);
        assert.ok(!used.has(name), name);
        used.add(name);
      }
    }
  }
  assert.equal(count, 45);
  assert.ok(verified >= 30);
});

test("abbreviated sides and coordinated terms never light a combined or single sinus", () => {
  for (const text of [
    "R frontal sinus",
    "Rt. ethmoid air cells",
    "L ethmoid air cells",
    "Lt. frontal sinus",
    "Frontal & sphenoid sinuses",
    "Frontal-sphenoid sinuses",
    "Fronto-ethmoidal sinuses",
    "frontal/sphenoid sinuses",
    "Frontal/ethmoid sinuses",
    "Sphenoid, frontal sinuses",
    "R.\nfrontal sinus",
    "frontal + ethmoidal sinuses",
  ]) {
    const [s] = suggestOrgans([], text);
    assert.equal(s?.organId, "nose-sinus", text);
    assert.equal(s.subRegion, null, text);
  }
});

test("negation, displaced tissue and parathyroid results cannot activate the new models", () => {
  for (const text of [
    "No Rt. frontal sinus abnormality",
    "No L. ethmoid air cells seen",
    "Frontal sinus nahi dikha",
    "Frontal sinus नहीं दिखा",
    "Non-gastric mucosa",
    "Non-nasal mucosa",
    "Heterotopic gastric mucosa in the duodenum",
    "Ectopic gastric mucosa in Meckel diverticulum",
    "Gastric mucosa in the esophagus",
    "Extra-gastric mucosa",
  ])
    assert.deepEqual(suggestOrgans([], text), [], text);
  assert.deepEqual(suggestOrgans([{ test: "Parathyroid hormone (PTH)", flag: "high" }], ""), []);
  assert.equal(
    suggestOrgans([{ test: "Thyroid stimulating hormone", flag: "high" }], "")[0]?.organId,
    "thyroid",
  );
});
test("negated sides cannot attach to a lab cue or override coordinated chambers", () => {
  for (const text of ["No right kidney stone.", "Right kidney normal."]) {
    const [s] = suggestOrgans([{ test: "Creatinine", flag: "high" }], text);
    assert.equal(s.laterality, "unknown");
  }
  assert.equal(suggestOrgans([], "Left ventricle and atrium")[0].subRegion, null);
});

test("preserve context over line breaks, conflicting sides, and anatomical homonyms", () => {
  for (const phrase of [
    "Gall bladder dome thickened",
    "Gall-bladder base",
    "No evidence of\nleft ventricle dilation",
    "Family history:\nMitral valve prolapse",
    "Sinus of Valsalva",
    "No evidence of 2.5 mm pancreatic tail lesion",
  ])
    assert.deepEqual(suggestOrgans([], phrase), [], phrase);
  assert.deepEqual(
    suggestOrgans([], "MRI brain. Left ventricle enlarged.").map((s) => s.organId),
    ["brain"],
  );
  assert.deepEqual(
    suggestOrgans([], "Renal sinus cyst").map((s) => s.organId),
    ["kidney"],
  );
  for (const text of [
    "Mitral and aortic valve",
    "Pancreatic body, tail",
    "Left renal cortex. Right renal cortex.",
  ]) {
    assert.equal(suggestOrgans([], text)[0].subRegion, null, text);
  }
  assert.equal(suggestOrgans([], "Right kidney cortex")[0].laterality, "right");
  assert.deepEqual(suggestOrgans([], "Left ventricle." + "a".repeat(100000)), []);
});

test("general cues, unsupported sides and conflicting parts never place a highlight", () => {
  for (const text of [
    "liver",
    "headache",
    "kidney stone",
    "lungs",
    "heart",
    "left and right ventricle",
    "left ventricle. Right ventricle.",
    "body and tail of pancreas",
    "pancreatic head. Pancreatic tail.",
    "left renal cortex. No left renal cortex abnormality.",
    "both left and right hepatic lobes",
  ]) {
    const results = suggestOrgans([], text);
    for (const s of results) assert.equal(s.subRegion, null, text);
  }
  const out = suggestOrgans(
    [{ test: "Creatinine", flag: "high" }],
    "No left kidney cortex lesion.",
  );
  assert.equal(out[0].subRegion, null);
  assert.deepEqual(out[0].evidence, ["Lab: Creatinine (high)"]);
});

test("negation, uncertainty, history and wrong-organ phrases do not create suggestions", () => {
  for (const text of [
    "No kidney stones",
    "Family history of liver disease",
    "Possible pancreatic tail mass",
    "Left ventricle normal",
    "Right hepatic lobe?",
    "No evidence of a sigmoid colon mass",
    "sinus rhythm",
    "small intestine",
    "gall bladder",
    "No headaches",
    "rule out pneumonia",
  ])
    assert.deepEqual(suggestOrgans([], text), [], text);
});

test("unrelated negations stay local and multiple organs keep independent evidence", () => {
  const results = suggestOrgans([], "No kidney stone. Left ventricle.\nTail of pancreas. Liver.");
  assert.deepEqual(
    results.map((s) => [s.organId, s.subRegion]),
    [
      ["heart", "left-ventricle"],
      ["pancreas", "tail"],
      ["liver", null],
    ],
  );
});

test("overview only for unsegmented, sided, mixed or lab-only atlas topics", () => {
  for (const [line, id] of [
    ["Left thyroid lobe", "thyroid"],
    ["thyroid gland", "thyroid"],
    ["Gastric antrum", "stomach"],
    ["maxillary sinus", "nose-sinus"],
    ["right frontal sinus", "nose-sinus"],
    ["frontal and sphenoid sinuses", "nose-sinus"],
    ["anterior ethmoid air cells", "nose-sinus"],
  ]) {
    const [s] = suggestOrgans([], line);
    assert.equal(s?.organId, id, line);
    assert.equal(s.subRegion, null, line);
  }
  for (const text of [
    "Thyroid cartilage",
    "Sinus rhythm",
    "sigmoid sinus",
    "Dural venous sinuses",
    "No gastric mucosa changes",
    "Family history of frontal sinus surgery",
  ])
    assert.deepEqual(suggestOrgans([], text), [], text);
  const [lab] = suggestOrgans([{ test: "TSH", flag: "high" }], "");
  assert.equal(lab.organId, "thyroid");
  assert.equal(lab.subRegion, null);
  assert.equal(
    reportPart({ ...lab, subRegion: "thyroid-gland", evidence: ['Text: "Thyroid gland"'] }),
    undefined,
  );
  for (const s of suggestOrgans([], "Gastric mucosa. Frontal sinus.", false))
    assert.equal(s.subRegion, null);
});

test("right kidney resolves to its own organ; both, unknown, conflicting and negated stay conservative", () => {
  for (const [text, subRegion, label] of [
    ["Right kidney cortex", "right-kidney-cortex", "Right kidney cortex"],
    ["right renal capsule", "right-kidney-capsule", "Right kidney capsule"],
    ["hilum of the right kidney", "right-kidney-hilum", "Right kidney hilum"],
    ["cortex of the right kidney", "right-kidney-cortex", "Right kidney cortex"],
  ]) {
    const results = suggestOrgans([], text);
    assert.deepEqual(
      results.map((s) => s.organId),
      ["right-kidney"],
      text,
    );
    const [s] = results;
    assert.equal(s.laterality, "right", text);
    assert.equal(s.subRegion, subRegion, text);
    assert.equal(reportPart(s)?.label, label, text);
  }
  // Wording not bound to a named part stays on the unsided kidney organ.
  const onRight = suggestOrgans([], "kidney cortex on the right");
  assert.equal(onRight[0]?.organId, "kidney");
  assert.equal(onRight[0].laterality, "right");
  assert.equal(onRight[0].subRegion, null);
  for (const text of [
    "Both kidneys",
    "bilateral renal cortex",
    "left and right kidney cortex",
    "Left renal cortex. Right renal cortex.",
    "kidney cortex",
    "renal capsule",
  ]) {
    const results = suggestOrgans([], text);
    for (const s of results) assert.equal(s.subRegion, null, text);
    const [s] = results;
    assert.equal(s?.organId, "kidney", text);
    assert.equal(s.laterality, "unknown", text);
    assert.equal(s.subRegion, null, text);
  }
  for (const text of [
    "No right kidney cortex lesion.",
    "No right renal capsule abnormality.",
    "Right kidney hilum normal.",
  ])
    assert.deepEqual(suggestOrgans([], text), [], text);
  const negatedLab = suggestOrgans(
    [{ test: "Creatinine", flag: "high" }],
    "No right kidney cortex lesion.",
  );
  assert.equal(negatedLab[0].laterality, "unknown");
  assert.equal(negatedLab[0].subRegion, null);
  assert.deepEqual(negatedLab[0].evidence, ["Lab: Creatinine (high)"]);
});

test("right kidney parts are the right-kidney catalog, verified against its local file", () => {
  assert.deepEqual(
    RIGHT_KIDNEY_PARTS.map((item) => [item.label, item.side]),
    [
      ["Right kidney cortex", "right"],
      ["Right kidney capsule", "right"],
      ["Right kidney hilum", "right"],
    ],
  );
  const shipped = partsFor("kidney");
  assert.equal(shipped.length, 3);
  assert.ok(shipped.every((item) => item.side === "left"));
  assert.equal(partsFor("right-kidney"), RIGHT_KIDNEY_PARTS);
  const path = "output/atlas-review/right-kidney.glb";
  if (existsSync(path)) {
    const glb = readFileSync(path);
    assert.equal(glb.subarray(0, 4).toString("ascii"), "glTF");
    const json = JSON.parse(glb.toString("utf8", 20, 20 + glb.readUInt32LE(12)));
    for (const item of RIGHT_KIDNEY_PARTS) {
      for (const name of item.nodes) {
        const nodes = json.nodes.filter((node) => node.name === name && node.mesh !== undefined);
        assert.equal(nodes.length, 1, name);
        assert.ok(json.meshes[nodes[0].mesh].primitives.length, name);
      }
    }
  }
  const suggestion = {
    organId: "right-kidney",
    subRegion: "right-kidney-cortex",
    laterality: "right",
    evidence: ['Text: "Right kidney cortex"'],
  };
  assert.equal(reportPart(suggestion)?.label, "Right kidney cortex");
  assert.equal(reportPart({ ...suggestion, laterality: "left" }), undefined);
  assert.equal(reportPart({ ...suggestion, laterality: "unknown" }), undefined);
  assert.equal(reportPart({ ...suggestion, evidence: ["Lab: Creatinine (high)"] }), undefined);
  // Organ identity must match too: a right part never resolves under the
  // left kidney organ, and a left part never under right-kidney.
  assert.equal(reportPart({ ...suggestion, organId: "kidney" }), undefined);
  assert.equal(
    reportPart({
      organId: "kidney",
      subRegion: "left-kidney-cortex",
      laterality: "left",
      evidence: ['Text: "Left kidney cortex"'],
    })?.label,
    "Left kidney cortex",
  );
  assert.equal(
    reportPart({
      organId: "right-kidney",
      subRegion: "left-kidney-cortex",
      laterality: "left",
      evidence: ['Text: "Left kidney cortex"'],
    }),
    undefined,
  );
});

test("distinguish scan technique from negation and para-thyroid from thyroid", () => {
  assert.equal(
    suggestOrgans([], "Non-contrast CT shows frontal sinus thickening")[0]?.subRegion,
    "frontal-sinus",
  );
  for (const test of [
    "Para-thyroid hormone (PTH)",
    "Para thyroid hormone",
    "Para‑thyroid hormone",
  ]) {
    assert.deepEqual(suggestOrgans([{ test, flag: "high" }], ""), []);
    assert.deepEqual(suggestOrgans([], test), []);
  }
});
