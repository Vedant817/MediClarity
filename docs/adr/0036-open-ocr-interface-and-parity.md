# 0036. Open OCR provider interface and the Mistral parity rule

- Status: Accepted (interface + scaffold landed; the production default is unchanged — see Parity rule)
- Date: 2026-12-26
- Phase/Task: P3 / T3.10
- Builds on: ADR-0018 (OCR stack: pdf.js first, Mistral transitional)

## Context

Production OCR today is `src/lib/ocr.ts`: the Mistral vendor path for scanned
PDFs and photos, with `src/lib/pdf-text-layer.ts` (pdf.js) answering
born-digital PDFs from their embedded text layer first. That split is
already the right shape — born-digital PDFs measured at F1 1.0 (strict rows)
on the MediClarity-IN suite (ADR-0018) — but the scanned/photo path sends PHI
to a third-party vendor, and every alternative engine measured so far
(Docling, PaddleOCR, VLM, docTR, RapidOCR) sits behind ad-hoc benchmark
scripts rather than one callable interface.

Constraints:

- Non-negotiables N1/N2/N3/N5/N7: information-only product, identity derived
  server-side, never invent values/ranges, PHI must be able to stay
  self-hosted. No new npm dependencies for this task.
- The existing Mistral return shape (`ocrSettings()` ids `"pdf-text"` /
  `"mistral"` / `"fixture"`) and the pdf.js `TextLayerResult` shape must
  align cleanly, without modifying `src/lib/ocr.ts` in this task.
- No accuracy claim without a measurement on record. `docs/performance/
  BENCHMARKS.md` contains **no end-to-end Mistral value-F1 numbers** to
  compare any open engine against (see Evidence below) — so this ADR must
  not, and does not, declare parity.

## Evidence on record (BENCHMARKS.md, cited with its gaps)

- **Cloud OCR screening (2026-12-12)**, first 20 files of the standard
  comparison subset of the 222-report ground truth (90 strict rows), hosted
  runners: PaddleOCR 2.10.0 = 79/90 strict rows (87.8%), 67 s total;
  Docling (default pipeline) = 76/90 (84.4%), 249–281 s across three
  deterministic runs. These are strict-row screening numbers on a subset,
  **not** end-to-end value-F1, and their denominators differ from the
  earlier 81-row subset numbers in ADR-0018.
- **RapidOCR full set** (222-report set, corrected scorer): per-type
  strict-row recall spans 0 (`photo_crop`) to 0.87 by input type
  (`scanned` 0.7125); precision is unmeasurable at the OCR stage and stays
  null. CI floors are ratcheted at measured-minus-~0.15, with the
  aspirational targets (scanned ≥ 0.96, photos ≥ 0.93) explicitly unmet.
- **Born-digital LLM stage** recorded `invented_*` failures at the
  extraction layer (3 rows + 3 ranges; the deterministic normalizer stays
  at invented 0) — `invented_* = 0` is therefore a real gate, not a formality.
- **Numeric OCR confidence remains deferred**: the production Mistral path
  returns markdown/text with no per-value scores (BENCHMARKS.md, Goal 5/7
  slice), so no provider today can propagate honest per-value confidence
  through that path; PaddleOCR blocks/confidences are captured by the new
  interface where the engine provides them.

Gap, stated plainly: there is no recorded Mistral baseline on the same
photos + PDFs end-to-end value-F1 protocol, so the parity rule below cannot
be evaluated yet. That measurement is a follow-up, not a number invented here.

## Decision

1. **`OcrProvider` abstraction** (`src/server/ocr/types.ts`): every backend
   implements `{ readonly id, readonly selfHosted, recognize(bytes, mime,
   opts?) }` and returns one shape — `OcrResult { pages, provider, model,
   latencyMs, textLayerUsed? }` with `OcrPage { pageNumber, markdown, text,
   blocks?, tables? }` (`blocks` carry `[x0,y0,x1,y1]` bboxes and optional
   confidences). Provider ids: `"pdf-text" | "mistral" | "docling" |
   "paddleocr" | "vlm" | "fixture"` (the first three vendor-era ids match
   `ocrSettings()` verbatim). Errors are a coded `OcrError` with static
   messages: document bytes, response bodies, and credentials are never
   interpolated, so errors are safe to log.
2. **Hybrid modality routing** (`HybridOcrProvider` +
   `selectOcrModality`): born-digital PDFs (`application/pdf` with a usable
   text layer) are answered by the injected `pdfTextExtractor` (the pdf.js
   shape from `src/lib/pdf-text-layer.ts`) with `provider: "pdf-text"`,
   `textLayerUsed: true`, and zero external calls. Scanned PDFs and photos
   delegate to the configured open OCR provider, or the transitional
   fallback when none is configured. An unusable/throwing extractor falls
   through to OCR, mirroring the text layer's never-throws contract.
3. **Self-hosted HTTP providers** (`http-providers.ts`, config injected via
   constructors — no ambient environment reads, zero new dependencies):
   - `DoclingOcrProvider` → self-hosted FastAPI `POST /v1/ocr`
     (`{bytes_base64, mime}` JSON), `AbortSignal.timeout`, strict zod-free
     response validation.
   - `PaddleOcrProvider` → self-hosted PaddleOCR `POST /v1/ocr`, pages with
     bounding boxes and optional confidences.
   - `VlmOcrProvider` → OpenAI-compatible vLLM `/v1/chat/completions` with a
     base64 data-URI image and the conservative transcription prompt
     ("…verbatim to markdown. Preserve tables, units, and printed reference
     ranges exactly. Do not diagnose, interpret, or invent missing values."),
     temperature 0.
4. **Data-residency policy** (`policy.ts`): `assertOcrProviderAllowed`
   refuses every non-self-hosted provider when the per-tenant
   `selfHostedOnly: true` toggle is set, and refuses non-self-hosted
   providers (including transitional `mistral`) for `dataClass: "phi"`
   unless the caller explicitly allowlisted that provider id. The hybrid
   enforces this before delegating; its text-layer branch needs no check
   because it makes no external call. Self-hosted ids: `pdf-text`,
   `docling`, `paddleocr`, `vlm`, `fixture`.
5. **Docling microservice scaffold** (`services/ocr-docling/`): FastAPI
   `GET /health` + `POST /v1/ocr`; lazy `docling` import so the schema and
   health check load cleanly without the package (a clear 503 then); 20 MB
   upload cap; tempfile deleted immediately after conversion; zero PHI
   logging (`--no-access-log`, no content logging). Non-root Dockerfile
   with healthcheck; the Docling version is deliberately left as a
   verify-and-pin step (MIT license noted in `requirements.txt`/`README.md`;
   PaddleOCR Apache-2.0; VLM model licenses checked individually).
6. **Parity rule (default-switch gate):** the production default switches
   from Mistral to an open OCR engine **only when** that engine's
   end-to-end value-F1 — measured through the full ingest/extraction
   pipeline on the same protocol for both photo inputs and PDF inputs —
   is within the 95% confidence interval of Mistral's, **and**
   `invented_*` (values/ranges/codes) is exactly 0. Subset strict-row
   screening numbers (Evidence above) do not satisfy this rule. Until the
   rule is met, Mistral remains the transitional default for tenants who
   allow it, and the hybrid's text-layer branch plus `selfHostedOnly`
   keep the self-hosted path available per tenant.

## Alternatives considered

1. **Replace Mistral with Docling now** — why not: fails the parity rule.
   The best Docling number on record is 76/90 strict rows on a 20-file
   screening subset at 249–281 s; there is no Mistral end-to-end value-F1
   baseline to be "within the 95% CI" of, and no photo+PDF end-to-end run
   for Docling at all.
2. **Call the vendor SDKs directly at each call site** — why not: re-couples
   ingest to one vendor, repeats timeout/error handling, and leaves no seam
   for the `selfHostedOnly` toggle or the parity measurement.
3. **VLM-only OCR** — why not: the qwen2.5vl measurement behind ADR-0018
   (~55 s/image CPU) disqualifies it as the sync default; it stays available
   behind the interface as an escalation/transcription option.
4. **Zod-validated responses** — why not: the validation needed here is
   small and structural; hand-rolled checks keep zero new dependencies and
   the static-message error discipline. (A future task may revisit.)

## Trade-offs

- **Gained:** one interface aligning label ids with the existing
  `ocrSettings()`/`TextLayerResult` shapes; a residency toggle that fails
  closed; a runnable self-hosted Docling scaffold; errors/logs that cannot
  carry PHI; a parity gate that prevents a vendor swap on screening numbers.
- **Given up:** the default stays on Mistral (with its PHI-off-box and
  availability caveats from ADR-0018) until the parity measurement exists;
  the Docling engine itself is not installed/pinned in this scaffold
  (503 path), so the service is a contract + shell, not a measured engine.

## Drawbacks / risks

- **Unmeasured parity:** the 95%-CI comparison needs a Mistral baseline run
  on the frozen protocol; without it the gate can neither pass nor fail —
  recorded as a follow-up rather than papered over.
- **Scaffold drift:** `services/ocr-docling/app.py` returns a single page
  from `export_to_markdown()`; if a future Docling version changes its API,
  the scaffold must be updated and re-screened before the parity run.
- **VLM output is untrusted text:** the conservative prompt reduces (not
  eliminates) interpretation risk; downstream extraction/normalization
  gates (`invented_* = 0`) remain the safety boundary.
- **Latency:** Docling screening ran ~12–14 s/file on cloud CPU; the hybrid
  does not hide that behind the interface — async ingest placement is a
  wiring decision for the follow-up that consumes this interface.

## Reversibility (cost to undo)

Cheap now: nothing in the production path imports `src/server/ocr/` yet, so
deleting the directory + service + this ADR restores today's behavior
exactly. Once ingest wires through `HybridOcrProvider`, switching engines
is a constructor/config change, and switching the default is governed by
the parity rule rather than code structure.

## Follow-ups (tasks/findings created)

- **Parity measurement:** run Mistral and the candidate open engine
  end-to-end (value-F1 on both photos and PDFs, same frozen protocol,
  `invented_*` counted) and record CIs in BENCHMARKS.md; only then revisit
  the default per the parity rule.
- **Wire ingest:** route `src/lib/ocr.ts` call sites through
  `HybridOcrProvider` behind `selfHostedOnly`/data-class policy, with the
  per-tenant toggle persisted (tenant settings) — separate task, includes
  the env/config additions this task deliberately did not touch.
- **Pin + screen Docling:** pin the verified Docling release in
  `services/ocr-docling/requirements.txt`, build the image by digest, and
  re-screen on the full MediClarity-IN set in cloud CI (ADR-0018/0020
  triggers) before any parity claim.
- **PaddleOCR service:** scaffold the sibling microservice on Python 3.12
  (the ADR-0018 revisit trigger) behind the same `/v1/ocr` contract.
