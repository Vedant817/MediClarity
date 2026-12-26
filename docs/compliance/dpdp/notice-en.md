# MediClarity — DPDP Act Itemized Notice (English)

> **DRAFT — requires legal review before publication.**
> This draft notice is prepared under Section 5 of the Digital Personal Data Protection Act, 2023 (DPDP Act). All statutory timelines, grievance contact details, and lawful-basis wording must be reviewed and approved by qualified Indian counsel prior to user-facing publication.

**Effective / Version Tag (Internal Code Reference):** `2026-12-13.v1` (`src/lib/consent.ts`)
**Data Fiduciary:** MediClarity (`[Legal Entity Name & Registered Address — TBD by founder — HA]`)

---

## 1. What Personal Data We Collect and Why (Itemized Notice)

MediClarity is **health-information software** that structures and explains laboratory documents. It is **not** a medical device, doctor, diagnostic service, or emergency service (`docs/clinical/CLINICAL_ACCEPTANCE.md`).

| Category of Personal Data                         | Specific Data Items                                                                                                                                                                                                                                                        | Purpose of Processing                                                                                                                                            | Consent / Control Setting                                                                                                                                                                                 |
| ------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Account & Identity Data**                       | Sign-in identifiers, name/email/phone (managed via Clerk), preferences (`locale`, `regionProfile`, `dateFormat`, `textSize`, retention setting), onboarding goal                                                                                                           | Creating and securing your account, authenticating requests, honoring your regional/display preferences                                                          | **Essential processing** (`essential_processing`) — required while your account exists                                                                                                                    |
| **Uploaded Health Documents & Extracted Records** | Uploaded lab report PDFs or images (EXIF/GPS metadata stripped from images on upload), extracted text, structured lab values, units, lab-printed reference ranges, flags, your manual corrections, medications, appointments, retest reminder schedules, and report shares | Storing your reports privately, parsing and normalizing lab values, displaying trends, generating printable doctor packets, and providing share links you create | **Essential processing** (`essential_processing`) for storage/account features; **AI explanation** (`ai_processing`) for automated extraction, summaries, report chat, visualizations, and voice sessions |
| **AI Explanation & Assistant Interactions**       | Report text/images sent to OCR/LLM models, chat messages, voice transcripts and session context snapshots                                                                                                                                                                  | Generating plain-language explanations, structured lab rows, and answers grounded in your uploaded reports                                                       | **AI explanation** (`ai_processing`) — optional; can be withdrawn anytime in Settings → Privacy & your data                                                                                               |
| **Billing & API Access Data**                     | Subscription plan, payment provider status/invoices (Stripe/Razorpay), optional GSTIN and billing address (`BillingProfile`), credit ledger, developer API keys (stored as hashes) and job records                                                                         | Processing paid subscriptions, credit purchases, GST invoicing, and metered Lab API access                                                                       | **Essential processing** (`essential_processing`) for paid/API features you choose to use                                                                                                                 |
| **Security & Audit Logs**                         | Pseudonymized IP digests (`HMAC-SHA256`), user-agent strings, action types (e.g., upload, view, share, export, consent change, deletion), timestamps                                                                                                                       | Detecting unauthorized access, maintaining a tamper-evident access trail, and recording proof of consent/erasure                                                 | **Essential processing** (`essential_processing`)                                                                                                                                                         |
| **Product Usage Analytics**                       | Allowlisted, non-health operational events (e.g., page/report processing counts, duration buckets, pseudonymized user ID) — **never analyte names, lab values, or report text**                                                                                            | Measuring product reliability and feature usage without inspecting health data                                                                                   | **Anonymous analytics** (`analytics`) — optional; can be withdrawn anytime in Settings → Privacy & your data                                                                                              |
| **Product Updates Email** _(Not Active Today)_    | Email address (only if enabled in future)                                                                                                                                                                                                                                  | Sending optional product announcements (never used for marketing today)                                                                                          | **Product email** (`marketing_email`) — optional; off/unused today                                                                                                                                        |

---

## 2. How You Can Exercise Your DPDP Rights

1. **Review or Withdraw Consent:**
   - Go to **Settings → Privacy & your data** (`src/app/(app)/dashboard/settings/page.tsx`) or use `POST /api/account/consent` to turn **AI explanation**, **Anonymous analytics**, or **Product email** off or on at any time.
   - Withdrawing **AI explanation** immediately stops new AI processing of your reports, chats, and voice sessions; your existing stored reports remain accessible.
   - Because **Essential processing** is necessary to operate your account, withdrawing it requires deleting your account.
2. **Access & Download Your Data (Portability):**
   - Click **Download my data (JSON)** in **Settings → Privacy & your data** (`GET /api/account/export`). You receive a machine-readable JSON export of your reports (up to 1,000 per export), lab results, corrections, conversations, medications, billing details, invoices, credits, settings, consents, and access-log entries.
   - _Note:_ Voice session context stored temporarily in Cloudflare Durable Objects is not currently included in the JSON export.
3. **Correct Your Data:**
   - You can edit extracted lab values/units in your report view (`PATCH /api/reports/[id]/labs/[labId]`; your edits are recorded alongside the immutable original lab print) and update your preferences in Settings.
4. **Configure Retention & Permanently Delete Your Account (Erasure):**
   - In **Settings**, you can set an automatic report deletion window (3, 6, 12, or 24 months, or keep until deleted).
   - In **Settings → Privacy & your data**, type `DELETE` to permanently erase your account (`DELETE /api/account`). This deletes your sign-in identity, cancels paid subscriptions, attempts deletion of stored report files, purges your database records, and replaces your access-log scope with a one-way pseudonymous erasure tombstone.
   - _Honest Limitation:_ Voice session data held in Cloudflare Durable Objects (`cloudflare/voice-agent/src/server.ts`) is not automatically purged by main-app account deletion today, and database backups expire according to infrastructure backup schedules.
5. **Nomination:**
   - Under Section 14 of the DPDP Act, you have the right to nominate another individual to exercise your rights in the event of death or incapacity. _(Implementation status: In-product nomination workflow is not yet built — tracked as a compliance gap; contact the Grievance Officer below once published.)_

---

## 3. Children's Data

MediClarity is not currently designed for independent use by minors under 18 without verifiable parental/guardian consent. Do not upload or manage a minor's health records unless an approved verifiable parental consent mechanism is active and you are reviewing decisions with a qualified clinician (`docs/clinical/CLINICAL_ACCEPTANCE.md`).

---

## 4. Grievance Redressal & Complaint to the Data Protection Board of India

If you have questions about this notice, wish to exercise a right not covered by self-service controls, or have a privacy grievance, contact our Grievance Officer:

- **Grievance Officer Name:** `[TBD by founder — HA]`
- **Email:** `[TBD by founder — HA]`
- **Postal Address:** `[TBD by founder — HA]`
- **Response Timeline:** `[Verify prescribed grievance redressal timeline against notified DPDP Rules text with counsel]`

**Right to Complain to the Data Protection Board of India (DPBI):**
If your grievance is not resolved to your satisfaction within the prescribed period, you have the right under the DPDP Act, 2023 to file a complaint with the **Data Protection Board of India** in the manner prescribed under the DPDP Rules _(verify exact DPBI portal/filing details with counsel upon commencement)_.

---

## 5. Information-Only Health Notice

For information only, not medical advice or diagnosis. Do not upload emergency information. If you have urgent symptoms or critical results, contact a qualified clinician or emergency services (**112 in India**).
