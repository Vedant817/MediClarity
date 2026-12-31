// Shared legacy-excerpt resolution for report list surfaces
// (getReports, dashboard recentReports): rows written before the
// persisted summaryExcerpt field existed derive their excerpt from
// `summary` over a bounded prefix, then backfill once so later
// loads take the excerpt-only fast path. Extracted from the
// getReports route (F-SU-163) so both surfaces share one behavior.
import {
  ENCRYPTED_PHI_FIELDS,
  encryptPhiUpdate,
  getEnvelopeCrypto,
  isFieldEncryptionEnabled,
  tenantRepos,
} from "@/server/repositories";
import { toPlainExcerpt } from "./summary-excerpt.ts";

/** 8K chars is ample headroom for a 220-char excerpt and caps the
 *  regex CPU an unbounded summary could spend on every list load. */
export const LEGACY_SUMMARY_PREFIX_CHARS = 8192;

/**
 * Derive excerpts for legacy rows (no persisted summaryExcerpt) and
 * best-effort backfill them, envelope-encrypted exactly like
 * `summary`. Returns a map of report id -> derived excerpt for the
 * requested ids that were found. Backfill failure never fails the
 * read: the derived excerpt is served regardless and the next load
 * simply re-derives. (Read-repair precedent: report-quota.)
 */
export async function deriveLegacySummaryExcerpts(
  ownerUserId: string,
  ids: unknown[],
): Promise<Map<string, string>> {
  const excerpts = new Map<string, string>();
  if (ids.length === 0) return excerpts;
  const repos = tenantRepos(ownerUserId);
  const legacyRows = await repos.reports
    .find({ _id: { $in: ids }, deletedAt: null })
    .select({ summary: 1 })
    .lean();
  for (const row of legacyRows) {
    excerpts.set(
      String(row._id),
      toPlainExcerpt(
        typeof row.summary === "string" ? row.summary.slice(0, LEGACY_SUMMARY_PREFIX_CHARS) : "",
      ),
    );
  }
  const reportPhiFields =
    ENCRYPTED_PHI_FIELDS.find((spec) => spec.collection === "reports")?.fields ?? [];
  const encrypt = isFieldEncryptionEnabled();
  await Promise.all(
    legacyRows.map(async (row) => {
      const excerpt = excerpts.get(String(row._id));
      if (!excerpt) return;
      try {
        const update = encrypt
          ? await encryptPhiUpdate(
              getEnvelopeCrypto(),
              ownerUserId,
              "reports",
              String(row._id),
              { $set: { summaryExcerpt: excerpt } },
              reportPhiFields,
            )
          : { $set: { summaryExcerpt: excerpt } };
        await repos.reports.updateOne({ _id: row._id }, update as never);
      } catch {
        /* best-effort backfill; derived excerpt already served */
      }
    }),
  );
  return excerpts;
}
