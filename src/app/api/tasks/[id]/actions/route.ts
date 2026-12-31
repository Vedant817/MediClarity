import { auth } from "@clerk/nextjs/server";
import { NextResponse } from "next/server";
import { z } from "zod";
import connectDB from "@/lib/db";
import { featureDisabledResponse, isFeatureEnabled } from "@/lib/features";
import { serializeHealthTask } from "@/lib/health-tasks";
import { calendarDay } from "@/lib/report-date";
import { tenantRepos } from "@/server/repositories";

export const runtime = "nodejs";

const OBJECT_ID = /^[0-9a-fA-F]{24}$/;

const actionSchema = z
  .object({
    action: z.enum(["complete", "snooze", "dismiss", "reopen"]),
    snoozeDays: z.number().int().min(1).max(90).optional(),
  })
  .strict();

function addDays(day: string, days: number): string {
  const date = new Date(`${day}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return calendarDay(date);
}

/**
 * F10 task actions. Dismissing a safety item is refused outright —
 * a lab-marked critical result stays visible until the reader
 * opens it and marks it complete. Snoozed tasks reopen themselves
 * on the next derivation once their day passes.
 */
export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  if (!isFeatureEnabled("healthTasks")) return featureDisabledResponse("healthTasks");
  const { userId } = await auth();
  if (!userId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await context.params;
  if (!OBJECT_ID.test(id)) return NextResponse.json({ error: "Not found" }, { status: 404 });

  const parsed = actionSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid action", details: parsed.error.flatten() },
      { status: 400 },
    );
  }
  const { action, snoozeDays } = parsed.data;

  await connectDB();
  const repos = tenantRepos(userId);
  const task = await repos.healthTasks.findOne({ _id: id, userId });
  if (!task) return NextResponse.json({ error: "Not found" }, { status: 404 });

  if (action === "dismiss" && task.safetyCritical === true) {
    return NextResponse.json(
      {
        error:
          "This is a safety item from a lab-marked critical result and cannot be dismissed. Open the result, then mark it complete.",
        code: "SAFETY_TASK_NOT_DISMISSIBLE",
      },
      { status: 409 },
    );
  }

  const now = new Date();
  const today = calendarDay(now);
  const patch: Record<string, unknown> = {};
  if (action === "complete") {
    patch.status = "completed";
    patch.completedAt = now;
    patch.snoozedUntilDay = null;
    patch.resolution = "user-completed";
  } else if (action === "dismiss") {
    patch.status = "dismissed";
    patch.snoozedUntilDay = null;
    patch.resolution = "user-dismissed";
  } else if (action === "snooze") {
    patch.status = "snoozed";
    patch.snoozedUntilDay = addDays(today, snoozeDays ?? 7);
  } else {
    patch.status = "open";
    patch.snoozedUntilDay = null;
    patch.resolution = null;
    patch.completedAt = null;
  }

  const updated = await repos.healthTasks.findOneAndUpdate(
    { _id: id, userId },
    { $set: patch },
    { new: true },
  );
  if (!updated) return NextResponse.json({ error: "Not found" }, { status: 404 });
  return NextResponse.json({ task: serializeHealthTask(updated) });
}
