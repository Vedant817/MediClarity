// Public system status (Goal 7/7): booleans and provider names only —
// no configuration values, addresses, or user data ever leave this check.
import mongoose from "mongoose";
import connectDB from "./db.ts";
import { serverEnv } from "./env.ts";
import { isAiTaskKilled } from "./llm.ts";

export type SystemStatus = {
  status: "ok" | "degraded";
  checks: {
    database: boolean;
    storageProvider: string;
    aiProvider: string;
    aiTasksDisabled: string[];
  };
  checkedAt: string;
};

const AI_TASKS = [
  "extract",
  "enrich",
  "summary",
  "visualize",
  "chat",
  "triage",
  "translate",
  "scheduler",
  "follow-up",
] as const;

export async function getSystemStatus(): Promise<SystemStatus> {
  let database = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await connectDB();
    if (!mongoose.connection.db) throw new Error("db handle unavailable");
    await Promise.race([
      mongoose.connection.db.admin().ping(),
      new Promise((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error("db ping timeout")), 2000);
      }),
    ]);
    database = true;
  } catch {
    database = false;
  } finally {
    if (timer) clearTimeout(timer);
  }
  const aiTasksDisabled = AI_TASKS.filter((t) => isAiTaskKilled(t));
  return {
    status: database ? "ok" : "degraded",
    checks: {
      database,
      storageProvider: serverEnv.STORAGE_PROVIDER || "cloudinary",
      aiProvider: (serverEnv.AI_PROVIDER || "gateway").trim().toLowerCase(),
      aiTasksDisabled,
    },
    checkedAt: new Date().toISOString(),
  };
}
