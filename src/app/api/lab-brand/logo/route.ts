import { auth } from "@clerk/nextjs/server";
import connectDB from "@/lib/db";
import { proxyBrandLogo } from "@/lib/brand-logo-proxy";
import { rateLimit } from "@/lib/rate-limit";
import { tenantRepos } from "@/server/repositories";

export const runtime = "nodejs";

export async function GET() {
  const { userId } = await auth();
  if (!userId) return Response.json({ error: "Unauthorized" }, { status: 401 });

  const limit = rateLimit(`lab-brand-logo:${userId}`, {
    capacity: 30,
    refillPerMinute: 30,
  });
  if (!limit.ok) {
    return Response.json(
      { error: "Too many requests" },
      { status: 429, headers: { "Retry-After": String(limit.retryAfterSeconds) } },
    );
  }

  try {
    await connectDB();
    const brand = await tenantRepos(userId)
      .labBrands.findOne({ userId })
      .select({ logoUrl: 1 })
      .lean<{ logoUrl?: string }>();
    return proxyBrandLogo(brand?.logoUrl);
  } catch {
    return Response.json({ error: "Logo unavailable" }, { status: 503 });
  }
}
