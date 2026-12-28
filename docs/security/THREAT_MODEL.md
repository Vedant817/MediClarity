# MediClarity threat model (T2.1)

**Source baseline** · `6412a63` · Static review of seven flows. A path in code does not establish production enablement, vendor approval, residency or successful enforcement. The [data flow policy](DATA_FLOW_POLICY.md) governs permitted processing. The companion `DATA_INVENTORY.md` tracks fields. See the [playbook](../../MEDICLARITY_BUILD_PLAYBOOK.md) §8 for control specifications and the [ledger](../agent/PROGRESS.md) for status.

**Decisions before real data.** Resolve voice persistence and processor scope (V3–V5), authorize callback recipients and constrain delivery (L6), and verify protection of every copy including temporary chunks and dumps (U3, A5). A successful login, valid signature or private bucket alone cannot establish those properties.

## Assets and trust boundaries

| Class | Assets and handling                                                                                                                                          |
| ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| D0    | Public content and allowlisted operational metadata. Only scrubbed, content-free events may enter telemetry.                                                 |
| D1    | Clerk subject and contact details, customer, invoice and payment identifiers. Keep health content out of identity and billing.                               |
| D2    | Structured PHI including lab values, units, dates, flags, provenance, medicines, appointments and corrections. Protect integrity as well as confidentiality. |
| D3    | PDF, image, metadata, chunks, OCR input and source copies. Treat a usable object URL as access to the document.                                              |
| D4    | Free-text PHI including extracted text, summaries, feedback, conversations, audio, transcripts and model context. Derived text can also contain D1–D3.       |
| D5    | Access history, actor and resource links, IP hashes and chain heads. Restrict access, preserve integrity and minimize linkability.                           |

Protect credentials separately from D0–D5. Sessions, API keys, share links, signing secrets, database credentials and recovery keys must never reach logs, analytics, error reports or examples. Copies inherit the highest applicable restrictions.

Diagram labels identify **C** untrusted client, **P** application process, **D** persistent store, **X** separately trusted processor or network destination, and **O** privileged operator. Each change of zone crosses a trust boundary. Separate X nodes also have independent permissions. Arrows label data transfers, including sensitive return paths. Conditional paths depend on flags, provider and request type. Repeated stores represent logical subsets of MongoDB unless named otherwise.

- At C → P, validate input and derive the user from Clerk on the server. A resource ID only selects within that authority. Lab keys, public share capabilities, voice signatures and payment signatures have distinct, limited authority. Never accept a client role, user or organization as identity (T2.2, T7.1, T7.3).
- At P → D, scope every read, join, update and cache entry. Plan tenant-bound authenticated encryption, migration and erasure across copies (T2.3–T2.6, T2.15). Assume a database reader can see ordinary fields. Infrastructure encryption and operator access controls require separate evidence.
- At P → X, minimize inputs, check processor and purpose, and fail closed on disallowed fallback. `src/lib/llm.ts` defaults to Ollama and rejects production Groq. Keep nonproduction hosted runs synthetic. Apply D0-only redaction to successes and failures (`src/lib/logger.ts`, `src/lib/telemetry.ts`, T3.1, T3.12, T5.1–T5.6).
- At O → D, operating credentials can bypass application filters. Separate roles, require approved production operations, and retain independent access evidence (T2.14, T2.17, T11.7).

Each row considers **S** spoofing, **T** tampering, **R** repudiation, **I** information disclosure, **D** denial of service and **E** elevation of privilege for one diagram element and its transfers. Entries describe possible failures. The final column gives controls to retain, verify or implement, without implying task completion.

## 1. Upload and ingest

`src/app/api/reports/ingest/route.ts` accepts multipart data or assembles a user-scoped session. It validates bytes, checks for a PDF text layer, checks the user/file hash, budgets and reserves quota, then uploads. A usable text layer avoids vendor OCR but does **not** skip storage. Extraction, normalization and guarded summary precede the response. Enrichment may continue via `after`. Cleanup on caught failures cannot guarantee recovery after process loss.

```mermaid
flowchart LR
  U1["U1 C Patient"] -->|session and file or chunks| U2["U2 P Upload and ingest"]
  U2 <-->|chunks, quota, reports, labs and audit| U3[("U3 D MongoDB")]
  U2 -->|file| U4[("U4 X Cloudinary or S3")]
  U4 -->|object locator| U2
  U2 -->|scan or image URL| U5["U5 X Mistral OCR"]
  U5 -->|read source| U4
  U5 -->|text| U2
  U2 <-->|document text and generated fields| U6["U6 X Ollama"]
  U2 -->|result or status| U1
```

`src/lib/storage.ts` distinguishes signed S3 reads from legacy Cloudinary delivery. Separate authenticated paths remain for `/api/upload` (Cloudinary), `/api/ocr` (trusted URL) and `/api/summaries` (text). `src/app/api/reports/save/route.ts` returns 410 after authentication. Keep equivalent controls until retirement.

| ID  | S                | T                    | R                   | I              | D                 | E                      | Controls and tasks                                                                                              |
| --- | ---------------- | -------------------- | ------------------- | -------------- | ----------------- | ---------------------- | --------------------------------------------------------------------------------------------------------------- |
| U1  | Fake accounts    | Mislabelled file     | Disputed submission | Embedded GPS   | Free-tier farming | Claimed plan           | Verify email, limit signup velocity and bind quota to server identity (T2.18, T2.11).                           |
| U2  | Borrowed session | Mixed chunks         | Missing completion  | Error detail   | Expensive parsing | Foreign session        | Check owner, size and format before work, reconcile reservations and retire duplicate paths (T2.19, T3.6–T3.8). |
| U3  | False writer     | Partial labs         | Missing audit       | Orphan chunks  | Quota exhaustion  | Cross-user dedupe      | Scope hashes, expire chunks, encrypt fields and audit finalization (T2.4, T2.14, T2.15, T3.6).                  |
| U4  | Wrong bucket     | Replaced bytes       | Untracked read      | Leaked URL     | Storage outage    | Broad object role      | Authenticate delivery, verify migration checksums, encrypt bytes and proxy authorized reads (T2.7, T2.8).       |
| U5  | Wrong service    | OCR corruption       | Unknown version     | Vendor copy    | Page overload     | Excess read scope      | Limit access to one object, bound pages, record versions and evaluate local OCR (T1.8, T3.9, T3.10).            |
| U6  | Wrong model      | PDF prompt injection | Untraceable output  | Prompt capture | Retry storm       | Document directs tools | Isolate document text, disable extraction tools, ground fields and guard summaries (T3.3, T3.11, T4.10).        |

## 2. Lab API

`src/app/api/v1/structure/route.ts` returns synchronous results. `src/app/api/v1/jobs/route.ts` creates or reuses a job and schedules new work via `after`. `src/lib/api-keys.ts` looks up a non-revoked key by hash. Sandbox results are synthetic. Live paths check subscription and budget. `src/lib/safe-fetch.ts` pins document requests and bounds reads. `src/lib/lab-structure.ts` sends bytes through `src/lib/ocr.ts` for vendor upload and OCR, then uses local inference.

```mermaid
flowchart LR
  L1["L1 C Lab"] -->|key, document URL, optional job callback| L2["L2 P Structure and jobs"]
  L2 <-->|key, usage, subscription, job and result| L3[("L3 D MongoDB")]
  L2 <-->|validated request and bytes| L4["L4 X Document host"]
  L2 <-->|file and OCR text| L5["L5 X Mistral"]
  L2 <-->|text and structured output| L8["L8 X Ollama"]
  L2 -->|signed result or error| L6["L6 X Callback recipient"]
  L2 -->|customer and usage event| L7["L7 X Stripe"]
  L2 -->|result, job receipt or poll response| L1
```

**SSRF boundary.** In `src/lib/lab-jobs.ts`, callback registration checks HTTPS and public resolution. Delivery uses a separate timed fetch. Apply destination controls at every delivery and redirect. A signature authenticates a message but cannot authorize its recipient. Success includes the result and failure can include error text. Treat both as sensitive.

| ID  | S               | T               | R                   | I                  | D                  | E                    | Controls and tasks                                                                                             |
| --- | --------------- | --------------- | ------------------- | ------------------ | ------------------ | -------------------- | -------------------------------------------------------------------------------------------------------------- |
| L1  | API key theft   | Changed request | Disputed usage      | Key in logs        | Burst traffic      | Sandbox to live      | Rotate and revoke keys, separate environments, scope permissions and throttle (T7.4, T2.11, T2.17).            |
| L2  | Wrong principal | Replay mismatch | Missing job history | Foreign poll       | Lost deferred work | Job after revoke     | Bind job and fingerprint to key, recheck revocation and erasure, use durable processing (T7.6, T7.9, T3.5).    |
| L3  | False owner     | Changed result  | Missing usage       | Stored URLs        | Job buildup        | Cross-key read       | Enforce owner filters, encrypt and expire payloads, reconcile usage (T2.2, T2.4, T2.15, T7.5).                 |
| L4  | DNS change      | Wrong content   | Unknown origin      | Signed query leak  | Large response     | Internal reach       | Pin public addresses per hop, cap time and bytes, validate file contents and redact URLs (T2.10, T2.19, T5.1). |
| L5  | Wrong endpoint  | Misread values  | Model drift         | Retained file      | Slow OCR           | Excess vendor access | Restrict endpoint, minimize retention, track model and bound calls (T1.8, T3.9, T3.10).                        |
| L6  | False recipient | Altered payload | Delivery dispute    | Result misdelivery | Retry load         | SSRF                 | Verify destination authority, pin outbound requests, sign and minimize bodies, bound retries (T2.10, T7.10).   |
| L7  | Wrong customer  | Duplicate meter | Missing receipt     | PHI in metadata    | Meter outage       | Wrong entitlement    | Bind customer server-side, send usage only and reconcile unique events (T7.5).                                 |
| L8  | Wrong provider  | Invented fields | Unknown pipeline    | Text egress        | Token exhaustion   | Model assigns codes  | Allowlist inference, validate provenance and use reviewed mappings only (T3.1, T3.3, T4.2, T4.3).              |

## 3. Share

`src/app/api/share/route.ts` checks the owner and entitlement before creation and scopes revocation to the owner. It can snapshot visualizations using the U6 inference path. `src/lib/share.ts` generates 32 random bytes, stores a SHA-256 digest and checks expiry and revocation at read time. The optional email does not prove who opens a link. Both `src/app/share/[token]/page.tsx` and `src/app/api/share/[token]/route.ts` use the same reader and defer view auditing.

```mermaid
flowchart LR
  S1["S1 C Owner"] <-->|report selection, link and revoke| S2["S2 P Share management"]
  S2 <-->|owner check, token hash, expiry and audit| S3[("S3 D MongoDB")]
  S1 -->|bearer link outside app| S4["S4 C Recipient"]
  S4 <-->|token and rendered report or JSON| S5["S5 P Public reader"]
  S5 <-->|grant, selected data and view audit| S3
```

| ID  | S                 | T                  | R                   | I                     | D                   | E                  | Controls and tasks                                                                                                                                            |
| --- | ----------------- | ------------------ | ------------------- | --------------------- | ------------------- | ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| S1  | Stolen session    | Wrong selection    | Denied grant        | Share link leaks      | Bulk grants         | Foreign report     | Verify ownership and audit creation and revocation (T2.2, T2.12, T2.14).                                                                                      |
| S2  | False owner       | Changed lifetime   | Lost revoke         | Token logging         | Repeated generation | Broader access     | Bound lifetime, scope changes to owner and rate-limit generation (T2.11, T2.12).                                                                              |
| S3  | Forged grant      | Swapped report     | Edited trail        | Email exposure        | Stale grants        | Foreign join       | Bind owner and report on every join, hash tokens, expire grants and protect audit (T2.2, T2.12, T2.14).                                                       |
| S4  | Forwarded link    | Copied output      | Unknown viewer      | History and downloads | Repeated views      | Access past intent | Offer secondary verification, watermark downloads and support immediate revoke (T2.12). Copies already saved cannot be recalled.                              |
| S5  | Spoofed viewer IP | Changed projection | Deferred audit lost | New report fields     | Public traffic      | Overbroad read     | Trust only known proxy metadata, allowlist output fields, suppress referrers and indexing, limit views and verify audit delivery (T2.9, T2.11, T2.12, T2.14). |

The reader excludes OCR and file URL from the report and selects lab fields explicitly. Test both outputs when the report schema changes, since exclusions do not automatically hide new fields (T2.19).

## 4. Chat

`src/app/api/chat/route.ts` accepts client-supplied OCR, summary and messages. Treat all as assertions. `src/app/api/chatbot/chat/route.ts` retrieves user-scoped records and history. In `src/lib/record-tools.ts` the question drives deterministic tool selection over supplied records. Keep that distinction when testing document prompt injection.

```mermaid
flowchart LR
  C1["C1 C Patient"] <-->|session, supplied context and reply| C2["C2 P Report chat"]
  C1 <-->|session, question and reply| C3["C3 P Record chat and tools"]
  C2 <-->|conversation| C4[("C4 D MongoDB")]
  C3 <-->|history, reports, labs, medications and visits| C4
  C2 <-->|prompt and answer| C5["C5 X Ollama"]
  C3 <-->|selected context and answer| C5
```

| ID  | S              | T                     | R                    | I                     | D                | E                         | Controls and tasks                                                                                                      |
| --- | -------------- | --------------------- | -------------------- | --------------------- | ---------------- | ------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| C1  | Borrowed login | Fabricated history    | Disputed turn        | Shared screen         | Message flood    | Foreign session ID        | Authenticate, bind session to user, validate and bound messages (T2.2, T2.11, T2.19).                                   |
| C2  | False author   | Invented OCR          | Unknown input source | Full prompt           | Long history     | Text treated as authority | Separate untrusted content, cap context and enforce output safety (T3.9, T3.11, T4.9).                                  |
| C3  | False owner    | Injected instructions | Untracked selection  | Unrelated records     | Broad search     | Tool misuse               | Scope before retrieval, keep tools read-only and record content-free operation metadata (T2.2, T3.11, T5.3).            |
| C4  | Wrong writer   | Mixed sessions        | Lost history         | Transcript disclosure | Unbounded growth | Cross-user join           | Enforce tenant predicates, encrypt and erase message copies, bound reads (T2.2, T2.4, T2.15, T9.3).                     |
| C5  | Wrong endpoint | Unsafe answer         | Unknown model        | Context in traces     | Token exhaustion | Model directs actions     | Apply budget and consent gates, pin provider, exclude prompt capture and test refusals (T3.1, T3.9, T4.9, T5.4, T11.1). |

## 5. Voice

`src/app/api/voice/session/route.ts` checks login, consent and budget before issuing a short-lived capability. `cloudflare/voice-agent/src/server.ts` verifies the connection and requests context. `src/app/api/voice/context/route.ts` checks service authentication, capability, consent and nonce before loading records via `src/lib/patient-context.ts`. The subject comes from verified claims.

```mermaid
flowchart LR
  V1["V1 C Microphone client"] <-->|session and capability| V2["V2 P Session mint"]
  V2 <-->|consent and budget| V6[("V6 D MongoDB")]
  V1 <-->|capability, audio and speech| V3["V3 X Worker and Durable Object"]
  V3 <-->|signed request and selected context| V4["V4 P Context API"]
  V4 <-->|nonce, consent and patient records| V6
  V3 <-->|audio, keyterms, transcript and answer| V5["V5 X Workers AI"]
  V3 <-->|session and patient context| V7[("V7 D Durable Object SQL")]
```

**Policy discrepancy.** The policy lists Cloudflare transport as D1 and Workers AI as transient D4. The Worker stores `context_json` in `patient_session_context` and reloads it. Context can include D2 lab results and D4 summaries. Transcription hints and the answer prompt also use context. Require processor review, minimization, deletion evidence and policy alignment before real PHI. A connection expiry does not demonstrate deletion (T2.15, T2.16, T10.2).

| ID  | S                 | T                       | R                 | I                | D                | E                                   | Controls and tasks                                                                                               |
| --- | ----------------- | ----------------------- | ----------------- | ---------------- | ---------------- | ----------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| V1  | Stolen capability | Misheard input          | Disputed speech   | Nearby listeners | Open microphone  | Reused session                      | Restrict microphone access, expire capabilities and confirm unclear speech (T2.9, T2.16, T10.2).                 |
| V2  | False caller      | Client-selected subject | Missing usage     | Cached token     | Mint flood       | Excess minutes                      | Derive subject, keep no-store responses, meter by user and plan (T2.11, T2.16).                                  |
| V3  | Wrong connection  | Mixed sessions          | Missing end event | Context exposure | Idle sockets     | Wrong agent binding                 | Bind session and subject, rotate secrets, enforce concurrency and hard stops (T2.16, T2.17).                     |
| V4  | False service     | Altered request         | Replay ambiguity  | Excess context   | Repeated queries | Subject substitution                | Verify signed body, freshness and single-use nonce, recheck consent and limit fields (T2.2, T2.6, T2.17, T11.1). |
| V5  | Wrong model       | Transcript drift        | Unknown version   | PHI in hints     | Long turns       | Spoken instructions override safety | Minimize prompts, enforce turn timeouts and voice safety, evaluate self-hosted processing (T4.9, T10.2).         |
| V6  | False reader      | Changed consent         | Lost nonce        | Clinical history | Nonce growth     | Foreign records                     | Scope reads, enforce atomic nonce use and expiry, encrypt records (T2.2, T2.4, T2.16).                           |
| V7  | Wrong session     | Stale context           | Unproven purge    | Persistent copy  | Abandoned state  | Reuse after withdrawal              | Minimize persistence, enforce expiry and include remote state in erasure verification (T2.6, T2.15, T11.1).      |

## 6. Billing webhooks

`src/app/api/webhooks/stripe/route.ts` verifies the raw event before `src/lib/stripe-events.ts` handles it. Stripe can re-fetch subscription state. `src/app/api/webhooks/razorpay/route.ts` delegates verification and parsing to `src/lib/billing/razorpay.ts` and handles snapshots and invoices. Both use `src/lib/webhook-events.ts` for claims and completion and `src/lib/subscription-sync.ts` for subscription updates. Keep all patient content out of these flows.

```mermaid
flowchart LR
  B1["B1 X Stripe"] -->|signed event| B3["B3 P Stripe handler"]
  B3 <-->|subscription lookup| B1
  B2["B2 X Razorpay"] -->|signed event| B4["B4 P Razorpay handler"]
  B3 <-->|claim, subscription, invoice and credits| B5[("B5 D MongoDB")]
  B4 <-->|claim, subscription and invoice| B5
  B5 -->|plan and credit state| B6["B6 P Entitlement checks"]
```

| ID  | S                   | T                | R                    | I                 | D                     | E                     | Controls and tasks                                                                              |
| --- | ------------------- | ---------------- | -------------------- | ----------------- | --------------------- | --------------------- | ----------------------------------------------------------------------------------------------- |
| B1  | False sender        | Reordered events | Disputed charge      | Customer metadata | Retries               | False upgrade         | Verify Stripe signature, refresh authoritative state and reconcile (T2.13).                     |
| B2  | Wrong provider      | Changed snapshot | Missing invoice link | Billing details   | Event flood           | Wrong plan            | Verify provider-specific signature and bind invoice to known subscription (T6.6, T2.13).        |
| B3  | Wrong signing key   | Repeated credit  | Lost outcome         | Raw body logs     | Slow lookup           | Wrong user grant      | Rotate secrets, claim event, deduplicate grants and record failure safely (T2.13, T2.17, T6.8). |
| B4  | False account       | Stale update     | Ambiguous retry      | Error detail      | Concurrent deliveries | Cross-account invoice | Enforce monotonic updates, scoped claims and bounded retries (T2.13, T6.6).                     |
| B5  | Unauthorized writer | Partial effect   | Missing ledger       | Invoice exposure  | Stuck claim           | Edited entitlement    | Restrict writes, reconcile interrupted claims and verify single effects (T2.13, T6.8, T9.7).    |
| B6  | Claimed tier        | Stale balance    | Disputed consumption | Foreign status    | Quota contention      | Paid feature access   | Read plan server-side and reserve credits atomically (T6.2, T6.8).                              |

## 7. Admin and scripts

`src/lib/admin.ts` checks an allowlist of Clerk subjects. `src/app/api/admin/overview/route.ts` returns aggregates, while `src/app/api/admin/feedback/route.ts` reads user-written support content. Both attempt admin audit writes. Feedback catches audit failure, so a successful response alone cannot prove an audit record.

```mermaid
flowchart LR
  A1["A1 O Operator"] <-->|Clerk session and restricted views| A2["A2 P Admin routes"]
  A2 <-->|counts, feedback and access events| A3[("A3 D MongoDB")]
  A1 -->|separate credentials and approved scope| A4["A4 O Maintenance scripts"]
  A4 <-->|backup reads, restore, migration and erasure| A3
  A4 <-->|compressed collections and manifest| A5[("A5 D Backup directory")]
  A3 -->|audit events| A6["A6 O Chain verification and export"]
  A6 -->|verification status and chain heads| A1
```

`scripts/account/erase-user.mjs` and `scripts/migrations/run-renormalize.mjs` run outside the HTTP gate. `scripts/ops/backup.mjs` and `scripts/ops/restore.mjs` use `src/lib/backup.ts`. The dump covers Mongo collections, excluding external object bytes. Restore requires explicit confirmation and verifies each checksum before replacing that collection. A later failure can leave a partial restore. Gzip and a co-located checksum manifest provide neither confidentiality nor independent proof of origin.

| ID  | S                        | T                 | R               | I                 | D                       | E                        | Controls and tasks                                                                                                                  |
| --- | ------------------------ | ----------------- | --------------- | ----------------- | ----------------------- | ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------- |
| A1  | Stolen operator identity | Wrong environment | Shared account  | Local copies      | Accidental interruption | Standing privilege       | Require named access, MFA, justification and periodic review (T11.7, T2.17).                                                        |
| A2  | False admin              | Changed allowlist | Lost audit      | Support PHI       | Wide queries            | Unauthorized console     | Verify server allowlist per request, bound projections and alert on audit failure (T11.7, T2.14, T5.7).                             |
| A3  | Rogue DB principal       | Altered rows      | Edited logs     | Insider DB access | Bulk locks              | Tenant bypass            | Separate database and key roles, encrypt fields and restrict audit writes (T2.3–T2.5, T2.14).                                       |
| A4  | Wrong credentials        | Wrong target      | Unrecorded run  | Console output    | Partial restore         | Broad writes             | Preflight target and full manifest, dry-run migrations, isolate restores and verify counts, types and erasures (T2.5, T2.15, T9.5). |
| A5  | False archive            | Replaced manifest | Unknown custody | Backup theft      | Lost archive            | Restored revoked access  | Encrypt independently, separate keys and integrity evidence, expire backups and replay erasures before serving (T2.3, T2.15, T9.5). |
| A6  | False verifier           | Rewritten history | Missing tail    | Linked actors     | Export failure          | Audit writer can rewrite | Use an insert-only writer with read access, verify sequence and compare against independently retained immutable heads (T2.14).     |

`scripts/security/verify-audit-chain.mjs` and `scripts/security/export-audit-heads.mjs` provide verification and export. Production role separation and immutable storage need independent confirmation (HA-011). Verify object recovery separately from the DB drill (HA-012, T9.5). Verify at-rest protection against actual deployment settings (HA-015).

## Review criteria

Use synthetic fixtures and isolated stores. These are acceptance checks for the mapped tasks, not reported results.

1. Demonstrate that a second principal cannot read, update, export or resume another principal’s data. Include chunks, jobs, chats, voice sessions and revoked shares. Verify that admin access and failed audit writes are observable without content (T2.14, T2.19, T7.3).
2. Trace permitted destinations through normal operation, fallback, retry and cancellation. Check that withdrawal stops new processing and that deletion covers jobs, remote context, object versions, caches and restored copies (T2.10, T2.15, T3.9, T11.1).
3. Verify one quota or billing effect per accepted operation under duplicate delivery and interruption. Verify resource limits across replicas. The in-memory buckets in `src/lib/rate-limit.ts` alone cannot establish a fleet-wide limit (T2.11, T2.13, T3.7, T7.5).
4. Keep clinical integrity independent of generated text. Only lab-provided ranges support flags, otherwise mark unknown. Only reviewed mappings supply LOINC, otherwise retain local identity and provenance. Require an information-only disclaimer, no diagnosis, prescribing, dosing or disease triage, and conservative doctor or emergency guidance (112 in India) without reassurance for critical values or red flags (T4.2, T4.5, T4.6, T4.8–T4.10).
5. Revisit the affected diagram, inventory and policy together when a principal, processor, persisted field, output or retention rule changes. Record unresolved gaps in the [findings ledger](../agent/FINDINGS.md).
