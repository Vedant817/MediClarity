import { describe, expect, it } from "vitest";
import {
  applyDeterministicMedicalRepairs,
  extractRepairJson,
  needsLlmTranscriptRepair,
  recoverReportPrecautionRequest,
} from "../src/transcript-repair";
import { isHallucinatedWhisperPhrase } from "../src/transcript-filter";

describe("spoken transcript repair", () => {
  it("recovers a garbled last-reports-and-precautions request", () => {
    const heard =
      "Three to five or four motrophs. And 10, five, last three or four reports. If nine women tell me the precautions in which I should take?";
    expect(recoverReportPrecautionRequest(heard)).toBe(
      "Based on my last three or four reports, what precautions should I take?",
    );
  });

  it("does not invent that intent when reports or precautions are missing", () => {
    expect(recoverReportPrecautionRequest("What is my next appointment?")).toBeNull();
    expect(recoverReportPrecautionRequest("Tell me the precautions")).toBeNull();
  });

  it("normalizes Indian-English lab and medication ASR spellings without swapping drugs", () => {
    expect(applyDeterministicMedicalRepairs("what was my hemo a one c")).toBe("what was my HbA1c");
    expect(applyDeterministicMedicalRepairs("check my creating in and e g f r")).toBe(
      "check my creatinine and eGFR",
    );
    expect(applyDeterministicMedicalRepairs("am I taking met form in and atorva statin")).toBe(
      "am I taking Metformin and Atorvastatin",
    );
    expect(applyDeterministicMedicalRepairs("my vitamin b twelve and vit d 3")).toBe(
      "my Vitamin B12 and Vitamin D3",
    );
    expect(applyDeterministicMedicalRepairs("what about metformin xr", ["Metformin XR"])).toBe(
      "what about Metformin XR",
    );
    expect(applyDeterministicMedicalRepairs("latest t s h and thyro norm")).toBe(
      "latest TSH and Thyronorm",
    );
  });

  it("skips LLM repair on clean queries, emergencies, and turn controls", () => {
    expect(needsLlmTranscriptRepair("What was my latest HbA1c?")).toBe(false);
    expect(needsLlmTranscriptRepair("Explain my cholesterol report simply")).toBe(false);
    expect(needsLlmTranscriptRepair("I have chest pain")).toBe(false);
    expect(needsLlmTranscriptRepair("repeat that")).toBe(false);
    expect(needsLlmTranscriptRepair("yes")).toBe(false);
    expect(needsLlmTranscriptRepair("मेरा हीमोग्लोबिन कितना है?")).toBe(false);
    expect(needsLlmTranscriptRepair("three to five or four motrophs something weird")).toBe(true);
  });

  it("filters known Whisper silence hallucinations", () => {
    expect(isHallucinatedWhisperPhrase("Thanks for watching!")).toBe(true);
    expect(isHallucinatedWhisperPhrase("Subtitles by Amara.org")).toBe(true);
    expect(isHallucinatedWhisperPhrase("Please subscribe.")).toBe(true);
    expect(isHallucinatedWhisperPhrase("What is my hemoglobin?")).toBe(false);
  });

  it("V01: never guesses between confusable spoken numbers (fifteen/fifty)", () => {
    // Deterministic repair must leave ambiguous number words untouched:
    // resolving fifteen-vs-fifty by rule would invent a value. The
    // confirmation/clarification flow owns that decision.
    expect(applyDeterministicMedicalRepairs("my hemo a one c is fifteen")).toBe(
      "my HbA1c is fifteen",
    );
    expect(applyDeterministicMedicalRepairs("my sugar is fifty")).toBe("my sugar is fifty");
    expect(applyDeterministicMedicalRepairs("hemoglobin is 13.2")).toBe("hemoglobin is 13.2");
  });

  it("parses a repair JSON payload from model output", () => {
    expect(extractRepairJson('Sure. {"cleaned":"What was my HbA1c?","confident":true}')).toEqual({
      cleaned: "What was my HbA1c?",
      confident: true,
    });
    expect(extractRepairJson('{"cleaned":"","confident":false}')).toBeNull();
  });
});
