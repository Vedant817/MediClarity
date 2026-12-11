import { NextResponse } from "next/server";
import { checkProviderHealth } from "@/lib/provider-health";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Liveness + provider readiness for uptime monitors. 200 when the
// configured LLM provider and model are actually serving; 503 with
// machine-readable reasons (model_not_found, provider_unreachable,
// model_not_present) when degraded - the retired-model failure class
// must alert, never pass silently. No PHI, no endpoints, no keys.
export async function GET() {
  const health = await checkProviderHealth();
  return NextResponse.json(health, { status: health.degraded ? 503 : 200 });
}
