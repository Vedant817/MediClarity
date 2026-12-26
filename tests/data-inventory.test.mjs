import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { register } from "node:module";
import test from "node:test";
import mongoose from "mongoose";

register("../scripts/account/alias-only.mjs", import.meta.url);

function schemaPaths(schema, prefix = "") {
  const paths = [];
  schema.eachPath((name, type) => {
    const path = prefix + name;
    paths.push(path);
    if (type.schema) paths.push(...schemaPaths(type.schema, path + "."));
  });
  return paths;
}

test("data inventory covers every registered collection and nested schema path exactly once", async (t) => {
  const directory = new URL("../src/models/", import.meta.url);
  for (const file of readdirSync(directory).filter((name) => name.endsWith(".ts"))) {
    await import(new URL(file, directory));
  }
  const expected = [];
  for (const model of Object.values(mongoose.models)) {
    for (const path of schemaPaths(model.schema)) {
      expected.push(model.collection.name + "." + path);
    }
  }
  assert.ok(expected.length > 0);
  const doc = readFileSync(new URL("../docs/security/DATA_INVENTORY.md", import.meta.url), "utf8");
  const actual = [];
  for (const line of doc.split(/\r?\n/)) {
    if (!line.startsWith("|")) continue;
    const cells = line
      .slice(1, -1)
      .split("|")
      .map((cell) => cell.trim());
    if (cells[0] === "Collection" || /^-+$/.test(cells[0])) continue;
    assert.equal(cells.length, 6, line);
    const [collection, fields, classification, encryption, retention, erasure] = cells;
    assert.match(classification, /^(PHI|PII|Operational)$/);
    assert.match(encryption, /^(Plain|Digest|Mixed)$/);
    assert.ok(retention && erasure, line);
    for (const field of fields.split(/,\s*/)) actual.push(collection + "." + field);
  }
  assert.deepEqual(actual.sort(), expected.sort());
  t.diagnostic(expected.length + " paths across " + mongoose.modelNames().length + " models");
});
