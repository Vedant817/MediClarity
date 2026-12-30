// Automated backups + restore drill primitives (Goal 7/7): dump every
// Mongo collection to gzipped JSON with a sha256 manifest, and restore
// from such a dump. Object storage bytes are NOT part of this backup
// (storage provider versioning/retention owns those); DB restore brings
// back records, storage objects must be restored by the provider path.
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { gzipSync, gunzipSync } from "node:zlib";
import mongoose from "mongoose";
import connectDB from "./db.ts";

export type BackupManifest = {
  createdAt: string;
  collections: Record<string, { count: number; file: string; sha256: string }>;
};

function requireDb() {
  const db = mongoose.connection.db;
  if (!db) throw new Error("database not connected");
  return db;
}

export async function backupDatabase(dir: string): Promise<BackupManifest> {
  await connectDB();
  const db = requireDb();
  await mkdir(dir, { recursive: true });
  const collections = await db.listCollections({}, { nameOnly: true }).toArray();
  const manifest: BackupManifest = { createdAt: new Date().toISOString(), collections: {} };
  for (const { name } of collections.sort((a, b) => a.name.localeCompare(b.name))) {
    const docs = await db.collection(name).find({}).toArray();
    const payload = gzipSync(Buffer.from(JSON.stringify(docs), "utf8"));
    const file = `${name}.json.gz`;
    await writeFile(join(dir, file), payload);
    manifest.collections[name] = {
      count: docs.length,
      file,
      sha256: createHash("sha256").update(payload).digest("hex"),
    };
  }
  await writeFile(join(dir, "manifest.json"), JSON.stringify(manifest, null, 2));
  return manifest;
}

export async function restoreDatabase(
  dir: string,
  opts: { confirm: string },
): Promise<{ restored: Record<string, number> }> {
  if (opts.confirm !== "RESTORE") {
    throw new Error("restore requires confirm=RESTORE");
  }
  await connectDB();
  const db = requireDb();
  const manifest = JSON.parse(await readFile(join(dir, "manifest.json"), "utf8")) as BackupManifest;
  const restored: Record<string, number> = {};
  for (const [name, meta] of Object.entries(manifest.collections)) {
    const compressed = await readFile(join(dir, meta.file));
    const digest = createHash("sha256").update(compressed).digest("hex");
    if (digest !== meta.sha256) {
      throw new Error(
        `backup checksum mismatch for ${name} (expected ${meta.sha256}, got ${digest})`,
      );
    }
    const payload = gunzipSync(compressed);
    const docs = JSON.parse(payload.toString("utf8")) as Record<string, unknown>[];
    const collection = db.collection(name);
    await collection.deleteMany({});
    if (docs.length > 0) {
      const restoredDocs = docs.map((doc) => {
        const { _id, ...rest } = doc;
        return _id ? { ...rest, _id: new mongoose.Types.ObjectId(String(_id)) } : rest;
      });
      await collection.insertMany(restoredDocs);
    }
    restored[name] = docs.length;
  }
  return { restored };
}
