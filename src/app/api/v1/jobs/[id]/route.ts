import { NextResponse } from "next/server";
import connectDB from "@/lib/db";
import { systemRepos } from "@/server/repositories";
import { authenticateApiKey } from "@/lib/api-keys";
import { featureDisabledResponse, isFeatureEnabled } from "@/lib/features";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

/** Poll an async job owned by the caller's API key. */
export async function GET(request: Request, context: Ctx) {
  if (!isFeatureEnabled("labApi")) return featureDisabledResponse("labApi");
  // Polling a job status must never burn monthly API quota.
  const authorization = await authenticateApiKey(request.headers.get("x-api-key"), "/api/v1/jobs");
  if (!authorization.ok)
    return NextResponse.json({ error: authorization.error }, { status: authorization.status });
  const { id } = await context.params;
  if (!/^[0-9a-fA-F]{24}$/.test(id)) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }
  await connectDB();
  const job = await systemRepos.apiJobsByKey.findOne(id, authorization.apiKey._id).lean();
  if (!job) return NextResponse.json({ error: "Not found" }, { status: 404 });
  return NextResponse.json({
    jobId: String(job._id),
    status: job.status,
    sandbox: Boolean(job.sandbox),
    result: job.result ?? null,
    error: job.errorCode
      ? { code: job.errorCode, message: job.errorMessage ?? "Document processing failed" }
      : null,
    callbackAttempts: job.callbackAttempts,
    createdAt: job.createdAt,
    completedAt: job.completedAt ?? null,
  });
}
