import { auth } from "@clerk/nextjs/server";
import connectDB from "@/lib/db";
import { consentWithdrawn } from "@/lib/consent";
import { tenantRepos } from "@/server/repositories";
import { getEntitlements } from "@/lib/entitlements";
import { matchLabelSignals } from "@/lib/medication-interactions";
import { featureDisabledResponse, isFeatureEnabled } from "@/lib/features";

type OpenFdaLabel = {
  drug_interactions?: string[];
  warnings?: string[];
  warnings_and_cautions?: string[];
  effective_time?: string;
};

export type MedicationCoverage = {
  id: string;
  name: string;
  /** checked = label retrieved and matched against; unsupported = no FDA label found; unavailable = lookup failed. */
  state: "checked" | "unsupported" | "unavailable";
  labelSource: "openFDA" | null;
  labelAsOf: string | null;
};

function labelAsOfDay(effectiveTime: string | undefined): string | null {
  if (!effectiveTime || !/^\d{8}$/.test(effectiveTime)) return null;
  return `${effectiveTime.slice(0, 4)}-${effectiveTime.slice(4, 6)}-${effectiveTime.slice(6, 8)}`;
}

const DISCLAIMER =
  "Label text matching is not a complete interaction check. Do not start, stop, or change medication without a pharmacist or clinician.";

export async function GET() {
  if (!isFeatureEnabled("medications")) return featureDisabledResponse("medications");
  const { userId } = await auth();
  if (!userId) return Response.json({ error: "Unauthorized" }, { status: 401 });
  if (!(await getEntitlements(userId)).medications)
    return Response.json(
      { error: "Medication tools require Pro", upgradeUrl: "/pricing" },
      { status: 402 },
    );
  const withdrawn = await consentWithdrawn(userId, "ai_processing").catch(() => true);
  if (withdrawn) {
    return Response.json(
      {
        error: "External drug label checks are paused while processing consent is off.",
        code: "AI_CONSENT_WITHDRAWN",
      },
      { status: 403 },
    );
  }
  await connectDB();
  const [totalActive, pendingCount] = await Promise.all([
    tenantRepos(userId).medications.countDocuments({ userId, status: "active" }),
    tenantRepos(userId).medications.countDocuments({ userId, status: "pending" }),
  ]);
  // M01: only confirmed-current medicines are scanned. Extracted
  // mentions awaiting confirmation are counted and reported, never
  // silently included or silently dropped.
  const medications = await tenantRepos(userId)
    .medications.find({ userId, status: "active" })
    .select({ name: 1 })
    .sort({ createdAt: -1 })
    .limit(10)
    .lean<Array<{ _id: unknown; name: string }>>();

  const labels = new Map<string, string>();
  const coverage: MedicationCoverage[] = await Promise.all(
    medications.map(async (medication): Promise<MedicationCoverage> => {
      const base = { id: String(medication._id), name: medication.name };
      const safeName = medication.name.trim().replace(/[\\:()+"[\]{}^~*?!&|]/g, "\\$&");
      if (!safeName) return { ...base, state: "unavailable", labelSource: null, labelAsOf: null };
      const encodedName = encodeURIComponent(`"${safeName}"`);
      const query = `(openfda.brand_name:${encodedName}+OR+openfda.generic_name:${encodedName})`;
      try {
        const response = await fetch(
          `https://api.fda.gov/drug/label.json?search=${query}&limit=1`,
          {
            signal: AbortSignal.timeout(5_000),
            next: { revalidate: 86_400 },
          },
        );
        if (response.status === 404) {
          return { ...base, state: "unsupported", labelSource: null, labelAsOf: null };
        }
        if (!response.ok) {
          return { ...base, state: "unavailable", labelSource: null, labelAsOf: null };
        }
        const payload = (await response.json()) as { results?: OpenFdaLabel[] };
        const label = payload.results?.[0];
        if (!label) {
          return { ...base, state: "unsupported", labelSource: null, labelAsOf: null };
        }
        labels.set(
          String(medication._id),
          [
            ...(label.drug_interactions ?? []),
            ...(label.warnings ?? []),
            ...(label.warnings_and_cautions ?? []),
          ].join(" "),
        );
        return {
          ...base,
          state: "checked",
          labelSource: "openFDA",
          labelAsOf: labelAsOfDay(label.effective_time),
        };
      } catch {
        return { ...base, state: "unavailable", labelSource: null, labelAsOf: null };
      }
    }),
  );

  // Interactions are pairwise; with fewer than two checked medicines
  // there is nothing to compare, but coverage still reports honestly.
  const signals =
    medications.length >= 2
      ? matchLabelSignals(
          medications.map((medication) => ({ id: String(medication._id), name: medication.name })),
          labels,
        )
      : [];

  return Response.json({
    signals,
    checkedCount: coverage.filter((c) => c.state === "checked").length,
    consideredCount: medications.length,
    pendingCount,
    coverage,
    truncated: totalActive > 10,
    disclaimer: DISCLAIMER,
  });
}
