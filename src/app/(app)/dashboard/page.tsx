// Dashboard home (Goal 7 perf): server-rendered. The payload is fetched
// here during RSC render (same queries as GET /api/user-data via
// getDashboardData) instead of a client-side waterfall (JS load ->
// hydrate -> fetch -> render), so first paint carries real numbers.
// Identity comes from the server session only (requireUser), never props.
// The greeting first name comes from the mc_first_name display cookie
// (set client-side by FirstNameCookie from the ClerkJS session):
// currentUser() costs a ~348ms Clerk Backend API call (measured
// 2026-12-25) that dominated this page's TTFB; the cookie is cosmetic
// only and never used for authorisation.
import { cookies } from "next/headers";
import { requireUser } from "@/lib/page-auth";
import { getDashboardData } from "@/lib/dashboard-data";
import DashboardView from "@/components/DashboardView";

export default async function DashboardPage() {
  const { userId } = await requireUser("/dashboard");
  const cookieStore = await cookies();
  const rawName = cookieStore.get("mc_first_name")?.value ?? "";
  let firstName = "";
  try {
    firstName = decodeURIComponent(rawName).slice(0, 40);
  } catch {
    firstName = "";
  }
  const data = await getDashboardData(userId);
  return <DashboardView data={data} firstName={firstName} />;
}
