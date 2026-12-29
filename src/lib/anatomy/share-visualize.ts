import { suggestOrgans, type LabSignal } from "./organ-keywords.ts";
/**
 * Recompute only from fields visible to the recipient. An owner's OCR,
 * legacy evidence and generated summary cannot establish a precise location.
 */
export function resolvePublicVisualizations(
  report: { summary?: string | null },
  labs: LabSignal[],
) {
  return suggestOrgans(labs, report?.summary ?? "", false);
}
