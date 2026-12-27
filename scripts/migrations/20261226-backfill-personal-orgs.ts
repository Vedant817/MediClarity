// T7.1 — Idempotent, batched backfill of personal Organizations, owner Memberships,
// and default "self" Profiles for existing users.
//
//   node --experimental-strip-types scripts/migrations/20261226-backfill-personal-orgs.ts [flags]
//
// Flags:
//   --apply            create personal orgs, memberships, and self profiles (default: dry-run)
//   --batch-size <n>   number of records/users per batch (default: 100, max: 1000)
//   --limit <n>        maximum unique users to process (default: unlimited)
//   --allow-non-local  permit a non-localhost database URI
//
// Safety properties:
//   - Dry-run by default: zero MongoDB mutations unless --apply is passed.
//   - Idempotent: keyed on unique `Organization.personalForUserId`, unique
//     `Membership(orgId, userId)`, and `(orgId, ownerUserId, relation="self")` Profile.
//   - Redacted output: prints aggregate counts and redacted DB URI only — never logs
//     user IDs, emails, display names, or PHI.

import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type mongoose from "mongoose";
import type { OrgPlan } from "../../src/models/organization.ts";

export interface BackfillFlags {
  apply: boolean;
  batchSize: number;
  limit: number;
  allowNonLocal: boolean;
}

export interface BackfillReport {
  mode: "dry-run" | "apply";
  database: string;
  batchSize: number;
  uniqueUsersSeen: number;
  orgsExisting: number;
  orgsCreated: number;
  wouldCreateOrgs: number;
  membershipsCreated: number;
  wouldCreateMemberships: number;
  profilesCreated: number;
  wouldCreateProfiles: number;
}

export interface SourceBatchCursorLike {
  find: (query: Record<string, unknown>) => {
    sort: (spec: Record<string, 1 | -1>) => {
      limit: (n: number) => {
        select: (proj: Record<string, 0 | 1>) => {
          lean: () => Promise<Array<Record<string, unknown>>>;
        };
      };
    };
  };
}

export interface BackfillStore {
  findPersonalOrgsByUserIds: (
    userIds: readonly string[],
  ) => Promise<Array<{ _id: unknown; personalForUserId: string }>>;
  upsertPersonalOrg: (seed: {
    kind: "personal";
    name: string;
    region: "IN";
    ownerUserId: string;
    plan: OrgPlan;
    personalForUserId: string;
    settings: { selfHostedOnly: boolean };
  }) => Promise<{ _id: unknown; created: boolean }>;
  findMembershipsByOrgUserPairs: (
    pairs: ReadonlyArray<{ orgId: unknown; userId: string }>,
  ) => Promise<Array<{ orgId: unknown; userId: string }>>;
  upsertOwnerMembership: (seed: {
    orgId: unknown;
    userId: string;
    role: "owner";
    status: "active";
  }) => Promise<{ created: boolean }>;
  findSelfProfilesByOrgUserPairs: (
    pairs: ReadonlyArray<{ orgId: unknown; userId: string }>,
  ) => Promise<Array<{ orgId: unknown; ownerUserId: string }>>;
  upsertSelfProfile: (seed: {
    orgId: unknown;
    ownerUserId: string;
    displayName: string;
    relation: "self";
    isMinor: false;
    parentalConsentConfirmedAt: null;
    authorityConfirmedAt: Date;
  }) => Promise<{ created: boolean }>;
}

export interface BackfillOptions {
  apply?: boolean;
  batchSize?: number;
  limit?: number;
  databaseLabel?: string;
  now?: Date;
  sources: {
    reportModel: SourceBatchCursorLike;
    subscriptionModel: SourceBatchCursorLike;
    userPreferenceModel: SourceBatchCursorLike;
  };
  store: BackfillStore;
}

export function parseBackfillArgs(argv: readonly string[]): BackfillFlags {
  const flags: BackfillFlags = {
    apply: false,
    batchSize: 100,
    limit: 0,
    allowNonLocal: false,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--apply") {
      flags.apply = true;
    } else if (arg === "--allow-non-local") {
      flags.allowNonLocal = true;
    } else if (arg === "--batch-size") {
      const value = Number.parseInt(argv[index + 1] ?? "", 10);
      index += 1;
      if (!Number.isFinite(value) || value <= 0 || value > 1000) {
        throw new Error("--batch-size requires an integer between 1 and 1000");
      }
      flags.batchSize = value;
    } else if (arg === "--limit") {
      const value = Number.parseInt(argv[index + 1] ?? "", 10);
      index += 1;
      if (!Number.isFinite(value) || value <= 0) {
        throw new Error("--limit requires a positive integer");
      }
      flags.limit = value;
    } else {
      throw new Error(`Unknown flag: ${arg}`);
    }
  }
  return flags;
}

export function redactMongoUri(uri: string): string {
  return uri.replace(/\/\/[^@/]+@/, "//***@");
}

function isLocalUri(uri: string): boolean {
  return uri.includes("127.0.0.1") || uri.includes("localhost") || uri.includes("[::1]");
}

export function resolvePersonalOrgPlan(
  subscription: { plan?: unknown; status?: unknown } | null | undefined,
): OrgPlan {
  if (!subscription) return "free";
  const status = typeof subscription.status === "string" ? subscription.status : "";
  if (status !== "active" && status !== "trialing") return "free";
  const plan = subscription.plan;
  if (plan === "pro" || plan === "pro_family" || plan === "lab") {
    return plan;
  }
  return "free";
}

async function scanCollectionUsers(
  model: SourceBatchCursorLike,
  batchSize: number,
  selectFields: Record<string, 0 | 1>,
  onDoc: (doc: Record<string, unknown>) => void,
): Promise<void> {
  let lastId: unknown = null;
  while (true) {
    const query: Record<string, unknown> = lastId !== null ? { _id: { $gt: lastId } } : {};
    const batch = await model
      .find(query)
      .sort({ _id: 1 })
      .limit(batchSize)
      .select(selectFields)
      .lean();
    if (batch.length === 0) break;
    lastId = batch[batch.length - 1]._id;
    for (const doc of batch) {
      onDoc(doc);
    }
  }
}

export async function backfillPersonalOrgs(options: BackfillOptions): Promise<BackfillReport> {
  const apply = options.apply ?? false;
  const batchSize = options.batchSize ?? 100;
  const limit = options.limit ?? 0;
  const now = options.now ?? new Date();

  const userPlans = new Map<string, OrgPlan>();
  const registerUser = (rawUserId: unknown, plan?: OrgPlan): void => {
    if (typeof rawUserId !== "string") return;
    const userId = rawUserId.trim();
    if (!userId) return;
    if (limit > 0 && !userPlans.has(userId) && userPlans.size >= limit) return;
    if (!userPlans.has(userId)) {
      userPlans.set(userId, plan ?? "free");
    } else if (plan && plan !== "free") {
      userPlans.set(userId, plan);
    }
  };

  await scanCollectionUsers(
    options.sources.subscriptionModel,
    batchSize,
    { _id: 1, userId: 1, plan: 1, status: 1 },
    (doc) => registerUser(doc.userId, resolvePersonalOrgPlan(doc)),
  );
  await scanCollectionUsers(options.sources.reportModel, batchSize, { _id: 1, userId: 1 }, (doc) =>
    registerUser(doc.userId),
  );
  await scanCollectionUsers(
    options.sources.userPreferenceModel,
    batchSize,
    { _id: 1, userId: 1 },
    (doc) => registerUser(doc.userId),
  );

  const summary: BackfillReport = {
    mode: apply ? "apply" : "dry-run",
    database: options.databaseLabel ?? "connected",
    batchSize,
    uniqueUsersSeen: userPlans.size,
    orgsExisting: 0,
    orgsCreated: 0,
    wouldCreateOrgs: 0,
    membershipsCreated: 0,
    wouldCreateMemberships: 0,
    profilesCreated: 0,
    wouldCreateProfiles: 0,
  };

  const entries = Array.from(userPlans.entries());
  for (let offset = 0; offset < entries.length; offset += batchSize) {
    const batch = entries.slice(offset, offset + batchSize);
    const batchUserIds = batch.map(([userId]) => userId);

    if (!apply) {
      const existingOrgs = await options.store.findPersonalOrgsByUserIds(batchUserIds);
      const orgByUserId = new Map<string, unknown>();
      for (const org of existingOrgs) {
        orgByUserId.set(org.personalForUserId, org._id);
      }

      const existingOrgPairs = existingOrgs.map((org) => ({
        orgId: org._id,
        userId: org.personalForUserId,
      }));
      const existingMemberships =
        existingOrgPairs.length > 0
          ? await options.store.findMembershipsByOrgUserPairs(existingOrgPairs)
          : [];
      const membershipSet = new Set(
        existingMemberships.map((m) => `${String(m.orgId)}:${m.userId}`),
      );

      const existingProfiles =
        existingOrgPairs.length > 0
          ? await options.store.findSelfProfilesByOrgUserPairs(existingOrgPairs)
          : [];
      const profileSet = new Set(
        existingProfiles.map((p) => `${String(p.orgId)}:${p.ownerUserId}`),
      );

      for (const [userId] of batch) {
        const orgId = orgByUserId.get(userId);
        if (orgId === undefined) {
          summary.wouldCreateOrgs += 1;
          summary.wouldCreateMemberships += 1;
          summary.wouldCreateProfiles += 1;
          continue;
        }
        summary.orgsExisting += 1;
        const pairKey = `${String(orgId)}:${userId}`;
        if (!membershipSet.has(pairKey)) summary.wouldCreateMemberships += 1;
        if (!profileSet.has(pairKey)) summary.wouldCreateProfiles += 1;
      }
      continue;
    }

    for (const [userId, plan] of batch) {
      const orgResult = await options.store.upsertPersonalOrg({
        kind: "personal",
        name: "Personal",
        region: "IN",
        ownerUserId: userId,
        plan,
        personalForUserId: userId,
        settings: { selfHostedOnly: false },
      });
      if (orgResult.created) {
        summary.orgsCreated += 1;
      } else {
        summary.orgsExisting += 1;
      }

      const membershipResult = await options.store.upsertOwnerMembership({
        orgId: orgResult._id,
        userId,
        role: "owner",
        status: "active",
      });
      if (membershipResult.created) {
        summary.membershipsCreated += 1;
      }

      const profileResult = await options.store.upsertSelfProfile({
        orgId: orgResult._id,
        ownerUserId: userId,
        displayName: "Self",
        relation: "self",
        isMinor: false,
        parentalConsentConfirmedAt: null,
        authorityConfirmedAt: now,
      });
      if (profileResult.created) {
        summary.profilesCreated += 1;
      }
    }
  }

  return summary;
}

async function main(): Promise<void> {
  const flags = parseBackfillArgs(process.argv.slice(2));
  const [
    { default: mongooseMod },
    { loadDotEnvIntoProcess },
    { serverEnv },
    { default: connectDB },
  ] = await Promise.all([
    import("mongoose"),
    import("../../src/lib/dotenv.ts"),
    import("../../src/lib/env.ts"),
    import("../../src/lib/db.ts"),
  ]);

  loadDotEnvIntoProcess(join(dirname(fileURLToPath(import.meta.url)), "..", "..", ".env"));

  const uri = serverEnv.MONGO_URI;
  if (!uri) {
    throw new Error("MONGO_URI is not configured");
  }
  if (!isLocalUri(uri) && !flags.allowNonLocal) {
    throw new Error(`Non-localhost database requires --allow-non-local (${redactMongoUri(uri)})`);
  }

  const [
    { default: Report },
    { default: Subscription },
    { default: UserPreference },
    { default: Organization },
    { default: Membership },
    { default: Profile },
  ] = await Promise.all([
    import("../../src/models/report.ts"),
    import("../../src/models/subscription.ts"),
    import("../../src/models/userPreference.ts"),
    import("../../src/models/organization.ts"),
    import("../../src/models/membership.ts"),
    import("../../src/models/profile.ts"),
  ]);

  await connectDB();

  const store: BackfillStore = {
    async findPersonalOrgsByUserIds(userIds) {
      const rows = await Organization.find({ personalForUserId: { $in: [...userIds] } })
        .select({ _id: 1, personalForUserId: 1 })
        .lean<Array<{ _id: mongoose.Types.ObjectId; personalForUserId?: string }>>();
      return rows.flatMap((row) =>
        typeof row.personalForUserId === "string"
          ? [{ _id: row._id, personalForUserId: row.personalForUserId }]
          : [],
      );
    },
    async upsertPersonalOrg(seed) {
      const res = await Organization.updateOne(
        { personalForUserId: seed.personalForUserId },
        { $setOnInsert: seed },
        { upsert: true },
      );
      const doc = await Organization.findOne({ personalForUserId: seed.personalForUserId })
        .select({ _id: 1 })
        .lean();
      if (!doc) {
        throw new Error("Failed to read personal organization after upsert");
      }
      return { _id: doc._id, created: res.upsertedCount > 0 };
    },
    async findMembershipsByOrgUserPairs(pairs) {
      if (pairs.length === 0) return [];
      return Membership.find({
        $or: pairs.map((p) => ({
          orgId: p.orgId as mongoose.Types.ObjectId,
          userId: p.userId,
        })),
      })
        .select({ orgId: 1, userId: 1 })
        .lean<Array<{ orgId: unknown; userId: string }>>();
    },
    async upsertOwnerMembership(seed) {
      const res = await Membership.updateOne(
        { orgId: seed.orgId as mongoose.Types.ObjectId, userId: seed.userId },
        { $setOnInsert: seed },
        { upsert: true },
      );
      return { created: res.upsertedCount > 0 };
    },
    async findSelfProfilesByOrgUserPairs(pairs) {
      if (pairs.length === 0) return [];
      return Profile.find({
        $or: pairs.map((p) => ({
          orgId: p.orgId as mongoose.Types.ObjectId,
          ownerUserId: p.userId,
          relation: "self",
        })),
      })
        .select({ orgId: 1, ownerUserId: 1 })
        .lean<Array<{ orgId: unknown; ownerUserId: string }>>();
    },
    async upsertSelfProfile(seed) {
      const res = await Profile.updateOne(
        {
          orgId: seed.orgId as mongoose.Types.ObjectId,
          ownerUserId: seed.ownerUserId,
          relation: "self",
        },
        { $setOnInsert: seed },
        { upsert: true },
      );
      return { created: res.upsertedCount > 0 };
    },
  };

  try {
    const report = await backfillPersonalOrgs({
      apply: flags.apply,
      batchSize: flags.batchSize,
      limit: flags.limit,
      databaseLabel: redactMongoUri(uri),
      sources: {
        reportModel: Report as unknown as SourceBatchCursorLike,
        subscriptionModel: Subscription as unknown as SourceBatchCursorLike,
        userPreferenceModel: UserPreference as unknown as SourceBatchCursorLike,
      },
      store,
    });
    console.log(JSON.stringify(report, null, 2));
  } finally {
    await mongooseMod.connection.close();
  }
}

const isMain =
  Boolean(process.argv[1]) &&
  resolve(fileURLToPath(import.meta.url)).toLowerCase() === resolve(process.argv[1]).toLowerCase();

if (isMain) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : "Personal org backfill failed");
    process.exitCode = 1;
  });
}
