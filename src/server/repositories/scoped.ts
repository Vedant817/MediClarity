// T2.2: tenant-scoped Mongoose repository wrapper.
// Guarantees every query, write, update, delete, and aggregation is pinned to
// the server-derived TenantContext owner field (N6). Callers can never widen
// scope by passing an alternate userId, $ne, or $where.
import type {
  Aggregate,
  HydratedDocument,
  Model,
  PipelineStage,
  Query,
  QueryOptions,
  UpdateQuery,
} from "mongoose";
import {
  assertTenantContext,
  withTenantFilter,
  withTenantOwner,
  type TenantContext,
} from "./context.ts";

export type FieldTransform = {
  /** Transform a document before writing to MongoDB (e.g., encrypt PHI). */
  beforeWrite?: (
    ctx: TenantContext,
    doc: Record<string, unknown>,
  ) => Promise<Record<string, unknown>> | Record<string, unknown>;
  /** Transform a document after reading from MongoDB (e.g., decrypt PHI). */
  afterRead?: (
    ctx: TenantContext,
    doc: Record<string, unknown>,
  ) => Promise<Record<string, unknown>> | Record<string, unknown>;
};

export interface ScopedCollection<T> {
  readonly ownerField: string;
  find(filter?: Record<string, unknown>): ReturnType<Model<T>["find"]>;
  findOne(filter?: Record<string, unknown>): ReturnType<Model<T>["findOne"]>;
  findById(id: unknown): ReturnType<Model<T>["findOne"]>;
  countDocuments(filter?: Record<string, unknown>): ReturnType<Model<T>["countDocuments"]>;
  exists(filter?: Record<string, unknown>): ReturnType<Model<T>["exists"]>;
  distinct(field: string, filter?: Record<string, unknown>): ReturnType<Model<T>["distinct"]>;
  create(doc: Record<string, unknown>): Promise<HydratedDocument<T>>;
  insertMany(
    docs: Array<Record<string, unknown>>,
    options?: Record<string, unknown>,
  ): Promise<Array<HydratedDocument<T>>>;
  updateOne(
    filter: Record<string, unknown>,
    update: UpdateQuery<T>,
    options?: Record<string, unknown>,
  ): ReturnType<Model<T>["updateOne"]>;
  updateMany(
    filter: Record<string, unknown>,
    update: UpdateQuery<T>,
    options?: Record<string, unknown>,
  ): ReturnType<Model<T>["updateMany"]>;
  findOneAndUpdate(
    filter: Record<string, unknown>,
    update: UpdateQuery<T>,
    options: QueryOptions<T> & { upsert: true },
  ): Query<HydratedDocument<T>, HydratedDocument<T>>;
  findOneAndUpdate(
    filter: Record<string, unknown>,
    update: UpdateQuery<T>,
    options?: QueryOptions<T>,
  ): Query<HydratedDocument<T> | null, HydratedDocument<T>>;
  findOneAndDelete(
    filter: Record<string, unknown>,
    options?: QueryOptions<T>,
  ): Query<HydratedDocument<T> | null, HydratedDocument<T>>;
  deleteOne(filter?: Record<string, unknown>): ReturnType<Model<T>["deleteOne"]>;
  deleteMany(filter?: Record<string, unknown>): ReturnType<Model<T>["deleteMany"]>;
  aggregate<R = unknown>(pipeline: PipelineStage[]): Aggregate<R[]>;
}

const UPDATE_OPERATORS = [
  "$set",
  "$setOnInsert",
  "$unset",
  "$inc",
  "$mul",
  "$min",
  "$max",
  "$push",
  "$addToSet",
  "$pop",
  "$pull",
  "$pullAll",
  "$bit",
  "$currentDate",
] as const;

const FORBIDDEN_AGG_STAGES = new Set(["$lookup", "$graphLookup", "$unionWith", "$out", "$merge"]);

function isOwnerPath(path: unknown, ownerField: string): boolean {
  return typeof path === "string" && (path === ownerField || path.startsWith(`${ownerField}.`));
}

function assertSafePipeline(pipeline: PipelineStage[]): void {
  for (const stage of pipeline) {
    if (!stage || typeof stage !== "object") continue;
    const record = stage as unknown as Record<string, unknown>;
    for (const key of Object.keys(record)) {
      if (FORBIDDEN_AGG_STAGES.has(key)) {
        throw new Error(`Disallowed aggregation stage "${key}" in tenant repository`);
      }
      if (key === "$facet" && record[key] && typeof record[key] === "object") {
        for (const sub of Object.values(record[key] as Record<string, unknown>)) {
          if (Array.isArray(sub)) assertSafePipeline(sub as PipelineStage[]);
        }
      }
    }
  }
}

/**
 * Reject pipeline-array updates and strip any owner-field mutation across all
 * MongoDB update operators (including $setOnInsert and $rename keys/targets)
 * so an update cannot reassign a document to another tenant.
 */
function sanitizeUpdate<T>(ownerField: string, update: UpdateQuery<T>): UpdateQuery<T> {
  if (Array.isArray(update)) {
    throw new Error("Aggregation pipeline updates are forbidden in tenant repositories");
  }
  if (!update || typeof update !== "object") return update;
  const copy: Record<string, unknown> = { ...(update as Record<string, unknown>) };
  for (const key of Object.keys(copy)) {
    if (isOwnerPath(key, ownerField)) delete copy[key];
  }
  for (const op of UPDATE_OPERATORS) {
    const sub = copy[op];
    if (sub && typeof sub === "object" && !Array.isArray(sub)) {
      const cleaned = { ...(sub as Record<string, unknown>) };
      for (const key of Object.keys(cleaned)) {
        if (isOwnerPath(key, ownerField)) delete cleaned[key];
      }
      copy[op] = cleaned;
    }
  }
  if (copy.$rename && typeof copy.$rename === "object" && !Array.isArray(copy.$rename)) {
    const cleanedRename: Record<string, unknown> = {};
    for (const [src, dst] of Object.entries(copy.$rename as Record<string, unknown>)) {
      if (isOwnerPath(src, ownerField) || isOwnerPath(dst, ownerField)) continue;
      cleanedRename[src] = dst;
    }
    copy.$rename = cleanedRename;
  }
  return copy as UpdateQuery<T>;
}

export function createScopedCollection<T>(
  model: Model<T>,
  ctx: TenantContext,
  ownerField: string,
): ScopedCollection<T> {
  const valid = assertTenantContext(ctx);
  const scope = (filter?: Record<string, unknown>) =>
    withTenantFilter(valid, ownerField, filter) as never;

  return {
    ownerField,
    find: (filter) => model.find(scope(filter)),
    findOne: (filter) => model.findOne(scope(filter)),
    findById: (id) => model.findOne(scope({ _id: id })),
    countDocuments: (filter) => model.countDocuments(scope(filter)),
    exists: (filter) => model.exists(scope(filter)),
    distinct: (field, filter) => model.distinct(field, scope(filter)),
    create: (doc) =>
      model.create(withTenantOwner(valid, ownerField, doc) as never) as unknown as Promise<
        HydratedDocument<T>
      >,
    insertMany: (docs, options) =>
      model.insertMany(
        docs.map((doc) => withTenantOwner(valid, ownerField, doc)) as never,
        options as never,
      ) as unknown as Promise<Array<HydratedDocument<T>>>,
    updateOne: (filter, update, options) =>
      model.updateOne(scope(filter), sanitizeUpdate(ownerField, update), options as never),
    updateMany: (filter, update, options) =>
      model.updateMany(scope(filter), sanitizeUpdate(ownerField, update), options as never),
    findOneAndUpdate: ((
      filter: Record<string, unknown>,
      update: UpdateQuery<T>,
      options?: QueryOptions<T>,
    ) =>
      model.findOneAndUpdate(
        scope(filter),
        sanitizeUpdate(ownerField, update),
        options,
      )) as ScopedCollection<T>["findOneAndUpdate"],
    findOneAndDelete: (filter, options) =>
      model.findOneAndDelete(scope(filter), options) as Query<
        HydratedDocument<T> | null,
        HydratedDocument<T>
      >,
    deleteOne: (filter) => model.deleteOne(scope(filter)),
    deleteMany: (filter) => model.deleteMany(scope(filter)),
    aggregate: <R = unknown>(pipeline: PipelineStage[]) => {
      assertSafePipeline(pipeline);
      const guarded: PipelineStage[] = [{ $match: { [ownerField]: valid.userId } }, ...pipeline];
      return model.aggregate<R>(guarded);
    },
  };
}
