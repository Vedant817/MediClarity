# Outreach templates (T12.8) — DRAFT ONLY

> **Drafts only. A human reviews, personalises, and sends every message. Variables only — zero real people, labs, or lists are included.** Send a pilot invitation only if the offer is real and resourced that week. Never attach real patient documents; demos use synthetic fixtures. Every template keeps the non-diagnostic boundary: MediClarity explains documents and structures labs; it never diagnoses, prescribes, or doses.

Variables: `{{LAB_NAME}}` `{{CITY}}` `{{CONTACT_NAME}}` `{{SENDER_NAME}}` `{{SENDER_ROLE}}` `{{SENDER_PHONE}}` `{{REPLY_EMAIL}}` `{{COMMUNITY_NAME}}` `{{MOD_NAME}}`

---

## 1. Local lab — email (Structure API pilot)

Subject: Synthetic-demo invite: structured labs + FHIR from {{LAB_NAME}} reports

Hi {{CONTACT_NAME}},

I'm {{SENDER_NAME}} ({{SENDER_ROLE}}) from MediClarity. We convert lab PDFs/photos into structured rows (test, value, unit, printed range, flag) with per-value provenance, plus FHIR Observations via a simple API (`POST /api/v1/structure`).

Would {{LAB_NAME}} be open to a 20-minute call on a synthetic demo report (no patient data)? I'd show photo/OCR provenance, corrections, and the API curl, including where our measured accuracy is weak.

If useful, I can share written data-handling terms before any live pilot. Reply to {{REPLY_EMAIL}} or {{SENDER_PHONE}}.

Thanks,
{{SENDER_NAME}}

_For information only positioning: we do not interpret disease risk; labs/clinicians remain the source of record. Opt-out: reply "no thanks" and we won't follow up._

## 2. Diagnostic chain — email (pilot scoping)

Subject: Question on structuring {{CITY}} reports — synthetic pilot?

Hello {{CONTACT_NAME}} team,

{{SENDER_NAME}} here (MediClarity). Our Lab API turns a public document URL into structured labs + FHIR + summary (10 req/min), with lab branding on share pages.

Open to a synthetic-data scoping call for {{LAB_NAME}}? Happy to walk through measured evals first — including photo-type recall limits — before discussing any integration. No real reports needed at this stage.

Best,
{{SENDER_NAME}} · {{REPLY_EMAIL}}

## 3. Clinic — email (doctor packet)

Subject: Doctor packet for repeat-lab patients — 15-min synthetic walkthrough?

Hi {{CONTACT_NAME}},

I'm {{SENDER_NAME}} from MediClarity. Patients with repeat labs get trends (by test/unit/report date) and a one-click doctor packet PDF (abnormal labs, summary, visit questions) they can bring to appointments.

Would a short synthetic walkthrough be useful for {{CITY}} follow-up workflows? We do not diagnose or triage — the packet organises the patient's own printed results for your consultation.

Warmly,
{{SENDER_NAME}} · {{REPLY_EMAIL}} · {{SENDER_PHONE}}

## 4. Chronic-care community — post/email (admin consent first)

Hi {{MOD_NAME}} / {{COMMUNITY_NAME}} team — I'm {{SENDER_NAME}}, founder of MediClarity (health-information software, not a diagnostic tool). With your permission, I'd like to offer a free synthetic-demo session on comparing repeat reports: printed ranges, provenance labels, trends, and preparing questions for your clinician.

No medical advice, no patient data collection in the session, and no promotion beyond this introduction. Operator details available on request. Is this welcome here, or is there a better format/channel?

Thank you,
{{SENDER_NAME}}

## 5. LinkedIn — connection note

Hi {{CONTACT_NAME}}, I build MediClarity in {{CITY}} (lab PDFs/photos → structured, provenance-linked rows + FHIR API). Our public accuracy page publishes measured hits and misses. Open to connecting? Happy to share a synthetic demo. — {{SENDER_NAME}}

## 6. LinkedIn —follow-up (only after a reply)

Thanks for replying, {{CONTACT_NAME}}. Shortest useful next step: a 20-min synthetic walkthrough (photo → structured rows → trends/packet, or the Lab API curl for {{LAB_NAME}}). I can send dates here or at {{REPLY_EMAIL}}. No patient documents needed.

## 7. WhatsApp — lab/clinic intro (only to opted-in business contacts)

Namaste {{CONTACT_NAME}}, {{SENDER_NAME}} (MediClarity) here. We structure lab reports (printed ranges + provenance) and offer a Lab API with FHIR export. For information only, not medical advice. Can I send a 2-min synthetic demo link? Reply STOP to opt out.

## 8. WhatsApp — community (only with admin approval + opt-in)

Hello {{COMMUNITY_NAME}} members — with admin permission, founder {{SENDER_NAME}} from MediClarity will share a short synthetic demo on comparing repeat lab reports (trends + doctor packet). Information only, not medical advice. Reply STOP to opt out of follow-ups.

---

## Send checklist (human)

- [ ] Recipient is a real, permissioned contact (no purchased lists, no scraped numbers).
- [ ] Variables replaced; pilot offer is true this week; synthetic-only demo attached/linked.
- [ ] No disease claims, testimonials, user/revenue figures, or certifications included.
- [ ] Opt-out honoured; no follow-up without a reply.
- [ ] Log outcome honestly ([TBD by founder] tracking in the investor-update cadence) — never backfill invented replies.
