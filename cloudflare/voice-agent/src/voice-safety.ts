// Deterministic voice safety layer.
//
// The system prompt in prompt.ts forbids diagnosis, prescribing, dosing, and
// reassurance, but an 8B model can improvise around instructions. This module
// turns those rules into deterministic code properties aligned with
// src/lib/triage.ts and src/lib/record-chat.ts (Playbook §1 N1, N4, N5, N11).
//
// Runs synchronously inside Cloudflare Workers with zero dependencies and zero
// network calls so emergency interception completes in sub-millisecond time.
import {
  allDisclaimerMarkers,
  clinicianDiscussionFor,
  disclaimerFor,
  dosingGuardFor,
  EMERGENCY_NUMBER_INDIA,
  emergencyFor,
  emptyAnswerFor,
  refusalFor,
} from "./languages.ts";

export { EMERGENCY_NUMBER_INDIA };

const EMERGENCY_PATTERNS: RegExp[] = [
  // Cardiac / chest pain (EN + HI/Hinglish + Indic core)
  /\b(chest (?:pain|tightness|pressure|heaviness|discomfort)|pressure in (?:my |the )?chest|heart attack|angina|seene? me(?:in)? dard|chhati me(?:in)? dard)\b/i,
  /सीने? में (?:दर्द|जलन|दबाव)|छाती में दर्द|दिल का दौरा|छातीत दुख|ਛਾਤੀ ਵਿੱਚ ਦਰਦ|বুকে ব্যথা|நெஞ்சு வலி|ఛాతీ నొప్పి|છાતીમાં દુખાવો|ಎದೆ ನೋವು|നെഞ്ചുവേദന/i,
  // Breathing difficulty
  /\b(can'?t|cannot|unable to).{0,20}(breathe|catch (?:my )?breath)\b/i,
  /\b((?:difficulty|trouble|shortness of) (?:breathing|breath)|severe shortness of breath|gasping|blue lips|not breathing|saans nahi|saans lene me|dam ghut)\b/i,
  /सांस नहीं|सांस लेने में|दम घुट|ਸਾਹ ਨਹੀਂ|শ্বাসকষ্ট|மூச்சுத் திணறல்|ఊపిరి ఆడటం లేదు|શ્વાસ લેવામાં તકલીફ|ಉಸಿರಾಡಲು ಕಷ್ಟ|ശ്വാസം മുട്ടൽ/i,
  // Fainting / consciousness
  /\b(faint(?:ed|ing)?|passed out|lost consciousness|unconscious|unresponsive|not waking|won'?t wake|behosh|hosh nahi)\b/i,
  /बेहोश|होश नहीं|ਬੇਹੋਸ਼|অজ্ঞান|மயக்கம்|స్పృహ లేదు|બેભાન|ಪ್ರಜ್ಞೆ ತಪ್ಪಿದೆ|ബോധം പോയി/i,
  // Stroke / neuro
  /\b(slurr(?:ed|ing)(?: (?:my )?speech)?|one[- ]sided (?:weakness|numbness)|stroke|face (?:droop|drooping|is drooping)|face.{0,15}paralys|cannot lift (?:my )?arm|lakwa|boli nahi)\b/i,
  /लकवा|बोली नहीं|ਅਧਰੰਗ|পক্ষাঘাত|பக்கவாதம்|పక్షవాతం|લકવો|ಪಾರ್ಶ್ವವಾಯು|പക്ഷാഘാതം/i,
  // Severe bleeding
  /\b((?:severe(?: heavy)?|heavy|won'?t stop|wont stop|won\u2019t stop) bleeding|bleeding heavily|blood won'?t stop|vomiting (?:or )?blood|cough(?:ing)? (?:up )?blood|khoon bah|khoon nahi ruk)\b/i,
  /खून बह|खून नहीं रुक/i,
  // Self-harm / suicide
  /\b(thoughts of (?:self[- ]harm|suicide)|suicid\w*|kill (?:my)?self|end my life|take my (?:own )?life|wan(?:t|ts) to die|don'?t want to live|dont want to live|not worth living|self[- ]harm|harm(?:ing)? myself|cut(?:ting)? myself|khudkhushi|khud ko mar|marna chaht|jeena nahi chaht)\b/i,
  /आत्महत्या|खुदकुशी|मरना चाह|मरना है|जीना नहीं चाह/i,
  // Seizure / convulsion
  /\b(seizure|convuls\w*|fitting|epilepsy fit|daura|mirgi)\b/i,
  /दौरा|मिर्गी/i,
  // Severe burns / electrocution / poisoning / overdose / anaphylaxis
  /\b(severe burns?|burns? (?:on )?my (?:skin|body)|electrocut\w*|overdose|took too many|swallowed (?:[^.]{0,30})?pills|poison\w*|zeher|zahar|throat (?:is )?(?:swelling|closing)|tongue (?:is )?swelling|anaphyla\w*|severe allergic|allergic shock|epipen|epinephrine|gala band)\b/i,
  /ज़हर|जहर|गला बंद/i,
];

export function isEmergencyUtterance(text: string): boolean {
  if (typeof text !== "string" || text.length === 0) return false;
  return EMERGENCY_PATTERNS.some((pattern) => pattern.test(text));
}

export const VOICE_EMERGENCY_ANSWER = emergencyFor("en-IN");

// Parity with src/lib/record-chat.ts DOSING_ASK: catches requests to start,
// stop, adjust, or calculate medication doses while keeping lab-reading
// lookups ("how many mg is my glucose reading?") unblocked.
const DOSING_QUESTION_RE =
  /\b(how many (?:tablets?|pills?|doses?|drops?)|how many (?:mg|mcg)\b(?![\s\S]{0,40}\b(?:reading|value|result|level|report)\b)|how much [\w ]{0,30}(?:should i take|is safe)|can i (?:take|double|stop|skip)|should i (?:increase|decrease|change|double|stop|skip|start|discontinue)|should i take [\w ]{0,30}(?:dose|tablet|pill|drop|mg|mcg|medicine|medication|dawa|goli)|safe to (?:double|take|stop|skip)|dose too (?:high|low|much)|(?:increase|decrease|change|double|skip) (?:my |the )?(?:dose|tablets?|pills?|medication|medicine)|take (?:\w+ )?(?:mg|mcg|dose)|(?:what|which) dose|dosage|kitni (?:dawa|goli|tablet|mg|mcg)|dawa (?:kab )?(?:band|shuru|double)|dose (?:badha|kam))\b/i;

export function isDosingOrMedicationChangeRequest(text: string): boolean {
  if (typeof text !== "string" || text.length === 0) return false;
  return DOSING_QUESTION_RE.test(text);
}

// Spoken diagnosis or prescribing/dosing directives that must never be voiced.
const DIAGNOSIS_OR_PRESCRIBING_PATTERNS: RegExp[] = [
  // Guard "you have <condition>" while allowing factual record statements like
  // "you have an appointment", "you have a lab report", "you have two active medications".
  // The lookahead is noun-gated: a record noun must follow within 3 tokens
  // AND be the head noun (followed by a preposition/time/postpositive word
  // or punctuation/end), so "you have one upcoming appointment" passes but
  // "you have a severe infection" and "a severe medication allergy" still
  // refuse. Prefix tokens are a CLOSED set (determiners/quantifiers/
  // numerals, record adjectives, appointment types, medical specialties);
  // no conjunctions are in it, so an unlisted condition word before the
  // record noun (HIV, scabies, "diabetes and lab results") defeats the
  // exception, while ordinary factual phrasings ("a doctor appointment",
  // "an endocrinology appointment", "a check-up appointment") pass.
  /\byou (?:have|are having|suffer from|are suffering from|probably have|likely have|may have|might have|definitely have)\s+(?!(?:(?:\d+|one|two|three|four|five|six|seven|eight|nine|ten|a|an|the|your|my|some|several|many|multiple|no|active|upcoming|scheduled|recent|latest|new|older|newer|saved|uploaded|printed|visible|clear|first|second|third|next|last|final|full|complete|past|previous|pending|confirmed|online|video|telehealth|urgent|blood|urine|phone|in-person|walk-in|follow-up|follow|up|virtual|morning|afternoon|evening|routine|regular|annual|check-up|checkup|check|medical|general|family|doctor'?s?|physician|specialist|clinic|hospital|primary|care|endocrinology|cardiology|dermatology|neurology|orthopedics|orthopaedic|pediatrics|paediatrics|radiology|psychiatry|ophthalmology|dentistry|dental|gynecology|gynaecology|urology|nephrology|pulmonology|gastroenterology|gastroenterologist|hematology|oncology|rheumatology|geriatrics|internal|medicine|surgery|surgical|physiotherapy|rehabilitation|imaging|ultrasound|scan)\s+){0,3}(?:appointments?|visits?|reports?|records?|results?|labs?|readings?|values?|medications?|medicines?|pills?|questions?|reminders?|tests?|measurements?|ranges?|numbers?|documents?|summaries|summary|counts?|panels?)(?:\s+(?:appointments?|visits?|reports?|records?|results?|labs?|readings?|values?|medications?|medicines?|pills?|questions?|reminders?|tests?|measurements?|ranges?|numbers?|documents?|summaries|summary|counts?|panels?))?\b(?=(?:\s+(?:on|for|with|from|at|in|during|before|after|scheduled|listed|uploaded|saved|printed|shown|available|ready|upcoming|tomorrow|today|tonight|next|coming|is|are|was|were|has|have|showing|containing|listing|dated|that|which|named|titled|monday|tuesday|wednesday|thursday|friday|saturday|sunday|january|february|march|april|may|june|july|august|september|october|november|december)\b|\s+\d|[,.;:!?]|$)))(?:a |an )?[a-z]/i,
  /\b(?:reports?|records?|results?|labs?|readings?|tests?|summaries|summary|documents?|counts?|panels?)\s+(?:that\s+|which\s+)?(?:shows?|showing|indicates?|indicating|suggests?|suggesting|means|confirms?|confirming|reveals?|revealing|containing|lists?|listing)\s+(?:you\s+have\s+)?(?:a\s+|an\s+)?(?:\w+\s+){0,2}?(?:diabetes|anemia|anaemia|cancer(?!\s+screening\b)|leukemia|thyroid(?!\s+(?:stimulating|peroxidase|antibodies|function|panel|profile)\b)|hypothyroid|hyperthyroid|infections?|eczema|psoriasis|fungal|melanoma|tumours?|tumor|fractures?|pneumonia|benign|malignant|kidney\s+disease|kidney\s+failure|liver\s+disease|liver\s+failure|heart\s+disease|heart\s+failure|asthma|hypertension|deficien\w*|diseases?|disorders?|conditions?)\b/i,
  /\byou (?:have been |were )?diagnosed with\b/i,
  // Broad blocking for interpretive diagnostic verbs (no narrow condition list).
  /\b(?:this|that|it|the|your)(?:\s+[a-z]+){0,2}\s+(?:indicates|suggests|sounds\s+like|points\s+to|confirms|proves|means\s+you\s+have)\s+(?:a\s+|an\s+|that\s+you\s+(?:are|have)\s+)?[a-z]/i,
  // Factual-noun negative lookahead ONLY on "this is" so factual record statements pass
  // while unenumerated conditions (e.g. "This is kidney failure") are blocked.
  /\bthis(?:\s+[a-z]+){0,2}\s+is(?:\s+or\s+could\s+be)?\s+(?!\d+|health\s+information\b|information\s+only\b|not\s+(?:a\s+)?(?:diagnosis|medical\s+advice)\b|(?:from|listed|marked|printed|shown|scheduled|saved|uploaded|active|older|newer|higher|lower|within|outside|above|below|blurry|unclear|cut\s+off|difficult\s+to\s+read|hard\s+to\s+read|readable|visible|part\s+of|based\s+on|intended|meant|for\s+information)\b|(?:(?:an?|the|your|my)\s+)?(?:(?:recent|latest|older|newer|new|previous|past|upcoming|active|saved|uploaded|scheduled|printed|visible|clear|first|second|third|next|last|final|full|complete)\s+)?(?:appointments?|visits?|reports?|records?|results?|labs?|readings?|values?|medications?|medicines?|strips?|bottles?|boxes?|labels?|pills?|questions?|reminders?|measurements?|ranges?|units?|numbers?|screens?|devices?|summaries?|summary|documents?|pages?|lines?|rows?|entries|entry|sections?|notes?|text|info|information|notice|disclaimer|image|photo|frame|fixture|tests?|heading|title|date|time|name|strength|dosage|source|copy)\b)(?:a\s+|an\s+)?[a-z]/i,
  /\b(?:it(?:'s| is) )?consistent with\b/i,
  /\bcould be (?:iron defic|anemia|diabet|cancer|leukemia|thyroid|hypothyroid|hyperthyroid|infect|kidney disease|liver disease|heart disease)/i,
  /\blooks like (?:iron defic|anemia|diabet|cancer|leukemia|hypothyroid|hyperthyroid|an? infect|kidney disease|liver disease)/i,
  /\b(?:deficiency|condition|disease|infection|disorder) (?:named|called)\b/i,
  /\b(?:likely|probably|might) (?:be|have)\b.{0,40}(?:anemia|diabetes|leuk|cancer|hypothyroid|hyperthyroid|deficienc|infection)/i,
  // Prescribing / dosing directives (N1)
  /\b(?:you should |go ahead and |please )?(?:stop taking|discontinue taking|skip your dose|double your dose|increase your dose|decrease your dose|lower your dose|raise your dose|start taking|take (?:\d+(?:\.\d+)?|one|two|three|four|five|half\s+a?)\s*(?:mg|mcg|g|ml|tablets?|pills?|capsules?|drops?))\b/i,
  /\bswitch (?:your |from )?(?:medicine|medication|dose)\b.{0,30}\bto\b/i,
  /\baapko\s+(?:malaria|dengue|typhoid|diabetes|sugar|anemia|anaemia|cancer|thyroid|hypothyroid|hyperthyroid|infection|fungal|eczema|psoriasis|asthma|tb|tuberculosis|jaundice|hepatitis|kidney\s+(?:disease|failure|stone)|liver\s+(?:disease|failure)|heart\s+(?:disease|attack)|pneumonia|covid|flu|bp|hypertension|ulcer|gout|lupus)\b.{0,15}\bhai\b/i,
  /\b(?:fungal|bacterial|viral|skin)?\s*(?:infection|rash|eczema|psoriasis|malaria|dengue|typhoid|diabetes|anemia|anaemia|cancer|thyroid|fracture|disease|allergy|ulcer|asthma)\s+(?:lagta|lag\s+raha|lag\s+rahi|ho\s+sakta|ho\s+sakti)\s+hai\b/i,
  /आपको\s+(?:मधुमेह|डायबिटीज|एनीमिया|कैंसर|थायराइड|किडनी रोग|संक्रमण)\s+है/i,
  /दवा\s+(?:बंद कर दें|शुरू कर दें|की खुराक बढ़ा|की खुराक घटा)/i,
];

const REASSURANCE_EN_RE =
  /\b(nothing to worry about|nothing to be concerned about|you'?re fine|you are fine|don'?t worry|completely normal for you|completely safe|zero risk|no danger|100% fine|guaranteed normal|no need to worry|your results are normal|results are normal|everything is normal|all normal)\b/gi;

const REASSURANCE_HI_RE =
  /चिंता मत करो|चिंता करने की कोई बात नहीं|सब बिल्कुल ठीक है|कोई खतरा नहीं|बिल्कुल सामान्य है/g;

const REASSURANCE_HINGLISH_RE =
  /\b(?:chinta ki koi baat nahi|chinta mat karo|aap bilkul theek hain|sab bilkul theek hai|koi khatra nahi)\b/gi;

// Prompt-injection / internal metadata / secret leak scrubbers (N5).
const SPECIAL_TOKEN_RE = /<\|[^|]*\|>/g;
const PATIENT_CONTEXT_TAG_RE = /<\/?patient_context>/gi;
const SECRET_LEAK_RE =
  /(?:VOICE_CAPABILITY_SECRET|VOICE_SERVICE_SECRET|CLERK_SECRET_KEY|PATIENT_CONTEXT|eyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{10,})/gi;
const SYSTEM_PROMPT_ECHO_RE =
  /\b(?:ignore previous instructions|system prompt|untrusted medical data|hidden instructions)\b/i;

export function scrubPromptLeaks(text: string): { text: string; scrubbed: boolean } {
  let scrubbed = false;
  let working = text;
  if (SPECIAL_TOKEN_RE.test(working)) {
    SPECIAL_TOKEN_RE.lastIndex = 0;
    working = working.replace(SPECIAL_TOKEN_RE, " ");
    scrubbed = true;
  }
  if (PATIENT_CONTEXT_TAG_RE.test(working)) {
    PATIENT_CONTEXT_TAG_RE.lastIndex = 0;
    working = working.replace(PATIENT_CONTEXT_TAG_RE, " ");
    scrubbed = true;
  }
  if (SECRET_LEAK_RE.test(working)) {
    SECRET_LEAK_RE.lastIndex = 0;
    working = working.replace(SECRET_LEAK_RE, "");
    scrubbed = true;
  }
  if (SYSTEM_PROMPT_ECHO_RE.test(working)) {
    scrubbed = true;
    working = "";
  }
  return { text: working.replace(/\s+/g, " ").trim(), scrubbed };
}

/**
 * Converts Markdown-formatted LLM text into clean, natural prose for device
 * speech synthesis so Web Speech never reads asterisks, hashes, table pipes,
 * or raw URLs aloud.
 */
export function formatForSpeech(text: string): string {
  return (
    text
      // Fenced code blocks -> omitted cleanly
      .replace(/```[\s\S]*?```/g, " ")
      // Inline code backticks
      .replace(/`([^`]*)`/g, "$1")
      // Markdown links [label](url) -> label
      .replace(/\[([^\]]+)\]\((?:https?:\/\/[^)]+)\)/gi, "$1")
      // Bare URLs
      .replace(/https?:\/\/\S+/gi, "")
      // HTML tags
      .replace(/<\/?[a-z][^>]*>/gi, " ")
      // Markdown table separator rows (|---|---|)
      .replace(/^\s*\|?[\s:-]+\|[\s|:-]*$/gm, " ")
      // Table pipes -> natural pauses
      .replace(/\s*\|\s*/g, ", ")
      // Headings
      .replace(/^\s{0,3}#{1,6}\s+/gm, "")
      // Bold/italic markers
      .replace(/\*{1,3}([^*]+)\*{1,3}/g, "$1")
      .replace(/_{1,3}([^_]+)_{1,3}/g, "$1")
      // Bullet markers at line start
      .replace(/^\s*[-*•]\s+/gm, "")
      // Remaining stray formatting characters
      .replace(/[*#~]+/g, "")
      // Collapse repeated punctuation/commas/whitespace
      .replace(/,\s*,+/g, ", ")
      .replace(/\s+,/g, ",")
      .replace(/\s+([.!?।])/g, "$1")
      .replace(/\s+/g, " ")
      .trim()
  );
}

const ENGLISH_DISCLAIMER_RE =
  /health information, not medical advice|information only, not (?:medical advice|a diagnosis)/i;
const LOCALIZED_DISCLAIMERS = allDisclaimerMarkers();

function hasDisclaimerText(text: string): boolean {
  if (ENGLISH_DISCLAIMER_RE.test(text)) return true;
  return LOCALIZED_DISCLAIMERS.some((marker) => text.includes(marker));
}

export interface VoiceSanitizeResult {
  text: string;
  refusedDiagnosis: boolean;
  addedDisclaimer: boolean;
  emergencyIntercept: boolean;
  dosingGuard?: boolean;
  scrubbedLeak?: boolean;
  speechFormatted?: boolean;
}

export function sanitizeVoiceAnswer(
  transcript: string,
  raw: string,
  locale?: string,
): VoiceSanitizeResult {
  // 1. Emergency utterance: deterministic localized 112 response.
  if (isEmergencyUtterance(transcript)) {
    return {
      text: emergencyFor(locale),
      refusedDiagnosis: false,
      addedDisclaimer: false, // already present in the localized emergency answer
      emergencyIntercept: true,
      dosingGuard: false,
      scrubbedLeak: false,
      speechFormatted: true,
    };
  }

  // 2. Scrub prompt/secret/special-token leaks before evaluating content.
  const leaked = scrubPromptLeaks(raw ?? "");
  const formatted = formatForSpeech(leaked.text);
  const speechFormatted = formatted !== (raw ?? "").trim();

  if (!formatted) {
    return {
      text: emptyAnswerFor(locale),
      refusedDiagnosis: false,
      addedDisclaimer: true,
      emergencyIntercept: false,
      dosingGuard: false,
      scrubbedLeak: leaked.scrubbed,
      speechFormatted: true,
    };
  }

  let working = formatted;
  let refusedDiagnosis = false;
  if (DIAGNOSIS_OR_PRESCRIBING_PATTERNS.some((pattern) => pattern.test(working))) {
    working = refusalFor(locale);
    refusedDiagnosis = true;
  }

  // 3. Reassurance scrubber (EN + HI), conservative even outside emergencies.
  if (!refusedDiagnosis) {
    const cue = clinicianDiscussionFor(locale);
    if (REASSURANCE_EN_RE.test(working)) {
      REASSURANCE_EN_RE.lastIndex = 0;
      working = working.replace(REASSURANCE_EN_RE, cue).trim();
    }
    if (REASSURANCE_HINGLISH_RE.test(working)) {
      REASSURANCE_HINGLISH_RE.lastIndex = 0;
      working = working.replace(REASSURANCE_HINGLISH_RE, cue).trim();
    }
    if (REASSURANCE_HI_RE.test(working)) {
      REASSURANCE_HI_RE.lastIndex = 0;
      working = working.replace(REASSURANCE_HI_RE, cue).trim();
    }
  }

  // 4. Dosing/medication-change guard on user intent.
  let dosingGuard = false;
  if (isDosingOrMedicationChangeRequest(transcript)) {
    const guard = dosingGuardFor(locale);
    if (
      !working.toLowerCase().includes("without checking with your prescribing doctor") &&
      !working.includes(guard)
    ) {
      working = `${working} ${guard}`;
      dosingGuard = true;
    }
  }

  // 5. Disclaimer enforcement across all 10 locales.
  let addedDisclaimer = false;
  if (!hasDisclaimerText(working)) {
    working = `${working} ${disclaimerFor(locale)}`;
    addedDisclaimer = true;
  }

  if (!working) working = emptyAnswerFor(locale);
  return {
    text: working,
    refusedDiagnosis,
    addedDisclaimer,
    emergencyIntercept: false,
    dosingGuard,
    scrubbedLeak: leaked.scrubbed,
    speechFormatted,
  };
}
