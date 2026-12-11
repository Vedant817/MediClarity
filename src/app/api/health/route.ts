import { NextResponse } from "next/server";
import { serverEnv } from "@/lib/env";
import { checkProviderHealth, isReadinessAuthorized } from "@/lib/provider-health";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Liveness is public and upstream-free: it must never call the provider
// (SysCrit [2/7] MAJOR-2 - an unauthenticated readiness probe is an
// upstream amplifier and a status oracle). Readiness (full provider
// probe: model presence, retired-model detection) runs only for a
// caller presenting HEALTH_PROBE_SECRET as x-health-secret, through the
// cached singleflight probe. 503 with machine-readable reasons when
// degraded so monitors alert instead of passing silently.
export async function GET(request: Request) {
  const secret = serverEnv.HEALTH_PROBE_SECRET?.trim() || undefined;
  if (!isReadinessAuthorized(request.headers, secret)) {
    return NextResponse.json({ status: "ok" });
  }
  const health = await checkProviderHealth();
  return NextResponse.json(health, { status: health.degraded ? 503 : 200 });
}
