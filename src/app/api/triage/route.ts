import { logger } from "@/lib/logger";
import { auth } from "@clerk/nextjs/server";
import { AiProviderKilledError, getLLM, isAiTaskKilled } from "@/lib/llm";
import { AiBudgetExceededError, AiConsentWithdrawnError, consumeAiBudget } from "@/lib/ai-budget";
import { rateLimit } from "@/lib/rate-limit";
import {
  applyDeterministicSafetyRules,
  deterministicEmergencyResponse,
  EMERGENCY_NUMBER_INDIA,
  TRIAGE_RULESET_VERSION,
  triageInputSchema,
  triageResultSchema,
} from "@/lib/triage";
import { getEntitlements } from "@/lib/entitlements";

function responseText(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content))
    return content
      .map((part) => (typeof part === "string" ? part : (part as { text?: string }).text || ""))
      .join("");
  return String(content ?? "");
}

function jsonObject(text: string): unknown {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end < start) throw new Error("Triage model did not return JSON");
  return JSON.parse(text.slice(start, end + 1));
}

export async function POST(request: Request) {
  const { userId } = await auth();
  if (!userId) return Response.json({ error: "Unauthorized" }, { status: 401 });
  const limit = rateLimit(`triage:${userId}`, { capacity: 30, refillPerMinute: 30 });
  if (!limit.ok) {
    return Response.json(
      { error: "Too many requests. Please wait a moment and try again.", code: "RATE_LIMITED" },
      { status: 429, headers: { "Retry-After": String(limit.retryAfterSeconds) } },
    );
  }
  const input = triageInputSchema.safeParse(await request.json().catch(() => null));
  if (!input.success) return Response.json({ error: "Invalid triage input" }, { status: 400 });

  // Escalation is decided by the input, not by the model - and not by
  // the paywall. A red-flag description must return emergency copy on
  // every plan: gating this behind Pro would tell a free user with
  // chest pain to upgrade instead of calling emergency services.
  // (Found in live QA 2026-12-29: free-plan triage returned 402 for
  // "chest pain, breathlessness".) The deterministic path is also
  // model-free, so it costs no budget and no network latency.
  const emergency = deterministicEmergencyResponse(input.data);
  if (emergency) {
    return Response.json({
      ...emergency,
      rulesetVersion: TRIAGE_RULESET_VERSION,
      source: "deterministic-red-flag",
    });
  }

  if (!(await getEntitlements(userId)).triage) {
    return Response.json(
      { error: "Care direction requires Pro", upgradeUrl: "/pricing" },
      { status: 402 },
    );
  }

  const prompt = `You are a conservative health triage assistant, not a doctor. Never diagnose or say the user has a disease.
Return JSON only with: urgency (low|medium|high), timeframe, specialist, redFlags (string[]), selfCare (string[]), disclaimer.
Escalate possible emergencies. Never use reassuring language: do not say "nothing to worry about", "you're fine", "this is common", "no action needed", or "don't worry" anywhere, including in selfCare. A patient cannot tell the difference between "your symptoms are fine" and "this app has assessed you", so the wording must never imply a clinical judgement you are not permitted to make.
Never name a condition, disease, or possible cause of the symptoms.
Symptoms: ${JSON.stringify(input.data.symptoms)}
Age: ${input.data.age ?? "not provided"}; sex: ${input.data.sex ?? "not provided"}
Abnormal lab labels: ${JSON.stringify(input.data.abnormalLabs)}
The disclaimer must state that this is information only, not medical advice or diagnosis.`;

  // (Red-flag escalation already returned above, before the paywall
  // and before any model call.)

  try {
    if (isAiTaskKilled("triage")) throw new AiProviderKilledError("triage");
    await consumeAiBudget(userId, 1);
    const result = await getLLM("triage").invoke(prompt);
    const parsed = triageResultSchema.parse(jsonObject(responseText(result.content)));
    return Response.json(applyDeterministicSafetyRules(input.data, parsed));
  } catch (error) {
    if (error instanceof AiConsentWithdrawnError) {
      return Response.json(
        { error: "AI processing is turned off in your privacy settings.", code: error.code },
        { status: 403 },
      );
    }
    if (error instanceof AiBudgetExceededError) {
      return Response.json(
        { error: "You have reached this month's AI limit.", code: error.code },
        { status: 429 },
      );
    }
    if (error instanceof AiProviderKilledError) {
      return Response.json(
        {
          status: "unavailable",
          error: `Care direction is temporarily unavailable. If symptoms are severe, sudden, or worsening, contact ${EMERGENCY_NUMBER_INDIA} or your local emergency number now.`,
          disclaimer: "No clinical assessment was generated.",
          code: error.code,
        },
        { status: 503 },
      );
    }
    logger.error({ err: error }, "Triage generation failed");
    return Response.json(
      {
        status: "unavailable",
        error: `Care direction is temporarily unavailable. If symptoms are severe, sudden, or worsening, contact ${EMERGENCY_NUMBER_INDIA} or your local emergency number now.`,
        disclaimer: "No clinical assessment was generated.",
      },
      { status: 503 },
    );
  }
}
