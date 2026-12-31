# MongoDB data inventory

This T2.1 snapshot covers [model declarations](../../src/models/) and application writes. Run `node --test tests/data-inventory.test.mjs` to compare the table with compiled Mongoose paths, including generated fields, array containers and embedded paths. Dotted names apply to every array element. A Mixed field covers its entire payload, including future keys. The check uses no database or patient records. It checks coverage, leaving classification and behavior for review when writers change.

## How to read the table

- **PHI** covers clinical material, free text that could contain it, and links to patient records. **PII** includes account, practitioner, billing and pseudonymous identifiers. Treat joined records at the highest applicable sensitivity. **Operational** marks version counters only.
- **Plain** means no application field encryption identified, including binary chunks. **Digest** means a hash or HMAC stored directly. These values can still link records. **Mixed** for audit scope means plain user IDs or a prefixed HMAC on erasure. None of these provides field encryption. Infrastructure, backups, legacy records and external processor deletion are unverified.
- **Account** means no fixed schema expiry. The erasure column names the selector used by [deleteUserAccount](../../src/lib/account-deletion.ts) after identity deletion. API rate buckets use the account's key IDs captured before key deletion. An individual action such as revocation, cancellation or consent withdrawal need not delete a row.
- **Report** adds [purgeExpiredReports](../../src/lib/retention.ts) when the sweep runs and the owner configured reportRetentionMonths (default null). Age uses reportDate, falling back to createdAt. The sweep attempts object destruction, cascades by reportId and removes the report last. Failed destruction or cascade can retain the report for retry. Account deletion also keeps reports with failed storage destruction. Unparseable legacy references can leave objects behind. The sweep does not clean copied OCR in chat, feedback or API jobs. Usage rows with neither matching userId nor reportId have no such purge.
- **Upload** uses a [24-hour session](../../src/lib/upload-session.ts) and chunk expiry via expiresAt, with earlier cleanup on successful ingest. **Share** uses [1–30 days, default 7](../../src/app/api/share/route.ts) via expiresAt plus report purge. Owner deletion covers the recipient address. Recipient account deletion alone does not select sharedWithEmail. TTL deletion depends on deployed indexes and can lag expiry.
- **Audit** removes the user scope and matching actor rows except the erasure scope. The separate erasure chain has no TTL. Its metadata can retain provider subscription IDs, failed report references and the previous chain head. Treat this as linkable even after deletion. **Unbounded** marks no schema expiry or account handler for the practitioner directory and webhook deduplication store. Provider event IDs and error strings can remain linkable.

## Field register

Each comma-separated path inherits the row's controls.

<!-- prettier-ignore -->
| Collection | Fields | Class | Encryption | Retention | Erasure path |
| --- | --- | --- | --- | --- | --- |
| aiusagecounters | userId, month, calls, _id, createdAt, updatedAt | PII | Plain | TTL updatedAt + 90 days | userId |
| aiusagecounters | __v | Operational | Plain | TTL updatedAt + 90 days | userId |
| apijobs | apiKeyId, userId, sandbox, status, callbackUrl, idempotencyKey, errorCode, callbackAttempts | PII | Plain | Account | userId |
| apijobs | completedAt, _id, createdAt, updatedAt | PII | Plain | Account | userId |
| apijobs | documentUrl, sourceLab, sourceCountry, reportDate, result, errorMessage | PHI | Plain | Account | userId |
| apijobs | callbackSecretHash | PII | Digest | Account | userId |
| apijobs | __v | Operational | Plain | Account | userId |
| apikeys | userId, name, prefix, quota, monthlyUsage, usageMonth, sandbox, lastUsedAt | PII | Plain | Account | userId |
| apikeys | revokedAt, _id, createdAt, updatedAt | PII | Plain | Account | userId |
| apikeys | keyHash | PII | Digest | Account | userId |
| apikeys | __v | Operational | Plain | Account | userId |
| apiratebuckets | apiKeyId, endpoint, tokens, updatedAt, _id | PII | Plain | Account | apiKeyId via keys |
| apiratebuckets | __v | Operational | Plain | Account | apiKeyId via keys |
| appointments | patientId, profileId, providerId | PII | Plain | Account | patientId |
| appointments | appointmentType, date, time, reason, preVisitRequirements, status, reminderSent, reminderSentAt | PHI | Plain | Account | patientId |
| appointments | followUpSent, followUpSentAt, createdAt, updatedAt, _id | PHI | Plain | Account | patientId |
| appointments | __v | Operational | Plain | Account | patientId |
| auditlogs | actorId, action, resourceType, userAgent, seq, _id, createdAt | PII | Plain | Audit | scope or actorId |
| auditlogs | resourceId, metadata | PHI | Plain | Audit | scope or actorId |
| auditlogs | ipHash, prevHash, hash | PII | Digest | Audit | scope or actorId |
| auditlogs | scope | PII | Mixed | Audit | scope or actorId |
| auditlogs | __v | Operational | Plain | Audit | scope or actorId |
| billingprofiles | userId, legalName, gstin, address.line1, address.line2, address.city, address.state, address.postalCode | PII | Plain | Account | userId |
| billingprofiles | address.country, _id, createdAt, updatedAt | PII | Plain | Account | userId |
| billingprofiles | __v | Operational | Plain | Account | userId |
| chatturnclaims | userId | PII | Plain | Account | userId |
| chatturnclaims | reply | PHI | Plain | Account | userId |
| chatturnclaims | clientId, sessionId, state, expiresAt, createdAt, updatedAt, _id | Operational | Plain | Account | userId |
| chatturnclaims | __v | Operational | Plain | Account | userId |
| consentrecords | userId, kind, version, granted, source, userAgent, capturedAt, _id | PII | Plain | Account | userId |
| consentrecords | ipHash | PII | Digest | Account | userId |
| consentrecords | __v | Operational | Plain | Account | userId |
| conversations | userId, profileId | PII | Plain | Account | userId |
| conversations | kind, sessionId, context.summary, context.ocr, messages, messages.role, messages.content, messages.timestamp, messages.sources, messages.evidence, messages.coverage, subjectQuarantined | PHI | Plain | Account | userId |
| conversations | messages._id, consumedProposal, createdAt, updatedAt, _id | PHI | Plain | Account | userId |
| conversations | __v, messages.clientId | Operational | Plain | Account | userId |
| creditledgers | userId, balance, entries, entries.amount, entries.kind, entries.reason, entries.idempotencyKey, entries.at | PII | Plain | Account | userId |
| creditledgers | entries._id, _id, createdAt, updatedAt | PII | Plain | Account | userId |
| creditledgers | __v | Operational | Plain | Account | userId |
| educationcards | userId | PII | Plain | Report | userId |
| educationcards | reportId, title, summary, locale, _id, createdAt | PHI | Plain | Report | userId |
| educationcards | __v | Operational | Plain | Report | userId |
| feedbackreports | userId, category, _id, createdAt, updatedAt | PII | Plain | Account | userId |
| feedbackreports | message, page | PHI | Plain | Account | userId |
| feedbackreports | __v | Operational | Plain | Account | userId |
| invoices | userId, provider, providerInvoiceId, number, status, amountMinor, currency, hostedUrl | PII | Plain | Account | userId |
| invoices | subscriptionId, issuedAt, _id, createdAt, updatedAt | PII | Plain | Account | userId |
| invoices | __v | Operational | Plain | Account | userId |
| keyrings | tenantId, dekVersion, kekId, algorithm, status, rotatedAt, _id, createdAt, updatedAt | PII | Plain | Account (until crypto-shred) | tenantId |
| keyrings | wrappedDek | PII | Digest | Account (until crypto-shred) | tenantId |
| keyrings | __v | Operational | Plain | Account (until crypto-shred) | tenantId |
| labbrands | userId, organizationName, logoUrl, accentColor, _id, createdAt, updatedAt | PII | Plain | Account | userId |
| labbrands | __v | Operational | Plain | Account | userId |
| labcorrections | labResultId, reportId, before.value, before.unit, before.test, after.value, after.unit, after.test, operationKey, fingerprint, _id, createdAt | PHI | Plain | Report | userId |
| labcorrections | updatedAt, state | PHI | Plain | Report | userId |
| labcorrections | userId | PII | Plain | Report | userId |
| labcorrections | __v | Operational | Plain | Report | userId |
| trendannotations | userId, profileId, seriesKey, day, text, subjectQuarantined, _id, createdAt, updatedAt | PHI | Plain | Report | userId |
| medicaldocuments | userId, profileId | PII | Plain | Account | userId |
| medicaldocuments | documentType, status, sourceKind, suggestedType, classificationConfirmed, consentConfirmedAt, prescription, prescription.version, prescription.captureState, prescription.items, prescription.items.printedText, prescription.items.name, prescription.items.strength, prescription.items.frequency, prescription.items.instructions, prescription.items.certainty, prescription.items.page, discharge, discharge.version, discharge.captureState, discharge.admissionDate, discharge.dischargeDate, discharge.instructions, discharge.instructions.printedText, discharge.instructions.certainty, discharge.instructions.page, discharge.followUps, discharge.followUps.printedText, discharge.followUps.proposedDay, discharge.followUps.approved, consultation, consultation.version, consultation.captureState, consultation.clinicianText, consultation.visitDate, consultation.followUps, consultation.followUps.printedText, consultation.followUps.proposedDay, consultation.followUps.approved, vaccination, vaccination.version, vaccination.captureState, vaccination.doses, vaccination.doses.vaccinePrintedText, vaccination.doses.administeredDay, vaccination.doses.doseLabel, vaccination.doses.organization, vaccination.doses.identifier, radiology, radiology.version, radiology.captureState, radiology.studyDate, radiology.sections, radiology.sections.heading, radiology.sections.verbatimText, radiology.sections.page, pathology, pathology.version, pathology.captureState, pathology.specimenPrintedText, pathology.reportState, pathology.addendumOfId, pathology.sections, pathology.sections.heading, pathology.sections.verbatimText, pathology.sections.page, billing, billing.version, billing.captureState, billing.documentDate, billing.receiptRefPrintedText, billing.paymentNotePrintedText, billing.entries, billing.entries.printedText, billing.entries.amountPrintedText, billing.entries.currencyPrintedText, billing.entries.certainty, billing.entries.page, dentalEye, dentalEye.version, dentalEye.captureState, dentalEye.specialty, dentalEye.recordDate, dentalEye.entries, dentalEye.entries.printedText, dentalEye.entries.sidePrintedText, dentalEye.entries.toothNotationPrintedText, dentalEye.entries.certainty, dentalEye.entries.page, reviewedAt | PHI | Plain | Account | userId |
| medicaldocuments | fileUrl, storageId, storageResourceType, originalFilename, mimeType, sourceDocumentId, pageRange, pageRange.fromPage, pageRange.toPage, _id, createdAt, updatedAt | PHI | Plain | Account | userId |
| medicaldocuments | __v | Operational | Plain | Account | userId |
| healthtasks | userId, profileId, dedupeKey, kind, status, safetyCritical, title, reason, sourceType, sourceId, reportId, labId, dueDay, snoozedUntilDay, resolution, completedAt, _id, createdAt, updatedAt | PHI | Plain | Account | userId |
| subjectgrants | orgId, subjectProfileId, subjectOwnerUserId, granteeUserId, grantedBy, access, status, authorityEvidence, authorityEvidence.kind, authorityEvidence.reference, expiresAt, revokedAt, _id, createdAt, updatedAt | PHI | Plain | Account | subjectOwnerUserId |
| subjectgrants | __v | Operational | Plain | Account | subjectOwnerUserId |
| subjectinvitations | orgId, subjectProfileId, subjectOwnerUserId, invitedBy, invitedEmail, access, status, authorityEvidence, authorityEvidence.kind, authorityEvidence.reference, expiresAt, acceptedByUserId, acceptedAt, revokedAt, _id, createdAt, updatedAt | PHI | Plain | Account | subjectOwnerUserId |
| subjectinvitations | tokenHash | PHI | Digest | Account | subjectOwnerUserId |
| subjectinvitations | __v | Operational | Plain | Account | subjectOwnerUserId |
| healthtasks | __v | Operational | Plain | Account | userId |
| visitpreparations | userId, profileId, appointmentId, title, visitDate, reportIds, concerns, notes, consultationNotes, questions, questions.id, questions.text, questions.discussed, questions.sourceEvidence, followUp, followUp.text, followUp.day, followUp.approved, packetVersions, status, _id, createdAt, updatedAt | PHI | Plain | Account | userId |
| visitpreparations | __v | Operational | Plain | Account | userId |
| trendannotations | __v | Operational | Plain | Report | userId |
| emergencycards | userId, profileId | PII | Plain | Account | userId |
| emergencycards | allergies, allergies.printedText, allergies.confirmedAt, emergencyContact, emergencyContact.name, emergencyContact.relationship, emergencyContact.phonePrintedText, clinicianContact, clinicianContact.name, clinicianContact.relationship, clinicianContact.phonePrintedText, notesPrintedText, confirmedAt, _id, createdAt, updatedAt | PHI | Plain | Account | userId |
| emergencycards | __v | Operational | Plain | Account | userId |
| deletionreceipts | userId, status, failures, storageFailures, clerkDeleted, deletedCounts, expiresAt, _id, createdAt, updatedAt | PHI | Plain | Account | userId |
| deletionreceipts | __v | Operational | Plain | Account | userId |
| operationreceipts | userId, scope, operationKey, fingerprint, state, leaseExpiresAt, resultRef, _id, createdAt, updatedAt | PHI | Plain | Report | userId |
| operationreceipts | __v | Operational | Plain | Report | userId |
| labresults | userId, profileId | PII | Plain | Report | userId |
| labresults | lastCorrectionId, pipeline, pipeline.ocrProvider, pipeline.ocrModel, pipeline.llmProvider, pipeline.llmModel, pipeline.promptVersion, pipeline.normVersion, pipeline.temperature, pipeline.seed | PHI | Plain | Report | userId |
| labresults | reportId, test, canonicalName, value, unit, ucumUnit, canonicalValue, refMin, fhirSourceIdentity, fhirSourceRevision | PHI | Plain | Report | userId |
| labresults | refMax, refText, refBands, refBands.label, refBands.text, refBands.min, refBands.max, refBands._id | PHI | Plain | Report | userId |
| labresults | bandLabel, flagAsPrinted, flagDiscrepancy, flag, valueGrounded, confidence, unitConflict, sourceSpan.page, sourceSpan.x | PHI | Plain | Report | userId |
| labresults | sourceSpan.y, sourceSpan.w, sourceSpan.h, sourceSpan.quote, date, source, sourceLab, sourceCountry | PHI | Plain | Report | userId |
| labresults | loinc, loincReview, localCode, codingProvenance, labMarkedCritical, original.test, original.value, original.unit | PHI | Plain | Report | userId |
| labresults | original.refMin, original.refMax, referenceRangeSource, normalization.version, normalization.aliasMatched, normalization.unitConverted, normalization.conversion, normalization.conversionFactor | PHI | Plain | Report | userId |
| labresults | normalization.loincMapping, normalization.mappingMethod, _id, createdAt, updatedAt | PHI | Plain | Report | userId |
| labresults | __v | Operational | Plain | Report | userId |
| llmusagerecords | task, model, promptVersion, inputTokens, outputTokens, costUsdMicro, userId, _id | PII | Plain | Report | userId |
| llmusagerecords | createdAt, updatedAt | PII | Plain | Report | userId |
| llmusagerecords | reportId, jobId | PHI | Plain | Report | userId |
| llmusagerecords | __v | Operational | Plain | Report | userId |
| medications | userId, profileId | PII | Plain | Report | userId |
| medications | reportId, name, dose, frequency, startDate, endDate, status, source, printedText, confirmedAt, subjectQuarantined | PHI | Plain | Report | userId |
| medications | _id, createdAt, updatedAt | PHI | Plain | Report | userId |
| medications | __v | Operational | Plain | Report | userId |
| memberships | orgId, userId, role, status, invitedEmail, inviteExpiresAt, _id, createdAt, updatedAt | PII | Plain | Account | userId |
| memberships | inviteTokenHash | PII | Digest | Account | userId |
| memberships | __v | Operational | Plain | Account | userId |
| organizations | kind, name, region, ownerUserId, plan, personalForUserId, settings.selfHostedOnly, _id | PII | Plain | Account | ownerUserId |
| organizations | createdAt, updatedAt | PII | Plain | Account | ownerUserId |
| organizations | __v | Operational | Plain | Account | ownerUserId |
| processedwebhookevents | provider, eventId, type, created, status, receivedAt, processedAt, error | PII | Plain | Unbounded | None |
| processedwebhookevents | _id, createdAt, updatedAt | PII | Plain | Unbounded | None |
| processedwebhookevents | __v | Operational | Plain | Unbounded | None |
| profiles | orgId, ownerUserId, relation, isMinor, parentalConsentConfirmedAt, authorityConfirmedAt, _id, createdAt | PII | Plain | Account | ownerUserId |
| profiles | updatedAt | PII | Plain | Account | ownerUserId |
| profiles | displayName, dob, sex | PHI | Plain | Account | ownerUserId |
| profiles | __v | Operational | Plain | Account | ownerUserId |
| providers | id, name, specialty, subspecialties, languages, gender, experience, rating | PII | Plain | Unbounded | None |
| providers | acceptingNewPatients, insuranceAccepted, hospital, verifiedCredentials, communicationStyle, videoUrl, weeklyAvailability, weeklyAvailability.weekday | PII | Plain | Unbounded | None |
| providers | weeklyAvailability.slots, weeklyAvailability._id, _id | PII | Plain | Unbounded | None |
| providers | __v | Operational | Plain | Unbounded | None |
| reports | userId, profileId | PII | Plain | Report | userId and object |
| reports | pipeline, pipeline.ocrProvider, pipeline.ocrModel, pipeline.llmProvider, pipeline.llmModel, pipeline.promptVersion, pipeline.normVersion, pipeline.temperature, pipeline.seed | PHI | Plain | Report | userId and object |
| reports | fileUrl, storageId, storageResourceType, summary, summaryExcerpt, summaryDegraded, summaryDegradationReason, labsVersion, summaryLabsVersion, possibleDuplicateOf, ingestStages, ingestStages.receivedAt, ingestStages.textReadyAt, ingestStages.extractedAt, ingestStages.summarizedAt, ingestStages.persistedAt, ingestStages.extractionOutcome, ocr, labResults, deletedAt | PHI | Plain | Report | userId and object |
| reports | sourceLab, sourceCountry, reportDate, patientMismatch, sensitivityFlags, visualizations, visualizations.organId, visualizations.subRegion | PHI | Plain | Report | userId and object |
| reports | visualizations.relatedTo, visualizations.confidence, visualizations.evidence, visualizations.laterality, visualizations.computedAt, visualizations._id, createdAt, updatedAt | PHI | Plain | Report | userId and object |
| reports | _id | PHI | Plain | Report | userId and object |
| reports | fileHash | PHI | Digest | Report | userId and object |
| reports | __v | Operational | Plain | Report | userId and object |
| reportquotas | userId, month, used, _id, createdAt, updatedAt | PII | Plain | Account | userId |
| reportquotas | pending, pending.reportId, pending.expiresAt | PHI | Plain | Free slot finalization or lazy expiry reconciliation | userId |
| reportquotas | __v | Operational | Plain | Account | userId |
| retestreminders | userId, profileId | PII | Plain | Account | userId |
| retestreminders | bundleId, analytes, intervalMonths, enabled, lastSentFor, lastSentAt, pendingSend, pendingSend.dueDay, analyteState | PHI | Plain | Account | userId |
| retestreminders | pendingSend.claimedAt, pendingSend.claimId, pendingSend._id, _id, createdAt, updatedAt | PHI | Plain | Account | userId |
| retestreminders | __v | Operational | Plain | Account | userId |
| subscriptions | userId, provider, stripeCustomerId, stripeSubscriptionId, razorpayCustomerId, razorpaySubscriptionId, stripePriceId, plan | PII | Plain | Account | userId |
| subscriptions | status, currentPeriodEnd, cancelAtPeriodEnd, lastEventCreated, _id, createdAt, updatedAt | PII | Plain | Account | userId |
| subscriptions | __v | Operational | Plain | Account | userId |
| uploadsessions | userId | PII | Plain | Upload | userId |
| uploadsessions | filename, mimeType, totalSize, chunkSize, chunkCount, received, storageBackend, expiresAt, _id | PHI | Plain | Upload | userId |
| uploadsessions | createdAt, updatedAt | PHI | Plain | Upload | userId |
| uploadsessions | completedHash | PHI | Digest | Upload | userId |
| uploadsessions | __v | Operational | Plain | Upload | userId |
| uploadchunks | sessionId, index, data, expiresAt, _id, createdAt, updatedAt | PHI | Plain | Upload | userId |
| uploadchunks | userId | PII | Plain | Upload | userId |
| uploadchunks | __v | Operational | Plain | Upload | userId |
| userpreferences | userId, locale, regionProfile, dateFormat, labs, reportRetentionMonths, textSize, pinnedSeriesKeys, privacyMode, _id | PII | Plain | Account | userId |
| userpreferences | createdAt, updatedAt | PII | Plain | Account | userId |
| userpreferences | onboardingGoal | PHI | Plain | Account | userId |
| userpreferences | __v | Operational | Plain | Account | userId |
| vaultshares | reportId, role, expiresAt, revokedAt, _id, createdAt, updatedAt | PHI | Plain | Share | ownerId |
| vaultshares | ownerId, sharedWithEmail | PII | Plain | Share | ownerId |
| vaultshares | tokenHash, pinHash | PHI | Digest | Share | ownerId |
| vaultshares | pinKind, failedAttempts, lockedUntil, maxViews, viewCount | Operational | Plain | Share | ownerId |
| vaultshares | watermarkLabel, labIds, revisionPolicy, pinnedLabsVersion | PHI | Plain | Share | ownerId |
| vaultshares | __v | Operational | Plain | Share | ownerId |
| voiceconversationseeds | turns, turns.role, turns.content | PHI | Plain | Voice | userId |
| voiceconversationseeds | userId, profileId | PII | Plain | Voice | userId |
| voiceconversationseeds | expiresAt, createdAt, updatedAt, _id | Operational | Plain | Voice | userId |
| voiceconversationseeds | __v | Operational | Plain | Voice | userId |
| voiceusages | userId, month, usedSeconds, activeSessionId, activeLeaseExpiresAt, _id, createdAt, updatedAt | PII | Plain | Account | userId |
| voiceusages | __v | Operational | Plain | Account | userId |
