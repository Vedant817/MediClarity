import { auth } from "@clerk/nextjs/server";
import { z } from "zod";
import { NextResponse } from "next/server";
import connectDB from "@/lib/db";
import { tenantRepos, FEEDBACK_CATEGORIES } from "@/server/repositories";
import { rateLimit } from "@/lib/rate-limit";

export const runtime = "nodejs";

const feedbackSchema = z
  .object({
    category: z.enum(FEEDBACK_CATEGORIES),
    message: z.string().trim().min(10).max(2000),
    page: z.string().trim().max(200).optional(),
  })
  .strict();

export async function POST(request: Request) {
  const { userId } = await auth();
  if (!userId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const limit = rateLimit(`feedback:${userId}`, { capacity: 10, refillPerMinute: 10 });
  if (!limit.ok) {
    return NextResponse.json(
      { error: "Too many messages sent. Please wait a moment.", code: "RATE_LIMITED" },
      { status: 429, headers: { "Retry-After": String(limit.retryAfterSeconds) } },
    );
  }
  const parsed = feedbackSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: "Please write a little more detail (at least 10 characters).",
        code: "INVALID_FEEDBACK",
      },
      { status: 400 },
    );
  }
  await connectDB();
  await tenantRepos(userId).feedback.create({
    userId,
    category: parsed.data.category,
    message: parsed.data.message,
    page: parsed.data.page,
  });
  return NextResponse.json({ received: true });
}
