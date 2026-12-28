import assert from "node:assert/strict";
import test from "node:test";
import { speechWatchdogMs, splitSpeechChunks } from "../src/lib/speech-timing.ts";

test("speech watchdog allows a complete spoken medical answer", () => {
  const answer =
    "Your recent reports include several findings that need clinician review. I cannot choose a procedure, but I can summarize the available results and help you decide what to discuss at your appointment. This is health information, not medical advice.";
  assert.ok(speechWatchdogMs(answer) > 20_000);
});

test("speech watchdog remains bounded for short and very long text", () => {
  assert.equal(speechWatchdogMs("Hello."), 12_000);
  assert.equal(speechWatchdogMs("word ".repeat(10_000)), 90_000);
});

test("splitSpeechChunks preserves every word under chunk bounds for English and Hindi", () => {
  assert.deepEqual(splitSpeechChunks(""), []);
  const en =
    "Your latest HbA1c is 6.4 percent from the lab report dated June 10. Your LDL cholesterol is 142 mg/dL, above the lab reference range of under 100. Please discuss these results with your clinician before making any changes. This is health information, not medical advice.";
  const chunks = splitSpeechChunks(en, 120);
  assert.ok(chunks.length >= 2);
  for (const chunk of chunks) assert.ok(chunk.length <= 120, chunk);
  assert.equal(chunks.join(" "), en);

  const hi =
    "आपकी ताज़ा रिपोर्ट में हीमोग्लोबिन कम है। कृपया अपने डॉक्टर से बात करें। यह स्वास्थ्य जानकारी है, चिकित्सकीय सलाह नहीं।";
  const hiChunks = splitSpeechChunks(hi, 65);
  assert.ok(hiChunks.length >= 2);
  for (const chunk of hiChunks) assert.ok(chunk.length <= 65, chunk);
  assert.equal(hiChunks.join(" "), hi);

  const megaWord = "A".repeat(250);
  const splitMega = splitSpeechChunks(megaWord, 100);
  assert.deepEqual(
    splitMega.map((s) => s.length),
    [100, 100, 50],
  );
  assert.equal(splitMega.join(""), megaWord);
});
