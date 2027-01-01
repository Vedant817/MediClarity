// F01 groundwork guard: every collection in the data inventory must
// be classified in the subject inventory, so a new collection cannot
// silently escape the isolation contract.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

test("subject inventory classifies every inventoried collection", () => {
  const inventory = readFileSync("docs/security/DATA_INVENTORY.md", "utf8");
  const subjectDoc = readFileSync("docs/security/SUBJECT_INVENTORY.md", "utf8");

  const collections = new Set([...inventory.matchAll(/^\| ([a-z]+) \|/gm)].map((m) => m[1]));
  collections.delete("Collection");
  assert.ok(collections.size >= 40, "expected the full collection list");

  for (const collection of collections) {
    assert.ok(
      new RegExp(`\\|\\s*\`${collection}\`\\s*\\|`).test(subjectDoc),
      `${collection} is missing from SUBJECT_INVENTORY.md`,
    );
  }
});

test("subject inventory states the deny-by-default and account-wide rules", () => {
  const subjectDoc = readFileSync("docs/security/SUBJECT_INVENTORY.md", "utf8");
  assert.match(subjectDoc, /deny-by-default/);
  assert.match(subjectDoc, /never subject-split/);
  assert.match(subjectDoc, /mixed-scope joins/);
  assert.match(subjectDoc, /Permission matrix/);
});
