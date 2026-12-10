import { logger } from "./logger.ts";
import { serverEnv } from "./env.ts";
import mongoose from "mongoose";

type MongooseCache = {
  conn: typeof mongoose | null;
  promise: Promise<typeof mongoose> | null;
};

const globalWithMongoose = globalThis as typeof globalThis & {
  __mongooseCache?: MongooseCache;
};

function getCache(): MongooseCache {
  if (!globalWithMongoose.__mongooseCache) {
    globalWithMongoose.__mongooseCache = { conn: null, promise: null };
  }
  return globalWithMongoose.__mongooseCache;
}

/**
 * Shared, cached MongoDB connection (canonical Mongoose + Next.js pattern).
 * - Reuses one connection (and one connect promise) across hot reloads,
 *   route bundles, and concurrent requests instead of handshaking per call.
 * - Reconnects if the underlying connection drops instead of trusting a
 *   stale boolean flag.
 */
export default async function connectDB(): Promise<typeof mongoose> {
  // Read late (not at module load) so scripts and tests can set up
  // environment variables before the first connection attempt.
  const MONGODB_URL = serverEnv.MONGO_URI || "";
  if (!MONGODB_URL) {
    throw new Error("Please define the MONGO_URI environment variable inside .env.local");
  }

  const cache = getCache();

  if (cache.conn && mongoose.connection.readyState === 1) {
    return cache.conn;
  }

  if (!cache.promise) {
    cache.promise = mongoose
      .connect(MONGODB_URL)
      .then((connected) => {
        cache.conn = connected;
        logger.info("MongoDB Connected");
        return connected;
      })
      .catch((error) => {
        cache.promise = null;
        cache.conn = null;
        logger.error({ err: error }, "Database connection error:");
        throw new Error("Failed to connect to MongoDB");
      });
  }

  return cache.promise;
}
