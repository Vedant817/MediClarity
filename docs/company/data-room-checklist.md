# Data room checklist (T12.11)

_Last updated: 2026-12-26. Status key: **Ready** = exists in repo (link may still need external hosting `[HA]`); **Draft** = exists as draft, needs founder/legal review; **`[HA]`** = human action only; **`[TBD by founder]`** = founder supplies verified item. Nothing here claims certification, customers, or revenue that does not exist._

| # | Item | Location / evidence | Status |
| --- | --- | --- | --- |
| 1 | Incorporation certificate / entity details | Founder records (outside repo) | `[HA]` `[TBD by founder]` |
| 2 | Cap table | Founder records (outside repo) | `[HA]` `[TBD by founder]` |
| 3 | IP assignment (founder + any contractors/contributors) | Founder/legal records; verify repo history first | `[HA]` `[TBD by founder]` |
| 4 | Privacy policy (public) | `/privacy` page (launch draft) — **measured** (`README.md`) | Draft — legal review pending (HA-008) |
| 5 | Terms / contact | `/terms`, `/contact` (launch drafts) — **measured** (`README.md`) | Draft — legal review pending |
| 6 | Data-flow & processor policy | `docs/security/DATA_FLOW_POLICY.md` — **measured** | Ready (living doc; transitional processors disclosed) |
| 7 | Clinical intended-use & safety record | `docs/clinical/CLINICAL_ACCEPTANCE.md` (+ `SURFACES.md`) — **measured** | Draft for review; regulatory/legal sign-off pending (HA-008); product/clinical PASS-WITH-MINORS 2026-12-10 |
| 8 | Security overview | `docs/security/DATA_FLOW_POLICY.md`, `docs/ops/SLO.md`, `docs/performance/BENCHMARKS.md` (Suite 8) — **measured** | Ready as overview; no certification claimed (N9/N10) |
| 9 | Architecture | `docs/architecture/CURRENT.md` (+ `ROUTES.md`) — **measured** (baseline v0.2.0-rc; re-verify currency before sending) | Ready with freshness check |
| 10 | Accuracy methodology | `/accuracy` (`src/app/accuracy/page.tsx`, `src/lib/accuracy-data.ts`), `docs/performance/BENCHMARKS.md`, `docs/eval/RESULTS.md` — **measured** | Ready; missed targets stated on-page |
| 11 | Financial model | `docs/company/financial-model.md`, `docs/company/financial-model.csv`, `docs/company/model-inputs.json`, `scripts/company/build-financial-model.ts` — **measured** prices; assumptions labelled | Ready as model (assumptions `TBD — verify`) |
| 12 | Metrics definitions | `docs/company/metrics-spec.md`, `docs/analytics/FUNNELS.md` — **measured** events | Ready; emission gaps disclosed |
| 13 | Competitor analysis | `docs/company/competitors.md` — external cells `TBD (verify vendor site before use)` | Draft; complete verification backlog before external citation |
| 14 | Go-to-market pack | `docs/company/landing-copy.md`, `docs/company/launch-plan.md`, `docs/company/outreach/templates.md` — drafts only | Draft — human executes sends |
| 15 | Fundraising drafts | `docs/company/yc/application.md`, `docs/company/yc/video-script.md`, `docs/company/deck/deck.md` — `[TBD by founder]` traction/ask/entity | Draft — founder completes + submits |
| 16 | Contracts / LOIs / pilot agreements | Signed documents only (outside repo) | `[HA]` `[TBD by founder]` — real only; never fabricate |
| 17 | Billing/entitlement evidence | Live Stripe/Razorpay records + `src/config/product.ts` catalog — **measured** config | `[HA]` export when live; config ready |
| 18 | Product demo | `docs/company/demo-script.md`, `docs/company/yc/video-script.md` (+ founder recording) | Script ready; recording `[TBD by founder]` |
| 19 | Customer/user/revenue evidence | Analytics + billing exports per `metrics-spec.md` | `[TBD by founder]` — insert only verified exports |
| 20 | Compliance certifications (HIPAA/DPDP/SOC 2/CDSCO…) | — | **None exist; do not claim.** Regulatory position is draft (**measured**, `docs/clinical/CLINICAL_ACCEPTANCE.md` §7) |

## Pre-send checks (founder)

- [ ] Items 1–3, 16, 19 completed from real records; secrets/PHI excluded from the room.
- [ ] Item 9 freshness re-checked against current code; item 13 backlog cleared or blocks kept.
- [ ] No certification, customer, LOI, testimonial, revenue, or market-size claim without a dated source.
- [ ] Room hosting/access is a human action (`[HA]`); this checklist itself grants no access.
