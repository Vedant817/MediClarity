# F01 subject inventory & isolation contract

Stage 4 groundwork (reliability plan §7, ADR-0037). Today every record is
keyed by the uploading account (`userId`). The subject contract adds the
_person the record is about_ (a `Profile`) without rewriting history:
`profileId = null/absent` means the account holder's own ("self") profile —
where every legacy record lands. Resolution is server-side and
deny-by-default (`src/lib/subject.ts`, behind the default-off
`FEATURE_FAMILY_VAULT`): with the flag off, behaviour is byte-for-byte the
legacy identity; with it on, a requested profile must belong to the caller
or the request fails with one opaque 404. Grants for other actors do not
exist yet, so **only the owner can ever resolve a non-self subject** until
grant authority evidence lands (see the permission matrix below).

Billing/identity data is **account-wide by design** and never subject-split:
medical access never follows from billing or organization membership alone
(N6, ADR-0037). Any resolver joining across subjects (packet, compare,
trends series, chat evidence, export, search, timeline, tasks, reminders,
voice) must reject mixed-scope joins when F01 wiring reaches it.

## Collection inventory

Classification: **Subject** = medical record about a person (future
`profileId`); **Account** = account holder's billing/identity (never split);
**System** = infrastructure rows (operator scope only). "Wiring" =
F01 state: `pilot` (subject-resolved today), `pending` (legacy `userId`
assumed self until wired), `n/a` (account/system by design).

| Collection               | Class            | Current owner key         | F01 target                                                                                        | Key resolvers / jobs / storage                                      | Migration                                               | Wiring  |
| ------------------------ | ---------------- | ------------------------- | ------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- | ------------------------------------------------------- | ------- |
| `reports`                | Subject          | userId                    | + profileId (null=self)                                                                           | ingest, detail, list, packet, retention purge, storage delete       | self-default                                            | pilot   |
| `labresults`             | Subject          | userId                    | + profileId denormalized at ingest                                                                | labs list/trends, corrections, search, packet, glossary personal    | self-default                                            | pilot   |
| `labcorrections`         | Subject          | userId                    | via lab/report subject                                                                            | correction endpoints, labs detail counts                            | self-default via lab                                    | pending |
| `educationcards`         | Subject          | userId                    | via report subject                                                                                | learn page, lab detail                                              | self-default via report                                 | pending |
| `medications`            | Subject          | userId                    | + profileId (manual entries default self)                                                         | confirm flow, interactions, chat counts, F03 packet meds, F10 tasks | manual/no-report rows quarantine-review                 | pilot   |
| `appointments`           | Subject          | patientId (=userId today) | profile subject replaces patientId alias                                                          | scheduler, timeline, visit drafts, reminders                        | self-default                                            | pilot   |
| `visitpreparations`      | Subject          | userId                    | + profileId; reportIds must share subject                                                         | packet-data (scoped), during-visit view                             | self-default; mixed selections excluded at packet build | pilot   |
| `healthtasks`            | Subject          | userId                    | derived per subject from source facts                                                             | F10 derivation/reconcile (scoped)                                   | re-derive per subject                                   | pilot   |
| `trendannotations`       | Subject          | userId + seriesKey        | needs profileId in the key: series alone collides across subjects                                 | trends annotations CRUD                                             | quarantine: ambiguous by series                         | pending |
| `conversations`          | Subject          | userId                    | + profileId per thread                                                                            | chat, AI evidence, voice turns                                      | quarantine: thread subject unrecorded                   | pilot   |
| `voiceconversationseeds` | Subject          | userId                    | + profileId                                                                                       | voice session restore (AI04 recheck)                                | quarantine with conversations                           | pilot   |
| `retestreminders`        | Subject          | userId                    | + profileId; sweep anchors per subject                                                            | retest sweep job (subject anchors), F10 no-anchor tasks             | self-default                                            | pilot   |
| `consentrecords`         | Account          | userId                    | account consents stay account-wide; AI-processing consent judged per subject later                | AI consent checks                                                   | none                                                    | n/a     |
| `userpreferences`        | Account          | userId                    | account-wide (pinned series keys become per-subject later)                                        | settings, retention sweep                                           | none (pins quarantine later)                            | n/a     |
| `feedbackreports`        | Subject-adjacent | userId (+reportId?)       | via referenced report subject                                                                     | feedback admin views                                                | self-default via report                                 | pending |
| `vaultshares`            | Subject access   | ownerId                   | subject + grant semantics (S02 policies)                                                          | public share read, owner share centre                               | self-default                                            | pending |
| `subjectgrants`          | Subject access   | subjectOwnerUserId        | expiring revocable read grants with authority evidence (F01)                                      | subject resolution, accessible-subjects list                        | n/a (created post-F01)                                  | pilot   |
| `subjectinvitations`     | Subject access   | subjectOwnerUserId        | single-use expiring hashed-token invites via local delivery sink (F01)                            | invitation create/accept/revoke; acceptance mints a SubjectGrant    | n/a (created post-F01)                                  | pilot   |
| `medicaldocuments`       | Subject          | userId                    | + profileId; document-only storage path, never lab extraction (F08)                               | documents api, prescription review -> pending meds                  | self-default (write-resolved at upload)                 | pilot   |
| `emergencycards`         | Subject          | userId                    | + profileId; owner-confirmed contract only, no rendering until clinical/privacy review (ADR-0051) | emergency-card api                                                  | self-default (write-resolved)                           | pilot   |
| `auditlogs`              | Account          | scope=userId              | + subject dimension later; erasure scope stays account                                            | activity view (D03), chain/audit exports                            | none required                                           | n/a     |
| `deletionreceipts`       | Account          | userId                    | account closure receipt (all subjects)                                                            | account deletion                                                    | none                                                    | n/a     |
| `operationreceipts`      | System           | userId                    | account ledger; subject in payload where relevant                                                 | B04 idempotency, reminder dispatch                                  | none                                                    | n/a     |
| `subscriptions`          | Account          | userId                    | never subject-split                                                                               | billing, entitlements                                               | none                                                    | n/a     |
| `invoices`               | Account          | userId                    | never subject-split                                                                               | billing portal                                                      | none                                                    | n/a     |
| `billingprofiles`        | Account          | userId                    | never subject-split                                                                               | GST/invoice identity                                                | none                                                    | n/a     |
| `creditledgers`          | Account          | userId                    | never subject-split                                                                               | credits                                                             | none                                                    | n/a     |
| `reportquotas`           | Account          | userId                    | quota stays account-wide                                                                          | ingest quota                                                        | none                                                    | n/a     |
| `apikeys`                | Account          | userId                    | developer keys are account-level; API subject rules separate                                      | Lab API                                                             | none                                                    | n/a     |
| `apiratebuckets`         | Account          | apiKeyId                  | follows api keys                                                                                  | rate limiting                                                       | none                                                    | n/a     |
| `aiusagecounters`        | Account          | userId                    | never subject-split                                                                               | AI budget                                                           | none                                                    | n/a     |
| `llmusagerecords`        | Account          | userId                    | never subject-split                                                                               | cost ledger                                                         | none                                                    | n/a     |
| `keyrings`               | System           | (tenant keys)             | envelope DEKs per tenant/subject later (HA-012)                                                   | encryption layer                                                    | none                                                    | n/a     |
| `organizations`          | Account          | ownerUserId               | personal org hosts profiles (ADR-0037)                                                            | subject ensure                                                      | backfilled by ensure                                    | pilot   |
| `memberships`            | Account          | (orgId,userId)            | owner membership at ensure; grants later                                                          | authz context                                                       | backfilled by ensure                                    | pilot   |
| `profiles`               | Account          | ownerUserId               | the subject registry itself                                                                       | subject resolution                                                  | self created at ensure                                  | pilot   |
| `providers`              | System           | practitioner directory    | Unbounded retention (DATA_INVENTORY)                                                              | appointments                                                        | none                                                    | n/a     |
| `labbrands`              | Account          | userId                    | clinic brand is account-level                                                                     | Lab API branding                                                    | none                                                    | n/a     |
| `apijobs`                | System           | userId on jobs            | job payloads must carry resolved subject, never client-supplied                                   | async jobs (B01 remainder)                                          | none                                                    | n/a     |
| `processedwebhookevents` | System           | provider-scoped           | none                                                                                              | webhooks                                                            | none                                                    | n/a     |
| `uploadchunks`           | System           | userId                    | binds subject at session start when wired                                                         | chunked ingest                                                      | TTL reaped                                              | pending |
| `uploadsessions`         | System           | userId                    | + profileId captured at session init (ingest reads it)                                            | chunked ingest resume                                               | TTL reaped                                              | pending |
| `chatturnclaims`         | System           | userId                    | follows conversation subject                                                                      | chat idempotency                                                    | none                                                    | pending |
| `voiceusages`            | Account          | userId                    | never subject-split (usage metering)                                                              | voice metering                                                      | none                                                    | n/a     |

Storage objects are keyed per report (`storageId` on the report), so file
access inherits the report's subject once resolvers check it; no storage
path change is needed. Jobs that fan out per account — retention purge,
retest sweep, account deletion — remain account-level orchestrations but
must apply subject predicates per row when their collections are wired
(account deletion correctly wipes every subject under the account).

## Permission matrix (minimum, plan §7)

| Actor                    | Allowed when granted                        | Must remain denied                                        | Current state                                                                                                                                     |
| ------------------------ | ------------------------------------------- | --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| Profile owner            | Own records, permissions, privacy actions   | Another adult's records without a grant                   | **Implemented** for self (legacy identity + pilot profiles)                                                                                       |
| Adult caregiver (read)   | View selected profile + permitted sections  | Editing, resharing, export, voice, deletion               | **Implemented (labs pilot)**: expiring revocable read grants with authority evidence; grantee writes/delegation resolve to the same opaque denial |
| Authorized manager       | Explicit granted actions in scope           | Delegation, transfer, erasure, out-of-scope access        | **Not implemented — deny-by-default**                                                                                                             |
| Guardian                 | Reviewed valid authority + approved actions | Expired/disputed/unverified authority                     | Profile fields exist (`isMinor`, `parentalConsentConfirmedAt`, `authorityConfirmedAt`); enforcement **not implemented**                           |
| Clinician (time-limited) | Selected read-only packet + sources         | Switcher, unrelated records, editing, access after expiry | **Implemented via share links** (S02 selected labs, pinned/live policy, expiry) — distinct from household access                                  |
| Billing/support operator | Billing metadata / approved ops controls    | Medical content, impersonation, generic admin             | **Implemented by absence**: no admin role reaches medical resolvers; billing collections are account-scoped                                       |

Executable baseline: `tests/integration/subject-isolation.test.mjs` seeds
two accounts and asserts the pilot contract (flag-off legacy, self-profile
ensuring, child-profile scoping, foreign/malformed profile opaque 404s)
plus cross-account denial on labs list, search, report detail and visit
packet-data. The full exit test (two orgs, similar names, overlapping
dates, minor fixture, expired grant, concurrent devices, switch
mid-upload/edit/search/chat/PDF/voice, revoke mid-session) is recorded
here as **pending** — it needs the grant model and profile UIs that this
groundwork deliberately does not fake.

## Rollout order (remaining F01)

1. Native grant model with authority evidence (caregiver/manager/guardian/
   clinician), expiry and revocation; invitations via local sink only.
2. Wire subject resolution per collection in the table order above,
   starting with resolvers that join (packet, compare, chat evidence,
   export, search, timeline, tasks, reminders, voice), rejecting
   mixed-scope joins.
3. Migration: reversible self-profile assignment (null → self id) per
   collection; quarantine queues for trend annotations, manual
   medications and conversations; partial-migration and removal tests.
4. Profile switcher UI with per-screen active-person indicator and cache
   clearing on switch; mobile parity (AND register).
5. Exit test above; rollback = disable invitations/new family actions
   while retaining isolated access and revocation.
