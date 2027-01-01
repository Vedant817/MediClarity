import { auth } from "@clerk/nextjs/server";
import { NextResponse } from "next/server";
import connectDB from "@/lib/db";
import { formatPacketRange } from "@/lib/doctor-packet";
import { featureDisabledResponse, isFeatureEnabled } from "@/lib/features";
import {
  explainAtLevel,
  findGlossaryCandidates,
  getGlossaryEntryBySlug,
  GLOSSARY_LEVELS,
  listGlossaryEntries,
  type GlossaryLevel,
} from "@/lib/glossary";
import { tenantRepos } from "@/server/repositories";

export const runtime = "nodejs";

const SUGGESTED_QUESTIONS = [
  "What does this result mean for me?",
  "Should this test be repeated, and when?",
  "Does anything about the range printed on my report matter here?",
];

/**
 * F07 glossary (Stage 3): reviewed general education plus — kept in
 * a separate block — the caller's own latest result for that term
 * with the range their lab printed (or the not-provided copy).
 * Education never carries a reference range; personal context is
 * owner-scoped and absent for terms the caller has no record of.
 */
export async function GET(request: Request) {
  if (!isFeatureEnabled("glossary")) return featureDisabledResponse("glossary");
  const { userId } = await auth();
  if (!userId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const params = new URL(request.url).searchParams;
  const term = params.get("term")?.trim() ?? "";
  const levelParam = params.get("level")?.trim() ?? "standard";
  if (!(GLOSSARY_LEVELS as readonly string[]).includes(levelParam)) {
    return NextResponse.json({ error: "Invalid level" }, { status: 400 });
  }
  const level = levelParam as GlossaryLevel;
  const lang = (params.get("lang")?.trim() || "en").toLowerCase();
  if (!/^[a-z]{2}(-[a-z]{2})?$/.test(lang)) {
    return NextResponse.json({ error: "Invalid lang" }, { status: 400 });
  }

  await connectDB();
  const repos = tenantRepos(userId);

  if (!term) {
    return NextResponse.json({
      entries: listGlossaryEntries().map((entry) => ({
        slug: entry.slug,
        term: entry.term,
        fullName: entry.fullName,
        aliases: entry.aliases,
        canonicalNames: entry.canonicalNames,
        languages: entry.languages,
        source: entry.source,
        review: entry.review,
      })),
      coverage: {
        scopeNote:
          "Browse list of reviewed general-education terms. Personal results appear only when you search a specific term.",
      },
    });
  }

  const candidates = findGlossaryCandidates(term);
  const withPersonal = await Promise.all(
    candidates.map(async (candidate) => {
      const entry = candidate.entry;
      const explanation = entry ? explainAtLevel(entry, level) : null;
      const languageAvailable = entry ? entry.languages.includes(lang) : false;

      let personal: Record<string, unknown> | null = null;
      if (candidate.canonicalNames.length > 0) {
        const latest = await repos.labs
          .find({ userId, canonicalName: { $in: candidate.canonicalNames } })
          .select("_id reportId canonicalName value unit flag date refMin refMax")
          .sort({ date: -1, _id: -1 })
          .limit(1)
          .lean()
          .then((rows) => rows[0] ?? null);
        if (latest) {
          const notProvided = latest.refMin == null && latest.refMax == null;
          personal = {
            labId: String(latest._id),
            reportId: String(latest.reportId),
            canonicalName: latest.canonicalName,
            value: latest.value,
            unit: latest.unit ?? null,
            flag: latest.flag ?? null,
            date: latest.date ? new Date(latest.date).toISOString() : null,
            rangeState: notProvided ? "not-provided" : "printed",
            rangeLabel: formatPacketRange({
              test: "",
              value: "",
              refMin: latest.refMin ?? null,
              refMax: latest.refMax ?? null,
              flag: latest.flag ?? "normal",
            }),
          };
        }
      }

      return {
        kind: candidate.kind,
        term:
          entry?.term ?? candidate.analyte?.displayName ?? candidate.analyte?.canonicalName ?? term,
        fullName:
          entry?.fullName ??
          candidate.analyte?.loincLongName ??
          candidate.analyte?.canonicalName ??
          term,
        explanation: entry
          ? {
              text: explanation!.text,
              levelUsed: explanation!.levelUsed,
              levelNote: explanation!.levelNote,
              language: languageAvailable ? lang : "en",
              languageNote: languageAvailable
                ? null
                : `Not yet available in ${lang}; showing English.`,
              commonlyPrintedUnits: entry.commonlyPrintedUnits,
              source: entry.source,
              review: entry.review,
            }
          : null,
        educationNote: entry
          ? "General information from MediClarity's reviewed explainers — not your result. No range stated here replaces the range your lab printed on your report."
          : "This test is recognised, but a reviewed explanation is not published yet. Your own results below still come from your reports.",
        analyte: candidate.analyte
          ? {
              canonicalName: candidate.analyte.canonicalName,
              displayName: candidate.analyte.displayName,
              loincLongName: candidate.analyte.loincLongName ?? null,
              localCode: candidate.analyte.localCode,
            }
          : null,
        personal,
        relatedTerms: (entry?.relatedTerms ?? []).flatMap((slug) => {
          const related = getGlossaryEntryBySlug(slug);
          return related ? [{ slug: related.slug, term: related.term }] : [];
        }),
        suggestedQuestions: candidate.analyte || entry ? SUGGESTED_QUESTIONS : [],
      };
    }),
  );

  return NextResponse.json({
    term,
    level,
    lang,
    candidates: withPersonal,
    coverage: {
      matched: withPersonal.length,
      scopeNote:
        "Education is general and reviewed; your latest result (when shown) is from your own reports and carries the range your lab printed.",
    },
  });
}
