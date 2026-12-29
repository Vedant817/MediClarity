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
};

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
  const totalActive = await tenantRepos(userId).medications.countDocuments({
    userId,
    status: "active",
  });
  const medications = await tenantRepos(userId)
    .medications.find({ userId, status: "active" })
    .select({ name: 1 })
    .limit(10)
    .lean<Array<{ _id: unknown; name: string }>>();
  // Interactions are pairwise: with fewer than two active medicines there is
  // nothing to compare, so skip the external label lookups entirely.
  if (medications.length < 2)
    return Response.json({
      signals: [],
      checkedCount: medications.length,
      truncated: totalActive > 10,
      disclaimer:
        "Label text matching is not a complete interaction check. Do not start, stop, or change medication without a pharmacist or clinician.",
    });

  const labels = new Map<string, string>();
  await Promise.all(
    medications.map(async (medication) => {
      const safeName = medication.name.trim().replace(/[\\:()+"[\]{}^~*?!&|]/g, "\\$&");
      if (!safeName) return;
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
        if (!response.ok) return;
        const payload = (await response.json()) as { results?: OpenFdaLabel[] };
        const label = payload.results?.[0];
        labels.set(
          String(medication._id),
          [
            ...(label?.drug_interactions ?? []),
            ...(label?.warnings ?? []),
            ...(label?.warnings_and_cautions ?? []),
          ].join(" "),
        );
      } catch {
        // A failed lookup contributes no label; the check stays incomplete.
      }
    }),
  );
  const signals = matchLabelSignals(
    medications.map((medication) => ({ id: String(medication._id), name: medication.name })),
    labels,
  );

  return Response.json({
    signals,
    checkedCount: medications.length,
    truncated: totalActive > 10,
    disclaimer:
      "Label text matching is not a complete interaction check. Do not start, stop, or change medication without a pharmacist or clinician.",
  });
}
