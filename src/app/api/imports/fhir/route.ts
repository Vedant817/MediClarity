import { auth } from "@clerk/nextjs/server";
import { NextResponse } from "next/server";
import connectDB from "@/lib/db";
import { appendAuditEvent } from "@/lib/audit-log";
import { featureDisabledResponse, isFeatureEnabled } from "@/lib/features";
import {
  compareSourceRevision,
  FhirImportError,
  importFhirBundle,
} from "@/lib/interop/fhir-import";
import { resolveSubject, SubjectAccessError } from "@/lib/subject";
import { toPlainExcerpt } from "@/lib/summary-excerpt";
import { tenantRepos } from "@/server/repositories";

export const runtime = "nodejs";

/**
 * F12 FHIR import (subject-bound): parse a FHIR R4 Bundle and store
 * its Observations as a NEW imported report under the resolved
 * subject. Identity/revision dedupe applies within the bundle
 * (parser) and against already-imported rows for this subject:
 * same identity at same-or-higher stored revision is skipped as a
 * duplicate; a higher source revision imports as a distinct row
 * (amendments stay distinct, never merged or overwritten).
 * Write-resolved: grantees cannot import. Behind FEATURE_FAMILY_VAULT.
 */
export async function POST(request: Request) {
  if (!isFeatureEnabled("familyVault")) return featureDisabledResponse("familyVault");
  const { userId } = await auth();
  if (!userId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  await connectDB();
  let subject: Awaited<ReturnType<typeof resolveSubject>>;
  try {
    subject = await resolveSubject(userId, new URL(request.url).searchParams.get("profile"), {
      forWrite: true,
    });
  } catch (error) {
    if (error instanceof SubjectAccessError) {
      return NextResponse.json({ error: "Not found" }, { status: 404 });
    }
    throw error;
  }
  const dataOwnerId = subject.subjectOwnerUserId;
  const storageProfileId =
    subject.vaultEnabled && !subject.isSelf ? subject.subjectProfileId : null;
  const repos = tenantRepos(dataOwnerId);

  const raw = await request.text();
  let parsed;
  try {
    parsed = importFhirBundle(raw);
  } catch (error) {
    if (error instanceof FhirImportError) {
      return NextResponse.json({ error: error.message, code: error.code }, { status: 400 });
    }
    throw error;
  }
  if (parsed.labs.length === 0) {
    return NextResponse.json({
      imported: 0,
      skippedDuplicates: [],
      parserSkipped: parsed.skipped,
      totalEntries: parsed.totalEntries,
    });
  }

  // Existing-row dedupe for this subject by source identity.
  const identities = parsed.labs.map((l) => l.sourceIdentity);
  const existing = await repos.labs
    .find({ userId: dataOwnerId, fhirSourceIdentity: { $in: identities } })
    .select("fhirSourceIdentity fhirSourceRevision")
    .lean();
  const maxRevisionByIdentity = new Map<string, string>();
  for (const row of existing) {
    const current = maxRevisionByIdentity.get(row.fhirSourceIdentity as string);
    const revision = row.fhirSourceRevision ?? "1";
    if (current === undefined || compareSourceRevision(revision, current) > 0) {
      maxRevisionByIdentity.set(row.fhirSourceIdentity as string, revision);
    }
  }
  const skippedDuplicates: string[] = [];
  const toImport = parsed.labs.filter((lab) => {
    const existingRevision = maxRevisionByIdentity.get(lab.sourceIdentity);
    if (
      existingRevision !== undefined &&
      compareSourceRevision(lab.sourceRevision, existingRevision) <= 0
    ) {
      skippedDuplicates.push(lab.sourceIdentity);
      return false;
    }
    return true;
  });

  if (toImport.length === 0) {
    return NextResponse.json({
      imported: 0,
      skippedDuplicates,
      parserSkipped: parsed.skipped,
      totalEntries: parsed.totalEntries,
    });
  }

  const earliest = toImport.reduce(
    (min, l) => (l.date.getTime() < min.getTime() ? l.date : min),
    toImport[0].date,
  );
  const importSummary = `Imported FHIR bundle (${parsed.bundleType}) — ${toImport.length} result${toImport.length === 1 ? "" : "s"} preserved as received. Originals are external to MediClarity.`;
  const report = await repos.reports.create({
    userId: dataOwnerId,
    profileId: storageProfileId,
    fileUrl: "",
    summary: importSummary,
    summaryExcerpt: toPlainExcerpt(importSummary),
    ocr: "Imported via FHIR bundle (no local original).",
    sourceLab: toImport.find((l) => l.sourceLab)?.sourceLab,
    reportDate: earliest,
    labsVersion: 0,
    summaryLabsVersion: 0,
  });

  await repos.labs.insertMany(
    toImport.map((lab) => ({
      test: lab.test,
      canonicalName: lab.canonicalName,
      value: lab.value,
      ...(lab.unit ? { unit: lab.unit } : {}),
      ...(lab.ucumUnit ? { ucumUnit: lab.ucumUnit } : {}),
      ...(lab.canonicalValue !== undefined ? { canonicalValue: lab.canonicalValue } : {}),
      ...(lab.refMin !== undefined ? { refMin: lab.refMin } : {}),
      ...(lab.refMax !== undefined ? { refMax: lab.refMax } : {}),
      ...(lab.refText ? { refText: lab.refText } : {}),
      flag: lab.flag,
      ...(lab.flagAsPrinted ? { flagAsPrinted: lab.flagAsPrinted } : {}),
      ...(lab.flagDiscrepancy !== undefined ? { flagDiscrepancy: lab.flagDiscrepancy } : {}),
      valueGrounded: lab.valueGrounded,
      date: lab.date,
      source: "fhir",
      ...(lab.sourceLab ? { sourceLab: lab.sourceLab } : {}),
      ...(lab.loinc ? { loinc: lab.loinc, loincReview: lab.loincReview } : {}),
      ...(lab.localCode ? { localCode: lab.localCode } : {}),
      ...(lab.codingProvenance ? { codingProvenance: lab.codingProvenance } : {}),
      original: lab.original,
      referenceRangeSource: lab.referenceRangeSource,
      normalization: lab.normalization,
      userId: dataOwnerId,
      profileId: storageProfileId,
      reportId: report._id,
      fhirSourceIdentity: lab.sourceIdentity,
      fhirSourceRevision: lab.sourceRevision,
    })),
  );

  await appendAuditEvent({
    scope: dataOwnerId,
    actorId: userId,
    action: "upload",
    resourceType: "fhirImport",
    resourceId: String(report._id),
    metadata: { imported: toImport.length, skippedDuplicates: skippedDuplicates.length },
  }).catch(() => undefined);

  return NextResponse.json(
    {
      reportId: String(report._id),
      imported: toImport.length,
      skippedDuplicates,
      parserSkipped: parsed.skipped,
      totalEntries: parsed.totalEntries,
    },
    { status: 201 },
  );
}
