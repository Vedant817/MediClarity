# ADR-0022: Voice measurement scope - hosted STT only, local voice deferred

- Status: Accepted
- Date: 2026-12-13
- Phase/Task: Goal 4/7 Suite 4 (Voice)

## Context

Suite 4 asks for WER/CER on FLEURS (en_in, hi_in), Common Voice Hindi,
Svarah, a medical-term list, end-to-end/first-token latency, and TTS
intelligibility via hosted APIs. ADR-0021 bars all local model
execution on the developer PC (Ollama/Whisper/Piper/etc. installs are
prohibited). Available hosted credentials on this machine: Groq API key
(the only STT/TTS-relevant credential present; a Mistral key also
exists for OCR paths). No Cloudflare Workers AI token, no
OpenAI/Deepgram/ElevenLabs keys. FLEURS data access: the current `google/fleurs` parquet
conversion contains en_us but **not en_in**; Svarah is gated
(401 without an HF token, HA-014).

## Decision

1. **STT measured via Groq hosted Whisper** (`whisper-large-v3-turbo`):
   FLEURS test clips en_us (English stand-in, recorded substitution)
   and hi_in, 15 clips each. Results: en WER 0.0512 / CER 0.0283,
   hi WER 0.3048 / CER 0.1197, median latency 288/408 ms (successful
   attempts; free-tier 429s retried with backoff). Medical-term
   recognition on transcript tokens: en 3/3, hi 1/1 present.
2. **Local STT/TTS comparisons are formally deferred off this PC**
   (ADR-0021): faster-whisper/Piper numbers from Goal 2/7 stand as
   historical screening only and are not re-run or extended here.
3. **Deferred with triggers**: Svarah + en_in (HA-014 HF token),
   Common Voice Hindi (account-gated download), TTS intelligibility
   round-trip (needs a TTS API credential — none configured),
   custom medical-term _synthetic_ speech (needs hosted TTS audio).
4. Voice pipeline latency traits that are deterministic (speech
   timing watchdog, language selection, capability-token auth) stay
   covered by their existing benches (`bench:speech-timing`,
   `bench:voice-languages`, `bench:voice-auth`) and are not re-claimed
   as hosted-API measurements.

## Consequences

- Suite 4 headline: hosted Whisper is accurate on clean read English
  (WER ~0.05) and materially weaker on Hindi read speech (WER ~0.34,
  CER 0.09) — Hindi voice UX must expect correction loops; medical
  vocabulary in FLEURS is sparse (4 term occurrences), so the
  medical-term claim is thin by construction and labeled as such.
- No credential was added to the repo; the bench reads GROQ_API_KEY
  from the environment and skips loudly without it.
