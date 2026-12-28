// Speech-timing benchmark: the adaptive watchdog vs a fixed timeout.
//
//   node --experimental-strip-types scripts/benchmarks/benchmark-speech-timing.mjs
//
// Metrics over generated spoken-answer lengths (145 words/minute assumed):
//   - cut off: the timeout is shorter than the expected speech duration, so a
//     complete answer would be truncated mid-sentence.
//   - wasted wait: after a stalled stream, how much longer than the answer's
//     expected duration the user waits before the fallback (averaged).
//   - worst wait: the longest possible dead air.

import fc from "fast-check";
import { speechWatchdogMs } from "../../src/lib/speech-timing.ts";

const WORDS_PER_MINUTE = 145;
const GRACE_MS = 8_000;
const FIXED_MS = 30_000;

const lengths = fc.sample(fc.integer({ min: 0, max: 600 }), 400);
const answer = (words) => Array.from({ length: words }, () => "word").join(" ");
const expectedMs = (words) => (words / WORDS_PER_MINUTE) * 60_000;

function score(policy) {
  let cutOff = 0;
  let wasted = 0;
  let worstWait = 0;
  for (const words of lengths) {
    const timeout = policy(answer(words));
    if (timeout < expectedMs(words)) cutOff += 1;
    wasted += Math.max(0, timeout - expectedMs(words) - GRACE_MS);
    worstWait = Math.max(worstWait, timeout);
  }
  return {
    "answers cut off": `${cutOff}/${lengths.length}`,
    "avg wasted wait": `${(wasted / lengths.length / 1000).toFixed(1)}s`,
    "worst wait": `${(worstWait / 1000).toFixed(0)}s`,
  };
}

console.table([
  { approach: "fixed 30s timeout", ...score(() => FIXED_MS), decision: "DISCARD" },
  { approach: "adaptive watchdog (in-house)", ...score(speechWatchdogMs), decision: "KEEP" },
]);
