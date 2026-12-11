# Invariant catalog

_Last updated: 2026-12-10. Every invariant the code relies on, where it is
enforced, and what evidence exists._

Evidence levels, strongest first:

- **exhaustive**: every case in a finite domain is enumerated in a test. This
  is a bounded proof, not a general one.
- **property**: fast-check generates inputs; no counterexample found. Strong
  evidence, not a proof.
- **unit**: specific cases. It pins behaviour but does not quantify.
- **meta**: a repository-wide static check (grep/AST), which covers all code.
- **gap**: no test yet, or blocked on Clerk credentials (HA-006).

A strict formal proof (TLA+/Alloy/Lean) is not set up in this repository; the
honest maximum today is bounded exhaustive enumeration plus property testing,
and each row says which it has.

| #   | Invariant                                                                                                          | Origin                                  | Enforced by                                    | Evidence                                                                     | Level                                          |
| --- | ------------------------------------------------------------------------------------------------------------------ | --------------------------------------- | ---------------------------------------------- | ---------------------------------------------------------------------------- | ---------------------------------------------- |
| 1   | No planted PII survives redaction                                                                                  | fix(telemetry) rounds 1-4               | `src/lib/redact.ts`                            | `tests/redact.test.mjs` fuzz property                                        | property                                       |
| 2   | An audit chain detects any modified, deleted-middle or reordered event at the exact seq                            | T2.14                                   | `src/lib/audit-chain.ts`                       | `tests/property-audit-chain.test.mjs` (chains 1-3 exhaustive, longer random) | exhaustive + property                          |
| 3   | A truncated chain tail is detected against the recorded head                                                       | found by the property test above        | `ChainExpectation` in `audit-chain.ts`         | same file, truncation property                                               | property                                       |
| 4   | The disclaimer appears exactly once, whatever the model wrote                                                      | fix(summary) 22db27f                    | `ensureDisclaimer`                             | `tests/property-disclaimer.test.mjs`                                         | property                                       |
| 5   | Unit conversion round-trips                                                                                        | fix(units) 838c2e5                      | `analyte-table.ts` conversions                 | `tests/ucum.test.mjs`                                                        | property                                       |
| 6   | A printed name maps to at most one analyte, and never mints a code                                                 | T4.1                                    | `mapPrintedName`                               | `tests/analyte-mapper.test.mjs`                                              | property                                       |
| 7   | A critical value never gets reassurance, and names 112                                                             | fix(P4) c7b7461                         | `critical-values.ts`                           | `tests/critical-values.test.mjs`                                             | unit                                           |
| 8   | Every single-symptom red flag escalates on its own                                                                 | fix(triage) 95b30f3                     | `triage.ts`                                    | `tests/triage.test.mjs`                                                      | unit                                           |
| 9   | Hindi/Hinglish condition and emergency text is read                                                                | fix(safety) 0335408                     | `chat-safety.ts`, `triage.ts`                  | `tests/chat-safety.test.mjs`, `tests/triage.test.mjs`                        | unit                                           |
| 10  | A range is never invented, and `not_provided` never shows stray bounds                                             | fix(P4) dca9012                         | `range-display.ts`, `labs.ts`                  | `tests/range-display.test.mjs`, `tests/trend-series.test.mjs`                | unit                                           |
| 11  | An extracted flag is never accepted without a printed range                                                        | fix(labs) 72b88ff                       | `labs.ts`                                      | `tests/labs.test.mjs`                                                        | unit                                           |
| 12  | A summary with a diagnostic claim, reassurance or an unsupported number is rejected                                | T4.7                                    | `summary-guard.ts`                             | `tests/summary-guard.test.mjs`                                               | unit                                           |
| 13  | The share payload never contains owner ids or the document URL                                                     | fix(P4) 5bb1832                         | share query projection                         | `tests/critical-banner.test.mjs`                                             | unit                                           |
| 14  | A late webhook never downgrades a paying user                                                                      | T2.13                                   | `subscription-sync.ts` monotonic guard         | `tests/integration/webhook-idempotency.test.mjs`                             | unit (DB)                                      |
| 15  | A duplicate webhook applies once                                                                                   | T2.13                                   | `webhook-events.ts` unique claim               | same file                                                                    | unit (DB)                                      |
| 16  | Credit balance never goes negative and never double-spends                                                         | T6.8                                    | `credits.ts` atomic update                     | `tests/integration/credits.test.mjs` (20 concurrent spends)                  | unit (DB)                                      |
| 17  | One trend series never mixes tests or units                                                                        | T6.3                                    | `trend-series.ts` series key                   | `tests/trend-series.test.mjs`                                                | unit                                           |
| 18  | Report context is bounded                                                                                          | T4.x                                    | `records-context.ts`                           | `tests/records-context.test.mjs`                                             | unit                                           |
| 19  | No route trusts a client-supplied userId                                                                           | N6                                      | every route uses `auth()`                      | `tests/identity-safety.test.mjs`                                             | meta                                           |
| 20  | No request-derived userId reaches a model call without a session                                                   | N6                                      | routes + llm layer                             | `tests/identity-safety.test.mjs`                                             | meta                                           |
| 21  | The doctor packet carries the disclaimer on every page and loses no row                                            | fix(packet) b3242e1                     | `doctor-packet.ts`                             | `scripts/verify-doctor-packet*.mjs` (real PDF text extraction)               | unit                                           |
| 22  | Production refuses to boot with unsafe configuration                                                               | fix(boot-gate) 0bcfe38                  | `env.ts` boot gate                             | `tests/env.test.mjs` incl. a fresh process                                   | unit                                           |
| 23  | Git hooks fail closed                                                                                              | fix(hooks) rounds                       | `.husky`, `git-hooks.mjs`                      | `tests/git-hooks.test.mjs`, `hooks-doctor`                                   | unit                                           |
| 24  | The voice path's deterministic safety layer holds                                                                  | fix(voice) f2ef657                      | worker safety layer                            | `cloudflare/voice-agent` tests                                               | unit                                           |
| 25  | The scheduler never claims a booking without a payload                                                             | fix(scheduler) c51e087                  | `scheduler-context.ts`                         | `tests/scheduler-context.test.mjs`                                           | unit                                           |
| 26  | The e2e auth bypass stays absent                                                                                   | fix(T0.9) 6d60b95                       | removed, not hardened                          | `tests/e2e/bypass-safety.test.mjs`                                           | unit                                           |
| 27  | A 3D model scale never vanishes on bad input                                                                       | fix(3d) c2086c1                         | `stableModelScale`                             | `tests/anatomy-*.test.mjs`                                                   | property                                       |
| 28  | An extracted flag is never believed without a stored range                                                         | fix(labs) 72b88ff                       | `normalizeLab`                                 | `tests/property-range-flag.test.mjs`                                         | property                                       |
| 29  | The range formatter never invents a bound, and `hasPrintedRange` agrees with it                                    | fix(P4) dca9012                         | `range-display.ts`                             | same file                                                                    | property                                       |
| 30  | A booking claim survives only with a pre-existing BOOKING_READY marker                                             | fix(scheduler) c51e087                  | `scheduler-context.ts`                         | `tests/property-scheduler-fields.test.mjs`                                   | property                                       |
| 31  | Every packet page carries the disclaimer and no row is lost                                                        | fix(packet) b3242e1                     | `doctor-packet.ts`                             | `tests/property-packet-pagination.test.mjs`                                  | property                                       |
| 32  | Credit sequences balance and never double-spend                                                                    | T6.8                                    | `credits.ts`                                   | `tests/integration/property-invariants.test.mjs`                             | property                                       |
| 33  | Webhook order never changes the newest state                                                                       | T2.13                                   | `subscription-sync.ts`                         | same file                                                                    | exhaustive (all 30 permutations of 3-4 events) |
| 34  | The share payload never carries owner fields, ids or storage URLs                                                  | fix(P4) 5bb1832                         | `share.ts` projections                         | same file                                                                    | property                                       |
| 35  | A voice capability verifies only for its exact claims, lifetime and secret                                         | fix(voice) f2ef657                      | `voice-auth.ts`                                | `tests/property-voice-capability.test.mjs`                                   | property                                       |
| 36  | Boot refuses a configuration missing any required key and names it                                                 | fix(boot-gate) 0bcfe38                  | `assertProductionReady`                        | `tests/property-boot-gate.test.mjs`                                          | exhaustive (required set pinned to 4)          |
| 37  | Pre-commit stops at the first failing gate, for every combination                                                  | fix(hooks) rounds                       | `scripts/agent/git-hooks.mjs`                  | `tests/property-hooks.test.mjs`                                              | exhaustive (16 combinations)                   |
| 38  | Every credit operation sequence up to length 4 satisfies the ledger model                                          | T6.8                                    | `credits.ts`                                   | `tests/integration/property-invariants.test.mjs`                             | exhaustive (120 sequences)                     |
| 39  | A bad extracted item never discards its valid siblings                                                             | fix(ingest) 1b6fe8c                     | `parseLabsLenient`                             | `tests/property-extraction-content.test.mjs`                                 | property                                       |
| 40  | Excerpts are bounded and carry no markdown syntax                                                                  | fix(content) fd6a5a2                    | `summary-excerpt.ts`                           | same file                                                                    | property                                       |
| 41  | An emergency always wins the chat route, and selection is a bounded subset of the catalog                          | fix(records-chat) 0e3fc7e, 05f6ac8      | `record-chat.ts`, `record-retrieval.ts`        | `tests/property-record-chat.test.mjs`                                        | property                                       |
| 42  | The two IST implementations agree, a past slot stays past, and day arithmetic round-trips                          | fix(appointments) e1b3c83, 7c4852a      | `appointment-slot.ts`                          | `tests/property-appointment-slot.test.mjs`                                   | property                                       |
| 43  | A share token is valid only in its exact 43-char base64url shape                                                   | fix(share) 4433e76                      | `share-token.ts`                               | `tests/property-share-upload.test.mjs`                                       | property                                       |
| 44  | Upload validation requires the declared type AND the magic bytes, and file names are safe                          | upload hardening                        | `upload-security.ts`                           | same file                                                                    | property                                       |
| 45  | The scheduler context is bounded (messages, reports, slots) and never invents a provider                           | fix(scheduler) bounds                   | `scheduler-context.ts`                         | `tests/property-scheduler-bounds.test.mjs`                                   | property                                       |
| 46  | A red flag always wins over the model, and reassurance never survives                                              | fix(triage) 95b30f3, 0335408            | `triage.ts`                                    | `tests/property-triage.test.mjs`                                             | property                                       |
| 47  | Relative dates resolve deterministically, extraction invents no doctor, and display names are idempotent           | fix(scheduler) 80ef247, 31f273b         | `scheduler-context.ts`                         | `tests/property-scheduler-extraction.test.mjs`                               | property                                       |
| 48  | Record tools are selected deterministically, bounded, and grounded only in the user's attached data                | ADR-0014                                | `record-tools.ts`                              | `tests/record-tools.test.mjs`                                                | property                                       |
| 49  | Local retrieval is deterministic, bounded, and returns only documents sharing a query term                         | ADR-0014                                | `local-retrieval.ts`                           | `tests/local-retrieval.test.mjs`                                             | property                                       |
| 50  | The OCR confusable advisory only suggests digit substitutions and never rewrites text                              | research idea (arXiv:2610.22726)        | `ocr-verification.ts`                          | `tests/ocr-verification.test.mjs`                                            | property                                       |
| 51  | Every exported FHIR Observation validates (R4 subset), and a reversed printed range is ordered, not inverted       | found by the validator property         | `fhir-validation.ts`, `labs.ts`                | `tests/fhir-validation.test.mjs`                                             | property                                       |
| 52  | Patient-facing summary and disclaimer copy stays under a plain-language grade ceiling                              | research: clinical summarization review | `readability.ts`                               | `tests/readability.test.mjs`                                                 | property                                       |
| 53  | Transcript cleaning is idempotent and bounded, repair JSON round-trips, and the spoken-request score is consistent | voice worker                            | `transcript-filter.ts`, `transcript-repair.ts` | `tests/property-voice-transcript.test.mjs`                                   | property                                       |
| 54  | The post-login redirect only ever returns a same-origin app path                                                   | `redirect.ts`                           | `tests/property-redirect.test.mjs`             | property                                                                     |
| 55  | `firstOpenDate` returns the earliest genuinely open day in the window, or null                                     | `clinic-hours.ts`                       | `tests/property-appointment-slot.test.mjs`     | property                                                                     |
| 56  | A condition question is always refused and a lab-value question never is, whatever the phrasing                    | chat-safety.ts                          | tests/property-chat-safety.test.mjs            | property                                                                     |
| 57  | Every non-public address range is refused and public addresses pass, for arbitrary strings                         | safe-url.ts                             | tests/property-safe-url.test.mjs               | property                                                                     |
| 58  | The speech watchdog is monotone, bounded, and never shorter than the expected speech plus grace under its cap      | speech-timing.ts                        | tests/property-speech-timing.test.mjs          | property                                                                     |
| 59  | Voice-language mapping is total and injective, accepts preference or locale exactly, and never prefix-matches      | voice-languages.ts                      | tests/property-voice-languages.test.mjs        | property                                                                     |
| 60  | The report catalog keeps complementary indexes, true date order and unique exact labels                            | record-retrieval.ts                     | tests/property-record-catalog.test.mjs         | property                                                                     |

## Every fix commit and its evidence level

Generated from `git log --grep="^fix"` (69 commits on 2026-12-10), so none is
missed. "property" means an invariant-level generated test exists for the
class; "unit" means specific cases pin it; "gap" means the proof is the browser
e2e, which is blocked on HA-006.

Since this table was generated, property tests were added for range/flag
handling, scheduler booking fields, packet pagination, voice capability, hooks,
the boot gate, extraction/content and the credit, webhook-ordering and
share-projection sequences (rows 28-40 and the `property-*` test files), so the
property-level count above is a lower bound.

| Commit    | Subject                                                                                  | Invariant / evidence                             | Level                |
| --------- | ---------------------------------------------------------------------------------------- | ------------------------------------------------ | -------------------- |
| `a2989a9` | fix(telemetry): close the fourth verifier round                                          | PHI never leaves the process (#1)                | property             |
| `dd9480a` | fix(telemetry): close the third verifier round's minors                                  | PHI never leaves the process (#1)                | property             |
| `3904d3f` | fix(telemetry): address the second verifier round                                        | PHI never leaves the process (#1)                | property             |
| `e3b2f26` | fix(telemetry): close the verifier's PHI leak paths                                      | PHI never leaves the process (#1)                | property             |
| `0335408` | fix(safety): read Hindi and Hinglish condition and emergency text                        | Red flag always escalates (#8, #9)               | unit                 |
| `838c2e5` | fix(units): read the UCUM package's CommonJS exports in both runtimes                    | Unit conversion round-trips (#5)                 | property             |
| `b5c06c3` | fix(clinical): harden the new provenance and marker paths                                | No invented range / unit-aware (#7, #10, #11)    | unit                 |
| `1243963` | fix(data): harden the table loader and make the generator self-validating                | No invented range / unit-aware (#7, #10, #11)    | unit                 |
| `ef4dadf` | fix(data): move six critical bounds to their conservative ends                           | No invented range / unit-aware (#7, #10, #11)    | unit                 |
| `dca9012` | fix(P4): honour not_provided, harden the FHIR note, one range copy                       | No invented range / unit-aware (#7, #10, #11)    | unit                 |
| `5bb1832` | fix(P4): keep database ids and the document URL off the share page                       | No invented range / unit-aware (#7, #10, #11)    | unit                 |
| `4561d89` | fix(P4): read the analyte names and units Indian printouts actually use                  | Unit conversion round-trips (#5)                 | property             |
| `83f83af` | fix(P4): fail closed on uncurated LOINC codes at the export boundary                     | No invented range / unit-aware (#7, #10, #11)    | unit                 |
| `2d495fe` | fix(P4): carry critical escalations into the printable doctor packet                     | No invented range / unit-aware (#7, #10, #11)    | unit                 |
| `c7b7461` | fix(P4): make the critical-value classifier unit-aware and fail closed                   | No invented range / unit-aware (#7, #10, #11)    | unit                 |
| `67ec6d9` | fix(clinical): name 112 in record-chat emergency copy                                    | No invented range / unit-aware (#7, #10, #11)    | unit                 |
| `f2ef657` | fix(voice): deterministic safety layer on the spoken path                                | Red flag always escalates (#8, #9)               | unit                 |
| `0bcfe38` | fix(boot-gate): move process.exit out of the instrumentation edge path                   | Unsafe config never boots (#22)                  | unit                 |
| `22db27f` | fix(summary): tighten wording and enforce disclaimer server-side                         | Disclaimer exactly once (#4)                     | property             |
| `72b88ff` | fix(labs): never accept an extracted flag without a printed range                        | No invented range / unit-aware (#7, #10, #11)    | unit                 |
| `d1b2d0b` | fix(scripts): escape the raw NUL byte that made the heavy-use harness binary             | Other                                            | unit                 |
| `95b30f3` | fix(triage): make red-flag escalation a property of the code, not the prompt             | Red flag always escalates (#8, #9)               | unit                 |
| `84b3859` | feat(fixtures): make the product runnable without vendor credentials                     | Extraction never throws on partial rows          | unit                 |
| `6d60b95` | fix(T0.9): remove the e2e auth bypass instead of hardening it                            | Other                                            | unit                 |
| `88b8526` | fix(repo): close the T0.8 verifier gaps in ignore coverage and the PR checklist          | Other                                            | unit                 |
| `71141a8` | fix(env): close the T0.6 verifier findings (boot must stop, scope must be tight)         | Unsafe config never boots (#22)                  | unit                 |
| `20d6439` | fix(hooks): make silent no-hook worktrees detectable and report secret locations         | Hooks fail closed (#23)                          | unit                 |
| `a197102` | test(hooks): pin hook fixtures to their own repository                                   | Hooks fail closed (#23)                          | unit                 |
| `b3f9a9c` | fix(voice): ground answers in report findings                                            | Voice deterministic safety (#24)                 | unit                 |
| `34b568d` | fix(voice): keep longer spoken answers audible                                           | Voice deterministic safety (#24)                 | unit                 |
| `d8bc20e` | fix(voice): retry transient local AI transcription failures                              | Voice deterministic safety (#24)                 | unit                 |
| `33d4315` | fix(voice): proxy Workers AI during local development                                    | Voice deterministic safety (#24)                 | unit                 |
| `dbddd0b` | fix(voice): return each generated answer once                                            | Voice deterministic safety (#24)                 | unit                 |
| `843bf33` | fix(voice): deploy against the production app origin                                     | Voice deterministic safety (#24)                 | unit                 |
| `26bc389` | fix(voice): unmute after greeting and return a complete spoken answer                    | Voice deterministic safety (#24)                 | unit                 |
| `d0726fa` | fix(voice): keep the call open for two-way turns after the greeting                      | Voice deterministic safety (#24)                 | unit                 |
| `6838e5e` | fix(ui): style select menus with the same dropdown as the trigger                        | Excerpts are bounded (#40)                       | gap (e2e, HA-006)    |
| `0e3fc7e` | fix(records-chat): route emergency, record, education, and nav turns separately          | Chat routing and scoping                         | unit                 |
| `05f6ac8` | fix(records-chat): select reports by question instead of dumping recents                 | Chat routing and scoping                         | unit                 |
| `31f273b` | fix(scheduler): keep doctor pick, slots, and reschedule confirms usable                  | Scheduler never confirms without a payload (#25) | unit                 |
| `7c4852a` | fix(appointments): jump to the next clinic day when a date has no times                  | Scheduler never confirms without a payload (#25) | unit                 |
| `80ef247` | fix(scheduler): strip leaked doctor JSON, format slots, resolve tomorrow                 | Scheduler never confirms without a payload (#25) | unit                 |
| `e1b3c83` | fix(appointments): hide slots that have already passed                                   | Scheduler never confirms without a payload (#25) | unit                 |
| `c51e087` | fix(scheduler): validate booking proposals                                               | Scheduler never confirms without a payload (#25) | unit                 |
| `33f5717` | fix(chat): render markdown break tags, widen chat layout, and guard scheduler bookings   | Scheduler never confirms without a payload (#25) | unit                 |
| `f8265eb` | fix(scheduler): make booking follow-ups resilient                                        | Scheduler never confirms without a payload (#25) | unit                 |
| `f11e03d` | fix(scheduler): retry transient AI failures, list only free slots, strict booking fields | Scheduler never confirms without a payload (#25) | unit                 |
| `e1359cf` | fix(scheduler): align chat bubbles, strip stray markdown, wrap long lines                | Scheduler never confirms without a payload (#25) | unit                 |
| `9fa4e77` | fix(3d): move affected region label outside canvas                                       | 3D label placement (visual)                      | gap (e2e, HA-006)    |
| `f315370` | fix(3d): reduce affected-area label obstruction                                          | 3D label obstruction (visual)                    | gap (e2e, HA-006)    |
| `4ad2082` | fix(3d): enable direct free mouse rotation                                               | 3D mouse rotation (visual)                       | gap (e2e, HA-006)    |
| `c2086c1` | fix(3d): keep model scale stable while scrolling                                         | Model scale never vanishes (#27)                 | property             |
| `c24220e` | fix(3d): center models and remove automatic motion                                       | 3D centering/motion (visual)                     | gap (e2e, HA-006)    |
| `4037d97` | fix(3d): viewport-fit framing, mouse-only motion by default                              | 3D viewport framing (visual)                     | gap (e2e, HA-006)    |
| `fcfd456` | fix(3d): serve local GLBs past middleware; local-first model sourcing                    | Local GLB sourcing past middleware               | unit (registry test) |
| `ba7beaf` | fix(dashboard): active appointments card replaces redundant totals                       | Scheduler never confirms without a payload (#25) | unit                 |
| `f77ede8` | fix(meds): skeleton loading, decoupled signals fetch, skip FDA lookup without pairs      | Excerpts are bounded (#40)                       | gap (e2e, HA-006)    |
| `b3242e1` | fix(packet): real tables, unicode-safe text, pagination in doctor PDF                    | Packet page disclaimer + no lost rows (#21)      | unit                 |
| `4ebba8e` | fix(reports): true fixed header/scroll-body/fixed footer dialog layout                   | Excerpts are bounded (#40)                       | gap (e2e, HA-006)    |
| `ee35068` | fix(reports): pin share/download actions as sticky dialog footer                         | Excerpts are bounded (#40)                       | gap (e2e, HA-006)    |
| `4f90d62` | fix(dialog): constrain dialog height to viewport with internal scroll                    | Excerpts are bounded (#40)                       | gap (e2e, HA-006)    |
| `b92a077` | fix(landing): individual feature cards instead of hairline grid                          | Excerpts are bounded (#40)                       | gap (e2e, HA-006)    |
| `8544021` | fix(appointments): runnable provider seeding and lazy DB env                             | Scheduler never confirms without a payload (#25) | unit                 |
| `1b6fe8c` | fix(ingest): lenient per-item lab extraction with flag normalization                     | Extraction never throws on partial rows          | unit                 |
| `fd6a5a2` | fix(content): clean excerpts in lists, rendered markdown on shares                       | property (row 40)                                |
| `8563fab` | fix(theme): lock light theme and silence theme hydration warning                         | Excerpts are bounded (#40)                       | gap (e2e, HA-006)    |
| `4433e76` | fix(safety): preserve triage fallback and reject bad share tokens                        | Red flag always escalates (#8, #9)               | unit                 |
| `aa10cb6` | fix(ui): improve responsive keyboard accessibility                                       | Excerpts are bounded (#40)                       | gap (e2e, HA-006)    |
| `92eaeeb` | fix(platform): harden auth chat and appointment workflows                                | Scheduler never confirms without a payload (#25) | unit                 |

## Known gaps (explicit)

- **Presentation fixes (13 commits, marked `gap (e2e, HA-006)` above)**: 3D
  framing, dialog layout, sticky footers, theme locking, responsive keyboard
  access. Their proof is the browser e2e, which needs Clerk credentials. Not
  claimed as covered.

### Per-commit reason for the remaining presentation gaps

Each of these has no pure surface to quantify; the exact reason is recorded
instead of a forced property:

- `6838e5e` fix(ui) select menus: visual styling. Only a browser can see it (HA-006).
- `f77ede8` fix(meds) skeleton/decoupled fetch/FDA skip: render and network timing. Browser (HA-006).
- `4ebba8e` fix(reports) dialog header/scroll/footer: CSS layout. Browser (HA-006).
- `ee35068` fix(reports) sticky share/download footer: CSS layout. Browser (HA-006).
- `4f90d62` fix(dialog) height constrained to viewport: CSS layout. Browser (HA-006).
- `b92a077` fix(landing) feature cards: visual layout. Browser (HA-006).
- `8563fab` fix(theme) lock light theme: a hydration mismatch is only observable in a browser (HA-006).
- `aa10cb6` fix(ui) responsive keyboard accessibility: focus and keyboard behaviour; Playwright is the proof (HA-006).
- `9fa4e77`, `f315370` fix(3d) labels: canvas geometry and overlap. Only a rendering browser can judge it (HA-006).
- `4ad2082`, `c24220e`, `4037d97` fix(3d) rotation/centering/framing: canvas interaction and layout. Browser only (HA-006).

- **Meds/platform UI fixes**: skeleton loading and fetch decoupling are
  rendering behaviour; no pure function exists to property-test. Same e2e
  block. `92eaeeb` fix(platform) is route wiring and UI across auth, chat and
  appointments: its identity part is covered by the identity-safety meta test,
  its chat/scheduler parts by the record-chat and scheduler properties, and the
  rest only by e2e (HA-006).
- **Voice worker safety** (`fix(voice) f2ef657` and the call-flow fixes): the
  deterministic safety layer lives in `cloudflare/voice-agent` and is covered
  by that package's own suite, not by this catalog. The repo-side capability
  contract is row 35.
- **No strict formal proofs**: TLA+/Alloy/Lean is not set up. The strongest
  evidence here is bounded-exhaustive model checking (rows 2, 3, 36, 37, 38)
  and fast-check properties. A bounded proof is not a general proof.
- **Deletion ceiling**: knip reports zero unreachable files and now zero
  unused exports/types across 29,915 lines of `src` TS/TSX. The repository
  composition is `src` 30,025, tests 12,482, scripts 4,227, cloudflare 2,577,
  eval 305 lines: "half the codebase" (~25k lines) is more than tests, scripts,
  the worker and eval combined, so it could only come from working application
  code. The measured dead-code deletion is ~200 lines.
- **100x**: only `buildSeries` has a same-process A/B above 100x (107.5x,
  161.1x, 162.4x). Every other dimension has a measured improvement or a floor
  in `docs/performance/BENCHMARKS.md`, not a 100x.
