import { logger } from "@/lib/logger";
import { NextResponse } from "next/server";
import { auth } from "@clerk/nextjs/server";
import { getDashboardData } from "@/lib/dashboard-data";

export async function GET() {
  try {
    const { userId } = await auth();
    if (!userId) {
      return NextResponse.json({ error: "User not authenticated" }, { status: 401 });
    }
    const payload = await getDashboardData(userId);
    return NextResponse.json(payload);
  } catch (error) {
    logger.error({ err: error }, "Failed to fetch user data:");
    return NextResponse.json(
      { error: "An error occurred while fetching user data." },
      { status: 500 },
    );
  }
}
