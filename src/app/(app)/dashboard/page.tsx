// Dashboard home (Goal 7 perf): server-rendered. The payload is fetched
// here during RSC render (same queries as GET /api/user-data via
// getDashboardData) instead of a client-side waterfall (JS load ->
// hydrate -> fetch -> render), so first paint carries real numbers.
// Identity comes from the server session only (requireUser), never props.
// The greeting first name comes from the server identity (auth() userId
// + profile snapshot cookie, ADR-0028) — no Clerk Backend API call and
// no ClerkJS on this route.
import { requireUser, getServerIdentity } from "@/lib/page-auth";
import { getDashboardData } from "@/lib/dashboard-data";
import DashboardView from "@/components/DashboardView";

export default async function DashboardPage() {
  const { userId } = await requireUser("/dashboard");
  const [data, identity] = await Promise.all([getDashboardData(userId), getServerIdentity(userId)]);
  return <DashboardView data={data} firstName={identity.firstName ?? ""} />;
}
