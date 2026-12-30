import { auth } from "@clerk/nextjs/server";
import Link from "next/link";
import { FlaskConical } from "lucide-react";
import AiDisclaimer from "@/components/AiDisclaimer";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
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
        </div>
        <Card>
          <CardHeader>
            <CardTitle>What a report looks like</CardTitle>
            <CardDescription>{SAMPLE_REPORT.summary}</CardDescription>
          </CardHeader>
          <CardContent className="overflow-x-auto">
            <table className="w-full min-w-[520px] text-left text-sm">
              <thead className="border-b text-xs uppercase text-brand-muted">
                <tr>
                  <th className="py-3">Test</th>
                  <th>Result</th>
                  <th>Range printed</th>
                  <th>Range status</th>
                </tr>
              </thead>
              <tbody>
                {SAMPLE_REPORT.labs.map((lab) => (
                  <tr key={lab.name} className="border-b">
                    <td className="py-3 font-medium">{lab.name}</td>
                    <td>{lab.value}</td>
                    <td>{lab.range}</td>
                    <td>{lab.status}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </CardContent>
        </Card>
        <div className="flex flex-wrap gap-3">
          <Link className="font-semibold text-brand-teal underline" href="/dashboard/upload">
            Upload your own report
          </Link>
          <Link className="font-semibold text-brand-teal underline" href="/dashboard">
            Back to the dashboard
          </Link>
        </div>
        <AiDisclaimer variant="reports" className="text-xs text-brand-muted" />
      </div>
    </main>
  );
}
