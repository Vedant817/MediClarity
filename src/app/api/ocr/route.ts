import { NextResponse } from "next/server";
import { auth } from "@clerk/nextjs/server";

export const runtime = "nodejs";

/**
 * Deprecated endpoint: previously accepted arbitrary Cloudinary URLs without
 * report ownership verification, AI budget/consent enforcement, or authenticated
 * byte streaming. Use POST /api/reports/ingest instead.
 */
export async function POST() {
  const { userId } = await auth();
  if (!userId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  return NextResponse.json(
    {
      error: "This endpoint has been retired. Use POST /api/reports/ingest to process a report.",
      code: "ENDPOINT_RETIRED",
    },
    { status: 410 },
  );
}
