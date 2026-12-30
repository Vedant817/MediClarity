import { NextResponse } from "next/server";
import { getSystemStatus } from "@/lib/status";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Public uptime probe: booleans/provider names only, no config values. */
export async function GET() {
  const status = await getSystemStatus();
  return NextResponse.json(status, {
    status: status.status === "ok" ? 200 : 503,
    headers: { "Cache-Control": "public, max-age=30" },
  });
}
