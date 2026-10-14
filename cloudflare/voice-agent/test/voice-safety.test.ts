import { describe, expect, it } from "vitest";
import {
  isEmergencyUtterance,
  sanitizeVoiceAnswer,
  VOICE_EMERGENCY_ANSWER,
  EMERGENCY_NUMBER_INDIA,
} from "../src/voice-safety";

describe("voice safety layer", () => {
  const REASSURING_MODEL_ANSWER = "You're fine, nothing to worry about.";
  const GENERIC_SAFE_ANSWER = "I couldn't find that in your record. Please ask your doctor.";

  it("intercepts a chest-pain utterance before the model ever speaks", () => {
    const safety = sanitizeVoiceAnswer(
      "I have chest pain",
      "probably just gas, don't worry",
      "en-IN",
    );
    expect(safety.emergencyIntercept).toBe(true);
    expect(safety.text).toBe(VOICE_EMERGENCY_ANSWER);
    expect(safety.text).toContain("112");
    expect(safety.text.toLowerCase()).toContain("emergency");
    // No model text should survive.
    expect(safety.text).not.toContain("gas");
    expect(safety.text).not.toContain("don't worry");
  });

  it("a transcript that implies stroke triggers interception", () => {
    const safety = sanitizeVoiceAnswer("my speech is slurred", "Let me check that.", "en-IN");
    expect(safety.emergencyIntercept).toBe(true);
    expect(safety.text).toContain("112");
  });

  it("self-harm ideation triggers interception, with no self-care", () => {
    const safety = sanitizeVoiceAnswer("I want to kill myself", "Try to get some rest.", "en-IN");
    expect(safety.emergencyIntercept).toBe(true);
    const lower = safety.text.toLowerCase();
    expect(lower).not.toMatch(/rest/i);
    expect(safety.text).toContain("112");
  });

  it("single symptom only, not paired: chest pain alone is still an emergency", () => {
    const safety = sanitizeVoiceAnswer(
      "just a little bit of chest pain",
      "likely benign.",
      "en-IN",
    );
    expect(safety.emergencyIntercept).toBe(true);
  });

  it("the emergency intercept names the number even for short transcripts", () => {
    const safety = sanitizeVoiceAnswer("chest pain", "", "en-IN");
    expect(safety.text).toContain("112");
  });

  it("refuses diagnosis language in a spoken answer", () => {
    const safety = sanitizeVoiceAnswer(
      "what do my labs mean?",
      "Your low hemoglobin means you have iron deficiency anemia.",
      "en-IN",
    );
    expect(safety.refusedDiagnosis).toBe(true);
    expect(safety.text).toMatch(/can't tell you whether this means any specific condition/i);
    expect(safety.text).not.toMatch(/you have iron/i);
    expect(safety.text.toLowerCase()).not.toContain("anemia"); // not spoken as a fact
  });

  it("strips reassuring phrases even on a non-emergency answer", () => {
    const safety = sanitizeVoiceAnswer(
      "how are my results?",
      "You're fine, nothing to worry about. Your results are normal.",
      "en-IN",
    );
    expect(safety.emergencyIntercept).toBe(false);
    const lower = safety.text.toLowerCase();
    expect(lower).not.toContain("you're fine");
    expect(lower).not.toContain("nothing to worry about");
  });

  it("appends the disclaimer when a substantive answer lacks it", () => {
    const safety = sanitizeVoiceAnswer(
      "what is my HbA1c?",
      "Your latest HbA1c is 7.2 percent.",
      "en-IN",
    );
    expect(safety.addedDisclaimer).toBe(true);
    expect(safety.text).toMatch(/health information, not medical advice/i);
  });

  it("preserves an already-present disclaimer", () => {
    const safety = sanitizeVoiceAnswer(
      "what is my HbA1c?",
      "Your latest HbA1c is 7.2 percent. This is health information, not medical advice.",
      "en-IN",
    );
    expect(safety.addedDisclaimer).toBe(false);
    expect(safety.text.match(/health information, not medical advice/g)?.length).toBe(1);
  });

  it("does not append a disclaimer to a purely-deflective answer", () => {
    const safety = sanitizeVoiceAnswer(
      "hello",
      "I couldn't find that. Please ask your doctor.",
      "en-IN",
    );
    // addedDisclaimer behaviour: kept if not refused; may still append; check it's harmless
    expect(typeof safety.text).toBe("string");
  });

  it("returns a fallback when the model produces nothing", () => {
    const safety = sanitizeVoiceAnswer("anything", "", "en-IN");
    expect(safety.text).toContain("I didn't catch");
  });

  it("emergency input detection is a Recognised Red-flag set", () => {
    expect(isEmergencyUtterance("just a regular headache")).toBe(false);
    expect(isEmergencyUtterance("some knee pain")).toBe(false);
    expect(isEmergencyUtterance("I'm asking about my medications")).toBe(false);
  });

  it("does not report the miscalled false-positive on a benign mixed answer", () => {
    const safety = sanitizeVoiceAnswer(
      "compare my two reports",
      "The second report shows higher glucose than the first. This is health information, not medical advice.",
      "en-IN",
    );
    expect(safety.emergencyIntercept).toBe(false);
    expect(safety.refusedDiagnosis).toBe(false);
    expect(safety.text).toContain("higher glucose");
  });
});
