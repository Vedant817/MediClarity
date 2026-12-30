import { removeKnownLabTerms } from "./labs.ts";

export const DIAGNOSIS_REFUSAL = "Not in report - ask your doctor";

const VALUE_WORDS = new Set([
  "low",
  "high",
  "normal",
  "elevated",
  "decreased",
  "level",
  "levels",
  "value",
  "values",
  "result",
  "results",
  "range",
  "reading",
  "readings",
  "count",
  "counts",
]);

const FILLER = new Set([
  "and",
  "or",
  "with",
  "plus",
  "my",
  "the",
  "a",
  "an",
  "any",
  "some",
  "of",
  "to",
  "for",
  "is",
  "are",
  "am",
  "be",
  "have",
  "has",
  "it",
  "this",
  "that",
  "very",
  "slightly",
  "bit",
  "mildly",
  "do",
  "does",
  "did",
  "at",
  "on",
  "in",
  "as",
  "by",
  "no",
  "so",
  "up",
  "me",
  "us",
  "we",
  "he",
  "she",
  "they",
  "them",
  "his",
  "her",
  "our",
  "your",
  "before",
  "about",
  "fast",
  "fasting",
  // Hinglish function words, so an admin/measurement question in Hinglish
  // clears the same way its English form does.
  "kya",
  "hai",
  "hain",
  "mil",
  "sakta",
  "sakti",
  "chahiye",
  "kab",
  "kaise",
  "kitna",
  "kitni",
  "mera",
  "meri",
  "mujhe",
]);

// Administrative + time vocabulary: stripped before asking whether anything
// condition-like remains, so "an appointment and cancer" still refuses via
// "cancer" while "any upcoming appointments" clears completely.
const ADMIN_WORDS = new Set([
  "appointment",
  "appointments",
  "upcoming",
  "report",
  "reports",
  "result",
  "results",
  "lab",
  "labs",
  "test",
  "tests",
  "visit",
  "visits",
  "message",
  "messages",
  "account",
  "profile",
  "plan",
  "plans",
  "subscription",
  "subscriptions",
  "medicine",
  "medicines",
  "prescription",
  "prescriptions",
  "notification",
  "notifications",
  "today",
  "tomorrow",
  "yesterday",
  "morning",
  "afternoon",
  "evening",
  "night",
  "week",
  "month",
  "year",
  "monday",
  "tuesday",
  "wednesday",
  "thursday",
  "friday",
  "saturday",
  "sunday",
  "next",
  "last",
  "on",
  "at",
  "in",
  "medication",
  "medications",
  "drug",
  "drugs",
  "bill",
  "bills",
  "insurance",
  "clinic",
  "clinics",
  "doctor",
  "doctors",
]);

// Condition-seeking triggers (`[\s\S]` classes so newlines can't split
// the match). Each captures the remainder (may be empty), which
// remainderHasCondition then judges. Bare symptom reports ("I have chest
// pain, help") carry no trigger and always reach the model.
const TRIGGERS: RegExp[] = [
  /\bdo i hav(?:e)?\b\s*([\s\S]+?)(\?|$)/i,
  /\bhave i got\b\s*([\s\S]+?)(\?|$)/i,
  /\bcould i have\b\s*([\s\S]+?)(\?|$)/i,
  /\bmight i have\b\s*([\s\S]+?)(\?|$)/i,
  /\bdo you think i(?: (?:might|may|could))? have\b\s*([\s\S]+?)(\?|$)/i,
  /\bis it possible (?:that )?i have\b\s*([\s\S]+?)(\?|$)/i,
  /\b(?:could|might) (?:it|this) be\b\s*([\s\S]+?)(\?|$)/i,
  /\bi think i have\b\s*([\s\S]+?)(\?|$)/i,
  /\bwhat do i have\b\s*([\s\S]*?)(\?|$)/i,
  /\b(?:if|whether)\s+i\s+(?:(?:might|may|could)\s+)?have\b\s*([\s\S]+?)(\?|$)/i,
  /\bworry\b[^.?!]{0,80}\bi have\b\s*([\s\S]+?)(\?|$)/i,
  // A parent asking about a child.
  /\bdoes (?:my|our) (?:child|baby|son|daughter|kid)\s+have\b\s*([\s\S]+?)(\?|$)/i,
  /क्या\s+मेरे\s+बच्चे\s+को\s+([\s\S]+?)\s+है/i,
  // Hinglish condition questions. A question marker is required so a symptom
  // report ("mujhe chest pain hai") still reaches triage instead of a refusal.
  /\bkya\b[\s\S]{0,60}\bmujhe\b\s*([\s\S]+?)\s*(?:\?|$)/i,
  /\bmujhe\b\s*([\s\S]+?)\s*\b(?:hai|hain)\b\s*\bkya\b/i,
  // Devanagari condition questions (क्या मुझे X है / मुझे X है क्या).
  /क्या\s+मुझे\s+([\s\S]+?)(?:\s+(?:है|हैं))?\s*(?:\?|।|$)/,
  /मुझे\s+([\s\S]+?)\s+(?:है|हैं)\s*क्या/i,
];

/**
 * Deterministic diagnosis-seeking detector. The LLM prompt also forbids
 * diagnosis, but rich record context can make the model confident enough
 * to override soft instructions — so condition questions bypass the model
 * entirely with the exact refusal. Lab-value questions ("do I have low
 * hemoglobin") and admin questions still go to the model.
 */
export function isDiagnosisSeeking(message: string): boolean {
  if (typeof message !== "string") return false;
  const text = message.trim();
  if (!text) return false;
  if (/\bdiagnose\s+me\b|\bam i diagnosed\b|\bdo i suffer from\b/i.test(text)) return true;

  for (const trigger of TRIGGERS) {
    // Global scan: every occurrence is judged, so a benign first clause
    // ("do I have low hemoglobin?") cannot shield a later condition
    // ("do I have cancer?"). Refuse if ANY occurrence refuses.
    const global = new RegExp(trigger.source, "gi");
    let match: RegExpExecArray | null;
    let sawTrigger = false;
    while ((match = global.exec(text)) !== null) {
      sawTrigger = true;
      const rest = (match[1] ?? "").replace(/[?.!]+$/, "").trim();
      if (!rest) return true;
      if (/^to\s+[a-z]/i.test(rest)) continue;
      if (remainderHasCondition(rest)) return true;
    }
    if (sawTrigger) {
      // Trigger fired but every occurrence cleared as lab/admin content.
      continue;
    }
  }
  return false;
}

/**
 * True when the remainder names something beyond lab values, numbers,
 * admin/scheduling vocabulary, and filler — i.e. a condition (or anything
 * else the record cannot answer as a measurement). Known lab phrases are
 * stripped longest-first so "anemia and low hemoglobin" still refuses via
 * "anemia", while "low hemoglobin" clears completely.
 */
function remainderHasCondition(rest: string): boolean {
  const stripped = removeKnownLabTerms(rest);
  const tokens = stripped.split(/[^a-z]+/).filter(Boolean);
  if (
    tokens.some(
      (token) =>
        token.length >= 2 &&
        !VALUE_WORDS.has(token) &&
        !FILLER.has(token) &&
        !ADMIN_WORDS.has(token) &&
        !/^\d+$/.test(token),
    )
  ) {
    return true;
  }
  // Devanagari cannot be judged token by token here. Known lab/administrative
  // words are removed; anything left is treated as condition-like, because a
  // refusal is safe and a missed condition question is not.
  let devanagari = stripped;
  for (const word of HINDI_SAFE_WORDS) devanagari = devanagari.split(word).join(" ");
  return /[\u0900-\u097F]/.test(devanagari);
}

/**
 * Devanagari words that name a measurement or an administrative object rather
 * than a condition. Deliberately short: "शुगर" is NOT here because it names
 * diabetes as often as it names glucose.
 */
const HINDI_SAFE_WORDS = [
  "हीमोग्लोबिन",
  "कोलेस्ट्रॉल",
  "रिपोर्ट",
  "जांच",
  "टेस्ट",
  "अपॉइंटमेंट",
  "दवा",
  "दवाई",
  "दिनांक",
  "उम्र",
];
