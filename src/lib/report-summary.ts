import { getLLM, invokeWithRetry } from "@/lib/llm";
import { llmMessageText } from "@/lib/lab-extraction";

const patientFriendlyPrompt = (text: string) => `
You are a health-information assistant, not a doctor. Explain the supplied medical report in simple language. Do not diagnose, prescribe, or invent facts. Never name a condition, disease, deficiency, or possible cause for any finding. When the report does not contain an answer, say so plainly.

Structure the response as:
1. What this report was for
2. Main findings
3. What the report literally states and questions to ask a clinician
4. Key takeaways

End exactly with: "For information only, not medical advice. Discuss results and reference ranges with a qualified clinician."

Report content:
"""${text}"""
`;

export async function summarizeReport(text: string): Promise<string> {
  const message = await invokeWithRetry(() =>
    getLLM("summary").invoke(patientFriendlyPrompt(text)),
  );
  const summary = llmMessageText(message).trim();
  if (!summary) throw new Error("The model returned an empty summary");

  // N4: the disclaimer is the only thing standing between this text and a
  // patient. The prompt asks for it, but a model can drop it, so the
  // application checks on the way out.
  const disclaimer =
    "For information only, not medical advice. Discuss results and reference ranges with a qualified clinician.";
  if (!summary.toLowerCase().includes(disclaimer.toLowerCase())) {
    return summary + "\\n\\n" + disclaimer;
  }
  return summary;
}
