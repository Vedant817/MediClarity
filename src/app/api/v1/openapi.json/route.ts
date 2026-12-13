import { NextResponse } from "next/server";
import { labApiOpenApi } from "@/lib/openapi";

export const runtime = "nodejs";

/** Public OpenAPI 3.1 description of the Lab API (no auth required). */
export async function GET() {
  return NextResponse.json(labApiOpenApi(), {
    headers: { "Cache-Control": "public, max-age=300" },
  });
}
