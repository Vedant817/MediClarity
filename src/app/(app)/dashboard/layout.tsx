import { auth } from "@clerk/nextjs/server";

import SideBar from "@/components/SideBar";
import connectDB from "@/lib/db";
import { tenantRepos } from "@/server/repositories";

/**
 * The dashboard shell. The `labs` setting decides whether the parked
 * destinations appear in the navigation; their routes stay available either
 * way. A failed lookup hides them (the wedge is the safe default).
 */
export default async function DashboardLayout({ children }: { children: React.ReactNode }) {
  const { userId } = await auth();
  let labs = false;
  if (userId) {
    try {
      await connectDB();
      const preference = await tenantRepos(userId)
        .preferences.findOne({})
        .select({ labs: 1 })
        .lean<{
          labs?: boolean;
        }>();
      labs = preference?.labs === true;
    } catch {
      labs = false;
    }
  }

  return (
    <div className="wash-field flex min-h-screen bg-brand-paper pb-14 md:pb-0">
      <a
        href="#dashboard-content"
        className="sr-only focus:fixed focus:left-4 focus:top-4 focus:z-[60] focus:not-sr-only focus:rounded-md focus:bg-card focus:px-4 focus:py-2 focus:font-semibold focus:text-brand-pine focus:shadow-lg"
      >
        Skip to dashboard content
      </a>
      <SideBar labs={labs} />
      <div id="dashboard-content" className="min-w-0 flex-1">
        {children}
      </div>
    </div>
  );
}
