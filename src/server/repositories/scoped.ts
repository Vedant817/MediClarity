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
  /** Generate a document `_id` before encryption when caller omits one, binding AAD to the persisted id. */
  generateId?: () => unknown;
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

function applyAfterReadResult(
  ctx: TenantContext,
  afterRead: NonNullable<FieldTransform["afterRead"]>,
  result: unknown,
): Promise<unknown> {
  if (result === null || result === undefined) return Promise.resolve(result);
  if (Array.isArray(result)) {
    return Promise.all(
      result.map((item) =>
        item && typeof item === "object" ? afterRead(ctx, item as Record<string, unknown>) : item,
      ),
    );
  }
  if (typeof result === "object") {
    return Promise.resolve(afterRead(ctx, result as Record<string, unknown>));
  }
  return Promise.resolve(result);
}

/**
 * Wrap a Mongoose Query in a Proxy that preserves all chainable query methods
 * (`.select()`, `.sort()`, `.limit()`, `.lean()`, etc.) while transparently
 * running `fieldTransform.afterRead` when awaited (`.then()` / `.exec()`).
 */
function wrapQueryWithAfterRead<Q>(
  query: Q,
  ctx: TenantContext,
  afterRead: NonNullable<FieldTransform["afterRead"]>,
): Q {
  if (!query || typeof query !== "object") return query;
  const target = query as Record<PropertyKey, unknown>;
  const proxy = new Proxy(target, {
    get(obj, prop, receiver) {
      if (prop === "exec") {
        const origExec = Reflect.get(obj, prop, obj);
        if (typeof origExec !== "function") return origExec;
        return async (...args: unknown[]) => {
          const result = await origExec.apply(obj, args);
          return applyAfterReadResult(ctx, afterRead, result);
        };
      }
      if (prop === "cursor") {
        // Cursor iteration bypasses exec()/await, so wrap it here:
        // every yielded document still passes the afterRead
        // transform (e.g. envelope decryption for PHI fields).
        const origCursor = Reflect.get(obj, prop, obj);
        if (typeof origCursor !== "function") return origCursor;
        return (...args: unknown[]) => {
          const cur = origCursor.apply(obj, args) as AsyncIterable<unknown> & {
            close?: () => Promise<void>;
          };
          const gen = (async function* () {
            for await (const doc of cur) {
              yield await applyAfterReadResult(ctx, afterRead, doc);
            }
          })();
          if (cur && typeof cur.close === "function") {
            (gen as unknown as { close: () => Promise<void> }).close = () => cur.close!();
          }
          return gen;
        };
      }
      if (prop === "then") {
        const origExec = Reflect.get(obj, "exec", obj);
        const origThen = Reflect.get(obj, "then", obj);
        const promise =
          typeof origExec === "function"
            ? Promise.resolve()
                .then(() => origExec.call(obj))
                .then((result) => applyAfterReadResult(ctx, afterRead, result))
            : typeof origThen === "function"
              ? new Promise((resolve, reject) => origThen.call(obj, resolve, reject)).then(
                  (result) => applyAfterReadResult(ctx, afterRead, result),
                )
              : Promise.resolve(obj);
        return promise.then.bind(promise);
      }
      if (prop === "catch") {
        const origExec = Reflect.get(obj, "exec", obj);
        const promise =
          typeof origExec === "function"
            ? Promise.resolve()
                .then(() => origExec.call(obj))
                .then((result) => applyAfterReadResult(ctx, afterRead, result))
            : Promise.resolve(obj);
        return promise.catch.bind(promise);
      }
      if (prop === "finally") {
        const origExec = Reflect.get(obj, "exec", obj);
        const promise =
          typeof origExec === "function"
            ? Promise.resolve()
                .then(() => origExec.call(obj))
                .then((result) => applyAfterReadResult(ctx, afterRead, result))
            : Promise.resolve(obj);
        return promise.finally.bind(promise);
      }
      const value = Reflect.get(obj, prop, obj);
      if (typeof value !== "function") return value;
      return (...args: unknown[]) => {
        const next = value.apply(obj, args);
        return next === obj ? receiver : next;
      };
    },
  });
  return proxy as Q;
}

async function prepareWriteDoc(
  ctx: TenantContext,
  ownerField: string,
  doc: Record<string, unknown>,
  fieldTransform?: FieldTransform,
): Promise<Record<string, unknown>> {
  const owned = withTenantOwner(ctx, ownerField, doc);
  if (!fieldTransform?.beforeWrite) return owned;
  const withId =
    owned._id === undefined && fieldTransform.generateId
      ? { ...owned, _id: fieldTransform.generateId() }
      : owned;
  return await fieldTransform.beforeWrite(ctx, withId);
}

export function createScopedCollection<T>(
  model: Model<T>,
  ctx: TenantContext,
  ownerField: string,
  fieldTransform?: FieldTransform,
): ScopedCollection<T> {
  const valid = assertTenantContext(ctx);
  const scope = (filter?: Record<string, unknown>) =>
    withTenantFilter(valid, ownerField, filter) as never;
  const afterRead = fieldTransform?.afterRead;
  const wrapRead = <Q>(query: Q): Q =>
    afterRead ? wrapQueryWithAfterRead(query, valid, afterRead) : query;

  return {
    ownerField,
    find: (filter) => wrapRead(model.find(scope(filter))),
    findOne: (filter) => wrapRead(model.findOne(scope(filter))),
    findById: (id) => wrapRead(model.findOne(scope({ _id: id }))),
    countDocuments: (filter) => model.countDocuments(scope(filter)),
    exists: (filter) => model.exists(scope(filter)),
    distinct: (field, filter) => model.distinct(field, scope(filter)),
    create: (doc) =>
      fieldTransform?.beforeWrite
        ? prepareWriteDoc(valid, ownerField, doc, fieldTransform).then((prepared) =>
            model.create(prepared as never),
          )
        : (model.create(withTenantOwner(valid, ownerField, doc) as never) as unknown as Promise<
            HydratedDocument<T>
          >),
    insertMany: (docs, options) =>
      fieldTransform?.beforeWrite
        ? (Promise.all(
            docs.map((doc) => prepareWriteDoc(valid, ownerField, doc, fieldTransform)),
          ).then((preparedDocs) =>
            model.insertMany(preparedDocs as never, options as never),
          ) as unknown as Promise<Array<HydratedDocument<T>>>)
        : (model.insertMany(
            docs.map((doc) => withTenantOwner(valid, ownerField, doc)) as never,
            options as never,
          ) as unknown as Promise<Array<HydratedDocument<T>>>),
    updateOne: (filter, update, options) =>
      model.updateOne(scope(filter), sanitizeUpdate(ownerField, update), options as never),
    updateMany: (filter, update, options) =>
      model.updateMany(scope(filter), sanitizeUpdate(ownerField, update), options as never),
    findOneAndUpdate: ((
      filter: Record<string, unknown>,
      update: UpdateQuery<T>,
      options?: QueryOptions<T>,
    ) =>
      wrapRead(
        model.findOneAndUpdate(scope(filter), sanitizeUpdate(ownerField, update), options),
      )) as ScopedCollection<T>["findOneAndUpdate"],
    findOneAndDelete: (filter, options) =>
      wrapRead(
        model.findOneAndDelete(scope(filter), options) as Query<
          HydratedDocument<T> | null,
          HydratedDocument<T>
        >,
      ),
    deleteOne: (filter) => model.deleteOne(scope(filter)),
    deleteMany: (filter) => model.deleteMany(scope(filter)),
    aggregate: <R = unknown>(pipeline: PipelineStage[]) => {
      assertSafePipeline(pipeline);
      const guarded: PipelineStage[] = [{ $match: { [ownerField]: valid.userId } }, ...pipeline];
      return model.aggregate<R>(guarded);
    },
  };
}
