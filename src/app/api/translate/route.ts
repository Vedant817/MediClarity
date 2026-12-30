import { logger } from "@/lib/logger";
import { auth } from "@clerk/nextjs/server";
import { HumanMessage, SystemMessage } from "@langchain/core/messages";
import { NextRequest, NextResponse } from "next/server";
import { aiDisclaimer } from "@/lib/disclaimers";
import { AiProviderKilledError, getLLM, llmContentToText } from "@/lib/llm";
import { AiBudgetExceededError, AiConsentWithdrawnError, consumeAiBudget } from "@/lib/ai-budget";

export const runtime = "nodejs";

const disclaimer = aiDisclaimer("chat");
const supportedLanguages: Record<string, string> = {
  en: "English",
  hi: "Hindi",
  pa: "Punjabi",
  es: "Spanish",
  ar: "Arabic",
  pt: "Portuguese",
  fr: "French",
};

export async function POST(req: NextRequest) {
  try {
    const { userId } = await auth();
    if (!userId) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const body = await req.json();
    const { text, targetLang } = body;
    if (
      typeof text !== "string" ||
      !text.trim() ||
      text.length > 50_000 ||
      typeof targetLang !== "string" ||
      !supportedLanguages[targetLang]
    ) {
      return NextResponse.json({ error: "Invalid translation request" }, { status: 400 });
    }

    await consumeAiBudget(userId, 1);
    const model = getLLM("translate");
    const result = await model.invoke([
      new SystemMessage(
        "You are a careful medical translator. Translate faithfully without adding findings, diagnoses, advice, commentary, or extra formatting. Return only translated text.",
      ),
      new HumanMessage(
        `Translate the following medical summary and its safety disclaimer into ${supportedLanguages[targetLang]}.\n\nMEDICAL SUMMARY:\n${text.trim()}\n\nSAFETY DISCLAIMER:\n${disclaimer}`,
      ),
    ]);
    const translatedText = llmContentToText(result.content).trim();
    if (!translatedText) {
      throw new Error("AI provider returned an empty translation");
    }

    return NextResponse.json({ translatedText }, { status: 200 });
  } catch (error) {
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
