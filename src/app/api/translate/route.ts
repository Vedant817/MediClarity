import { logger } from "@/lib/logger";
import { auth } from "@clerk/nextjs/server";
import { HumanMessage, SystemMessage } from "@langchain/core/messages";
import { NextRequest, NextResponse } from "next/server";
import { aiDisclaimer, ensureDisclaimer } from "@/lib/disclaimers";
import {
  maskClinicalTokens,
  restoreAndVerifyClinicalTokens,
  TranslationIntegrityError,
} from "@/lib/expansion/translation-mask";
import { AiProviderKilledError, getLLM, isAiTaskKilled, llmContentToText } from "@/lib/llm";
import { AiBudgetExceededError, AiConsentWithdrawnError, consumeAiBudget } from "@/lib/ai-budget";
import { isFeatureEnabled } from "@/lib/features";
import { verifyMeaningMarkers } from "@/lib/language-access";
import { rateLimit } from "@/lib/rate-limit";

export const runtime = "nodejs";

const disclaimer = aiDisclaimer("chat");
const supportedLanguages: Record<string, string> = {
  en: "English",
  hi: "Hindi",
  bn: "Bengali",
  ta: "Tamil",
  te: "Telugu",
  mr: "Marathi",
  gu: "Gujarati",
  kn: "Kannada",
  ml: "Malayalam",
  pa: "Punjabi",
  es: "Spanish",
  ar: "Arabic",
  pt: "Portuguese",
  fr: "French",
};

export async function POST(req: NextRequest) {
  const languageAccess = isFeatureEnabled("languageAccess");
  let requestedText = "";
  try {
    const { userId } = await auth();
    if (!userId) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    const limit = rateLimit(`translate:${userId}`, { capacity: 30, refillPerMinute: 30 });
    if (!limit.ok) {
      return NextResponse.json(
        { error: "Too many translation requests. Please wait a moment.", code: "RATE_LIMITED" },
        { status: 429, headers: { "Retry-After": String(limit.retryAfterSeconds) } },
      );
    }

    const body = await req.json().catch(() => null);
    if (!body || typeof body !== "object") {
      return NextResponse.json({ error: "Invalid translation request" }, { status: 400 });
    }
    const { text, targetLang } = body as { text?: unknown; targetLang?: unknown };
    // F11: Hinglish (Hindi in Roman script) is a distinct target from
    // Hindi, enabled only behind FEATURE_LANGUAGE_ACCESS. Voice keeps
    // its own mapping (hinglish deliberately does not resolve to hi-IN).
    const languageName =
      typeof targetLang === "string"
        ? (supportedLanguages[targetLang] ??
          (languageAccess && targetLang === "hinglish"
            ? "Hinglish (Hindi mixed with English, written in Roman script)"
            : null))
        : null;
    if (
      typeof text !== "string" ||
      !text.trim() ||
      text.length > 50_000 ||
      typeof targetLang !== "string" ||
      !languageName
    ) {
      return NextResponse.json({ error: "Invalid translation request" }, { status: 400 });
    }
    requestedText = text.trim();

    if (isAiTaskKilled("translate")) throw new AiProviderKilledError("translate");
    await consumeAiBudget(userId, 1);

    // Protect all numbers, units, reference ranges, dates, and codes with
    // immutable placeholders so translation cannot alter a clinical value.
    const { maskedText, tokens } = maskClinicalTokens(text.trim(), { enabled: true });
    const model = getLLM("translate");
    const result = await model.invoke([
      new SystemMessage(
        "You are a careful medical translator. Translate faithfully without adding findings, diagnoses, advice, commentary, or extra formatting. Preserve every placeholder token like [[MC_T0]] verbatim and unchanged. Return only translated text.",
      ),
      new HumanMessage(
        `Translate the following medical summary and its safety disclaimer into ${languageName}. Keep every [[MC_T*]] placeholder verbatim.${targetLang === "hinglish" ? " Write in Hinglish: Hindi words mixed with English, in Roman (Latin) script — do not use Devanagari." : ""}\n\nMEDICAL SUMMARY:\n${maskedText}\n\nSAFETY DISCLAIMER:\n${disclaimer}`,
      ),
    ]);
    const rawTranslated = llmContentToText(result.content).trim();
    if (!rawTranslated) {
      throw new Error("AI provider returned an empty translation");
    }

    const restored =
      tokens.length > 0
        ? restoreAndVerifyClinicalTokens(rawTranslated, tokens, { enabled: true })
        : rawTranslated;

    // F11 hardened check (flag-gated): negation/uncertainty must
    // survive translation, not just numbers. Verified against the
    // pre-disclaimer text so the appended English disclaimer cannot
    // mask a dropped "not" in the body.
    let meaningMarkers: "verified" | "skipped" | null = null;
    if (languageAccess) {
      const apiNotice = aiDisclaimer("api");
      const preDisclaimer = restored.endsWith(apiNotice)
        ? restored.slice(0, -apiNotice.length)
        : restored;
      const report = verifyMeaningMarkers(requestedText, preDisclaimer, targetLang);
      if (!report.ok) {
        return NextResponse.json(
          {
            error:
              "Translation changed the meaning of the original (a negation or uncertainty marker was lost) and was blocked for safety. Please view the original text.",
            code: "TRANSLATION_INTEGRITY_FAILED",
            issues: report.issues,
            originalText: requestedText,
          },
          { status: 422 },
        );
      }
      meaningMarkers = report.skipped ? "skipped" : "verified";
    }

    const translatedText = ensureDisclaimer(restored, "chat");

    return NextResponse.json(
      {
        translatedText,
        ...(languageAccess
          ? {
              integrity: {
                tokensVerified: tokens.length,
                meaningMarkers,
                targetLang,
              },
            }
          : {}),
      },
      { status: 200 },
    );
  } catch (error) {
    if (error instanceof TranslationIntegrityError) {
      return NextResponse.json(
        {
          error:
            "Translation altered a numeric value or unit and was blocked for safety. Please view the original text.",
          code: "TRANSLATION_INTEGRITY_FAILED",
          // F11: hand the original back so clients can show it
          // side-by-side with the failure explanation.
          ...(languageAccess && requestedText ? { originalText: requestedText } : {}),
        },
        { status: 422 },
      );
    }
    if (error instanceof AiConsentWithdrawnError) {
      return NextResponse.json(
        { error: "AI processing is turned off in your privacy settings.", code: error.code },
        { status: 403 },
      );
    }
    if (error instanceof AiBudgetExceededError) {
      return NextResponse.json(
        { error: "You have reached this month's AI limit.", code: error.code },
        { status: 429 },
      );
    }
    if (error instanceof AiProviderKilledError) {
      return NextResponse.json(
        { error: "AI translation is temporarily unavailable.", code: error.code },
        { status: 503 },
      );
    }
    logger.error({ err: error }, "Translation Error:");
    return NextResponse.json({ error: "Failed to translate" }, { status: 500 });
  }
}
