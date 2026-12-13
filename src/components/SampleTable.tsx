"use client";

// Sample report table with Hindi headings (Goal 7/7): data rows are the
// same synthetic SAMPLE_REPORT values; only labels translate.
import { HINDI_COPY } from "@/lib/i18n-hi";
import { useHindi } from "@/components/LanguageToggle";
import { CardDescription, CardHeader, CardTitle } from "@/components/ui/card";

type LabRow = { name: string; value: string; range: string; status: string };

export default function SampleTable({
  summary,
  labs,
}: {
  summary: string;
  labs: readonly LabRow[];
}) {
  const hindi = useHindi();
  const headers = hindi
    ? HINDI_COPY.sampleHeaders
    : ["Test", "Result", "Range printed", "Range status"];
  return (
    <>
      <CardHeader>
        <CardTitle>{hindi ? HINDI_COPY.sampleCardTitle : "What a report looks like"}</CardTitle>
        <CardDescription>{summary}</CardDescription>
      </CardHeader>
      <div className="overflow-x-auto px-6 pb-6">
        <table className="w-full min-w-[520px] text-left text-sm">
          <thead className="border-b text-xs uppercase text-brand-muted">
            <tr>
              {headers.map((h) => (
                <th key={h} className="py-3 font-medium">
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {labs.map((lab) => (
              <tr key={lab.name} className="border-b">
                <td className="py-3 font-medium">{lab.name}</td>
                <td>{lab.value}</td>
                <td>{lab.range}</td>
                <td>{lab.status}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
