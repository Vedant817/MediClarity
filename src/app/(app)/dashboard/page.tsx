// Dashboard home (Goal 7 perf): server-rendered. The payload is fetched
// here during RSC render (same queries as GET /api/user-data via
// getDashboardData) instead of a client-side waterfall (JS load ->
// hydrate -> fetch -> render), so first paint carries real numbers.
// Identity comes from the server session only (requireUser), never props.
import { currentUser } from "@clerk/nextjs/server";
import { requireUser } from "@/lib/page-auth";
import { getDashboardData } from "@/lib/dashboard-data";
import DashboardView from "@/components/DashboardView";

export default async function DashboardPage() {
  const { userId } = await requireUser("/dashboard");
  const [data, user] = await Promise.all([
    getDashboardData(userId),
    currentUser().catch(() => null),
  ]);
  return <DashboardView data={data} firstName={user?.firstName ?? ""} />;
}
