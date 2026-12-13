import { auth } from "@clerk/nextjs/server";
import Link from "next/link";
import { FlaskConical } from "lucide-react";
import AiDisclaimer from "@/components/AiDisclaimer";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import SampleTable from "@/components/SampleTable";
import LanguageToggle from "@/components/LanguageToggle";
import { track } from "@/lib/analytics";
import { SAMPLE_REPORT } from "@/lib/onboarding";

/** P6 T6.10: a clearly synthetic demo of a report explanation. */
export default async function SampleReportPage() {
  const { userId } = await auth();
  if (userId) void track("sample_report_viewed", {}, { distinctId: userId });

  return (
    <main className="min-w-0 flex-1 overflow-y-auto p-4 md:p-8">
      <div className="mx-auto max-w-4xl space-y-6">
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="flex items-center gap-2 text-2xl font-bold">
            <FlaskConical className="h-6 w-6 text-brand-teal" /> {SAMPLE_REPORT.title}
          </h1>
          <Badge variant="outline">{SAMPLE_REPORT.label}</Badge>
          <LanguageToggle />
        </div>
        <Card>
          <SampleTable summary={SAMPLE_REPORT.summary} labs={SAMPLE_REPORT.labs} />
        </Card>
        <div className="flex flex-wrap gap-3">
          <Link className="font-semibold text-brand-teal underline" href="/signup">
            Upload your own report (free)
          </Link>
          <Link className="font-semibold text-brand-teal underline" href="/">
            Back to home
          </Link>
        </div>
        <AiDisclaimer variant="reports" className="text-xs text-brand-muted" />
      </div>
    </main>
  );
}
