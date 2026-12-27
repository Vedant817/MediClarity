// T2.3 — KeyRing persistence interface, in-memory store, and Mongoose adapter.
//
// Only KMS-wrapped DEKs are ever persisted. Rotation inserts the new active
// version FIRST and retires older versions (`dekVersion < newVersion`) second,
// so standalone MongoDB (no multi-document transactions) never observes a
// tenant with zero active keys during rotation.

import KeyRingModel from "../../models/keyRing.ts";
import type { IKeyRing } from "../../models/keyRing.ts";
import { CryptoError, assertNonEmptyIdentifier, assertPositiveSafeInt } from "./types.ts";
import type { KeyRingEntry, KeyRingStore } from "./types.ts";

function cloneEntry(entry: KeyRingEntry): KeyRingEntry {
  return {
    tenantId: entry.tenantId,
    dekVersion: entry.dekVersion,
    kekId: entry.kekId,
    wrappedDek: entry.wrappedDek,
    algorithm: entry.algorithm,
    status: entry.status,
    createdAt: new Date(entry.createdAt.getTime()),
    rotatedAt: entry.rotatedAt ? new Date(entry.rotatedAt.getTime()) : null,
  };
}

/** Deterministic in-memory KeyRingStore for unit tests and local tooling. */
export class InMemoryKeyRingStore implements KeyRingStore {
  private readonly tenants = new Map<string, Map<number, KeyRingEntry>>();

  async getActive(tenantId: string): Promise<KeyRingEntry | null> {
    assertNonEmptyIdentifier(tenantId, "tenantId");
    const versions = this.tenants.get(tenantId);
    if (!versions) return null;
    let best: KeyRingEntry | null = null;
    for (const entry of versions.values()) {
      if (entry.status !== "active") continue;
      if (!best || entry.dekVersion > best.dekVersion) best = entry;
    }
    return best ? cloneEntry(best) : null;
  }

  async getVersion(tenantId: string, dekVersion: number): Promise<KeyRingEntry | null> {
    assertNonEmptyIdentifier(tenantId, "tenantId");
    assertPositiveSafeInt(dekVersion, "dekVersion");
    const entry = this.tenants.get(tenantId)?.get(dekVersion);
    return entry ? cloneEntry(entry) : null;
  }

  async insertActiveVersion(
    input: Omit<KeyRingEntry, "status" | "rotatedAt">,
  ): Promise<KeyRingEntry> {
    assertNonEmptyIdentifier(input.tenantId, "tenantId");
    assertPositiveSafeInt(input.dekVersion, "dekVersion");
    assertNonEmptyIdentifier(input.kekId, "kekId");
    assertNonEmptyIdentifier(input.wrappedDek, "wrappedDek");

    let versions = this.tenants.get(input.tenantId);
    if (!versions) {
      versions = new Map<number, KeyRingEntry>();
      this.tenants.set(input.tenantId, versions);
    }
    if (versions.has(input.dekVersion)) {
      throw new CryptoError(
        "VERSION_CONFLICT",
        "A KeyRing entry for this tenant and dekVersion already exists",
      );
    }

    const created: KeyRingEntry = {
      tenantId: input.tenantId,
      dekVersion: input.dekVersion,
      kekId: input.kekId,
      wrappedDek: input.wrappedDek,
      algorithm: input.algorithm,
      status: "active",
      createdAt: new Date(input.createdAt.getTime()),
      rotatedAt: null,
    };
    versions.set(input.dekVersion, created);

    for (const existing of versions.values()) {
      if (existing.dekVersion < input.dekVersion && existing.status === "active") {
        existing.status = "retired";
        existing.rotatedAt = new Date(input.createdAt.getTime());
      }
    }
    return cloneEntry(created);
  }

  async deleteTenant(tenantId: string): Promise<number> {
    assertNonEmptyIdentifier(tenantId, "tenantId");
    const versions = this.tenants.get(tenantId);
    if (!versions) return 0;
    const count = versions.size;
    versions.clear();
    this.tenants.delete(tenantId);
    return count;
  }

  async listTenant(tenantId: string): Promise<KeyRingEntry[]> {
    assertNonEmptyIdentifier(tenantId, "tenantId");
    const versions = this.tenants.get(tenantId);
    if (!versions) return [];
    return [...versions.values()].sort((a, b) => b.dekVersion - a.dekVersion).map(cloneEntry);
  }
}

type KeyRingDoc = Pick<
  IKeyRing,
  | "tenantId"
  | "dekVersion"
  | "kekId"
  | "wrappedDek"
  | "algorithm"
  | "status"
  | "createdAt"
  | "rotatedAt"
>;

interface ChainableQuery<T> {
  sort(spec: Record<string, 1 | -1>): ChainableQuery<T>;
  lean(): Promise<T>;
}

/** Minimal Mongoose model subset so unit tests can inject a stub store. */
export interface KeyRingModelLike {
  findOne(filter: Record<string, unknown>): ChainableQuery<KeyRingDoc | null>;
  find(filter: Record<string, unknown>): ChainableQuery<KeyRingDoc[]>;
  create(doc: Record<string, unknown>): Promise<KeyRingDoc>;
  updateMany(
    filter: Record<string, unknown>,
    update: Record<string, unknown>,
  ): Promise<{ modifiedCount?: number }>;
  deleteMany(filter: Record<string, unknown>): Promise<{ deletedCount?: number }>;
}

function toEntry(doc: KeyRingDoc): KeyRingEntry {
  return {
    tenantId: doc.tenantId,
    dekVersion: doc.dekVersion,
    kekId: doc.kekId,
    wrappedDek: doc.wrappedDek,
    algorithm: doc.algorithm,
    status: doc.status,
    createdAt:
      doc.createdAt instanceof Date ? new Date(doc.createdAt.getTime()) : new Date(doc.createdAt),
    rotatedAt: doc.rotatedAt
      ? doc.rotatedAt instanceof Date
        ? new Date(doc.rotatedAt.getTime())
        : new Date(doc.rotatedAt)
      : null,
  };
}

function isDuplicateKeyError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === 11000
  );
}

/** Mongoose-backed KeyRingStore targeting the `keyrings` collection. */
export class MongoKeyRingStore implements KeyRingStore {
  private readonly model: KeyRingModelLike;

  constructor(model?: KeyRingModelLike) {
    this.model = model ?? (KeyRingModel as unknown as KeyRingModelLike);
  }

  async getActive(tenantId: string): Promise<KeyRingEntry | null> {
    assertNonEmptyIdentifier(tenantId, "tenantId");
    const doc = await this.model
      .findOne({ tenantId, status: "active" })
      .sort({ dekVersion: -1 })
      .lean();
    return doc ? toEntry(doc) : null;
  }

  async getVersion(tenantId: string, dekVersion: number): Promise<KeyRingEntry | null> {
    assertNonEmptyIdentifier(tenantId, "tenantId");
    assertPositiveSafeInt(dekVersion, "dekVersion");
    const doc = await this.model.findOne({ tenantId, dekVersion }).sort({ dekVersion: -1 }).lean();
    return doc ? toEntry(doc) : null;
  }

  async insertActiveVersion(
    input: Omit<KeyRingEntry, "status" | "rotatedAt">,
  ): Promise<KeyRingEntry> {
    assertNonEmptyIdentifier(input.tenantId, "tenantId");
    assertPositiveSafeInt(input.dekVersion, "dekVersion");
    assertNonEmptyIdentifier(input.kekId, "kekId");
    assertNonEmptyIdentifier(input.wrappedDek, "wrappedDek");

    let created: KeyRingDoc;
    try {
      created = await this.model.create({
        tenantId: input.tenantId,
        dekVersion: input.dekVersion,
        kekId: input.kekId,
        wrappedDek: input.wrappedDek,
        algorithm: input.algorithm,
        status: "active",
        createdAt: input.createdAt,
        rotatedAt: null,
      });
    } catch (error) {
      if (isDuplicateKeyError(error)) {
        throw new CryptoError(
          "VERSION_CONFLICT",
          "A KeyRing entry for this tenant and dekVersion already exists",
        );
      }
      throw error;
    }

    await this.model.updateMany(
      {
        tenantId: input.tenantId,
        dekVersion: { $lt: input.dekVersion },
        status: "active",
      },
      {
        $set: { status: "retired", rotatedAt: input.createdAt },
      },
    );

    return toEntry(created);
  }

  async deleteTenant(tenantId: string): Promise<number> {
    assertNonEmptyIdentifier(tenantId, "tenantId");
    const result = await this.model.deleteMany({ tenantId });
    return result.deletedCount ?? 0;
  }

  async listTenant(tenantId: string): Promise<KeyRingEntry[]> {
    assertNonEmptyIdentifier(tenantId, "tenantId");
    const docs = await this.model.find({ tenantId }).sort({ dekVersion: -1 }).lean();
    return docs.map(toEntry);
  }
}
