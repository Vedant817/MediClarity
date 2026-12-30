import { notFound } from "next/navigation";
import Image from "next/image";
import { cookies, headers } from "next/headers";
import { after } from "next/server";
import Markdown from "@/components/Markdown";
import {
  hashShareToken,
  readPublicShare,
  readPublicShareMetadata,
  writeAuditLog,
} from "@/lib/share";
import { formatShareWatermark, shareUnlockCookieName } from "@/lib/share-security";
import { isValidShareToken } from "@/lib/share-token";
import { toCaptionExcerpt } from "@/lib/summary-excerpt";
import ShareVisualize from "@/components/anatomy/ShareVisualize";
import SharePinGate from "@/components/share/SharePinGate";
import CriticalValuesBanner from "@/components/CriticalValuesBanner";
import { selectCriticalLabs } from "@/lib/critical-banner";
import LabValue from "@/components/LabValue";
import { formatReferenceRange } from "@/lib/range-display";
import { printedReferenceBounds } from "@/lib/lab-display";
import AiDisclaimer from "@/components/AiDisclaimer";

function UnavailableShareState({ message }: { message: string }) {
  return (
    <main className="min-h-screen bg-brand-paper px-4 py-10 text-brand-pine">
      <div className="mx-auto max-w-2xl space-y-6">
        <section className="border border-brand-line bg-card p-6 shadow-sm">
          <p className="font-mono text-xs uppercase tracking-[0.2em] text-brand-teal">
            Shared health record
          </p>
          <h1 className="mt-2 text-2xl font-semibold">This shared link is unavailable</h1>
          <p className="mt-2 text-sm text-brand-muted">{message}</p>
        </section>
        <AiDisclaimer
          variant="share"
          className="border border-amber-200 bg-amber-50 p-4 text-sm text-amber-950"
        />
      </div>
    </main>
  );
}

export default async function SharedReportPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  if (!isValidShareToken(token)) notFound();

  const cookieStore = await cookies();
  const tokenHash = hashShareToken(token);
  const unlockCookie = cookieStore.get(shareUnlockCookieName(tokenHash))?.value ?? null;

  const meta = await readPublicShareMetadata(token, { unlockCookie });
  if (!meta) notFound();

  if (meta.status === "view_limit_reached") {
    return (
      <UnavailableShareState message="This share link has reached its maximum number of views." />
    );
  }

  if (meta.status === "pin_required" || meta.status === "locked") {
    return (
      <main className="min-h-screen bg-brand-paper px-4 py-10 text-brand-pine">
        <div className="mx-auto max-w-2xl space-y-6">
          <SharePinGate
            token={token}
            pinKind={meta.pinKind ?? "pin6"}
            lockedUntil={meta.lockedUntil ? new Date(meta.lockedUntil).toISOString() : null}
            expiresAt={new Date(meta.expiresAt).toISOString()}
          />
          <AiDisclaimer
            variant="share"
            className="border border-amber-200 bg-amber-50 p-4 text-sm text-amber-950"
          />
        </div>
      </main>
    );
  }

  const data = await readPublicShare(token, { unlockCookie });
  if (!data) {
    return (
      <UnavailableShareState message="This share link is expired, revoked, or has reached its view limit." />
    );
  }

  const requestHeaders = await headers();
  const forwardedFor = requestHeaders.get("x-forwarded-for")?.split(",")[0]?.trim() ?? null;
  after(() =>
    writeAuditLog({
      action: "view",
      resourceId: String(data.report._id),
      resourceType: "report",
      ip: forwardedFor,
      userAgent: requestHeaders.get("user-agent"),
      metadata: { shareId: String(data.share._id), surface: "public_share_page" },
    }),
  );

  const watermarkText = formatShareWatermark(data.share.expiresAt, data.share.watermarkLabel);

  return (
    <main className="min-h-screen bg-brand-paper px-4 py-10 text-brand-pine">
      <div className="mx-auto max-w-5xl space-y-6">
        <header
          className="border-l-4 bg-card p-6 shadow-sm"
          style={{ borderLeftColor: data.brand?.accentColor || "#0f766e" }}
        >
          {data.brand?.logoUrl && (
            <Image
              className="mb-4 h-auto max-h-14 w-auto max-w-56 object-contain"
              src={`/api/share/${encodeURIComponent(token)}/logo`}
              width={224}
              height={56}
              unoptimized
              alt={`${data.brand.organizationName} logo`}
            />
          )}
          <p
            className="font-mono text-xs uppercase tracking-[0.2em]"
            style={{ color: data.brand?.accentColor || "#0f766e" }}
          >
            {data.brand?.organizationName || "Shared health record"}
          </p>
          <h1 className="mt-2 text-3xl font-semibold">Lab report overview</h1>
          <p className="mt-2 text-sm text-brand-muted">
            Available until {new Date(data.share.expiresAt).toLocaleDateString()}
          </p>
          <p className="mt-1 font-mono text-xs text-brand-muted">{watermarkText}</p>
          {data.brand && (
            <p className="mt-3 text-xs text-brand-muted">
              Structured and shared securely through MediClarity.
            </p>
          )}
        </header>

        <section className="overflow-hidden border border-brand-line bg-card shadow-sm">
          <div className="border-b border-brand-line px-5 py-3 font-mono text-xs uppercase tracking-wider text-brand-muted">
            Structured results
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="bg-muted text-xs uppercase text-brand-muted">
                <tr>
                  <th className="px-5 py-3">Test</th>
                  <th className="px-5 py-3">Result</th>
                  <th className="px-5 py-3">Reference</th>
                  <th className="px-5 py-3">Status</th>
                </tr>
              </thead>
              <tbody>
                {data.labs.map(
                  (
                    lab: {
                      canonicalName?: string;
                      test: string;
                      value: number;
                      unit?: string;
                      ucumUnit?: string;
                      canonicalValue?: number;
                      original?: { value: number; unit?: string; refMin?: number; refMax?: number };
                      refMin?: number;
                      refMax?: number;
                      refText?: string | null;
                      bandLabel?: string | null;
                      flagAsPrinted?: "normal" | "high" | "low" | null;
                      flagDiscrepancy?: boolean;
                      referenceRangeSource?: string;
                      confidence?: string;
                      correctionCount?: number;
                      normalization?: {
                        unitConverted?: boolean | null;
                        conversionFactor?: number | null;
                        conversion?: string | null;
                      } | null;
                      flag: "normal" | "high" | "low" | "unknown";
                    },
                    index: number,
                  ) => (
                    <tr key={`lab-${index}`} className="border-t border-muted">
                      <td className="px-5 py-3 font-medium">{lab.canonicalName || lab.test}</td>
                      <td className="px-5 py-3">
                        {/* share.ts projection includes confidence; mongoose
                            lean() inference drops it from the inferred type */}
                        <LabValue
                          value={lab.value}
                          unit={lab.unit}
                          original={lab.original}
                          ucumUnit={lab.ucumUnit}
                          canonicalValue={lab.canonicalValue}
                          confidence={lab.confidence}
                          correctionCount={lab.correctionCount}
                          normalization={lab.normalization}
                        />
                      </td>
                      <td className="px-5 py-3 font-mono text-brand-muted">
                        {formatReferenceRange(
                          (lab.correctionCount ?? 0) > 0 || lab.confidence === "corrected"
                            ? {
                                ...lab,
                                refMin: printedReferenceBounds(lab).min,
                                refMax: printedReferenceBounds(lab).max,
                              }
                            : lab.original
                              ? {
                                  ...lab,
                                  refMin: lab.original.refMin ?? lab.refMin,
                                  refMax: lab.original.refMax ?? lab.refMax,
                                }
                              : lab,
                        )}
                      </td>
                      <td
                        className={`px-5 py-3 font-semibold ${lab.flag === "normal" ? "text-brand-teal" : lab.flag === "unknown" ? "text-brand-muted" : "text-rose-700"}`}
                      >
                        {lab.flag}
                        {lab.flagDiscrepancy ? (
                          <div className="text-[10px] font-normal text-brand-muted">
                            lab printed: {lab.flagAsPrinted}
                          </div>
                        ) : null}
                      </td>
                    </tr>
                  ),
                )}
                {data.labs.length === 0 && (
                  <tr>
                    <td className="px-5 py-8 text-brand-muted" colSpan={4}>
                      No structured lab rows were extracted from this report.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </section>

        <ShareVisualize
          visualizations={Array.isArray(data.visualizations) ? data.visualizations : []}
          caption={
            toCaptionExcerpt(data.report.summary, 320) ||
            "Key findings from this report, explained in simple language."
          }
        />

        <section className="border border-brand-line bg-card p-6 shadow-sm">
          <h2 className="text-lg font-semibold">Plain-language summary</h2>
          {data.report.summaryDegraded && (
            <p role="status" className="mt-2 text-xs text-brand-muted">
              Simplified summary: wording was generated automatically from the results because the
              summary service was unavailable.
            </p>
          )}
          <div className="mt-3 text-sm leading-7 text-brand-ink-soft">
            <Markdown>{data.report.summary}</Markdown>
          </div>
        </section>

        <CriticalValuesBanner
          items={selectCriticalLabs(
            data.labs.map((lab) => ({
              // Only what selection reads, crossing the server/client boundary.
              // No internal id either: the recipient has no use for a database id,
              // and the banner falls back to a positional key.
              test: lab.test,
              canonicalName: lab.canonicalName,
              value: lab.value,
              unit: lab.unit,
              labMarkedCritical: lab.labMarkedCritical,
            })),
          ).map(({ directive, level }) => ({ _id: null, directive, level }))}
        />

        <AiDisclaimer
          variant="share"
          className="border border-amber-200 bg-amber-50 p-4 text-sm text-amber-950"
        />
      </div>
    </main>
  );
}
