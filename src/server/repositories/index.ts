// T2.2: explicit tenant-scoped and audited system repositories.
// Every route in `src/app/**` and `src/actions/**` accesses MongoDB solely
// through these factories — never importing `@/models/*` directly.
import { Types } from "mongoose";
import type { EnvelopeCrypto } from "../crypto/index.ts";
import { createTenantContext, type TenantContext } from "./context.ts";
import {
  createCollectionFieldTransform,
  getEnvelopeCrypto,
  isFieldEncryptionEnabled,
} from "./encryption-hooks.ts";
import { createScopedCollection } from "./scoped.ts";
import {
  ApiJob,
  ApiKey,
  Appointment,
  AuditLog,
  BillingProfile,
  ConsentRecord,
  Conversation,
  DeletionReceipt,
  EducationCard,
  FeedbackReport,
  Invoice,
  LabBrand,
  LabCorrection,
  LabResult,
  OperationReceipt,
  LlmUsageRecord,
  Medication,
  ProcessedWebhookEvent,
  Provider,
  Report,
  RetestReminder,
  Subscription,
  TrendAnnotation,
  VisitPreparation,
  HealthTask,
  Profile,
  SubjectGrant,
  SubjectInvitation,
  MedicalDocument,
  EmergencyCard,
  UploadChunk,
  UploadSession,
  UserPreference,
  VaultShare,
} from "./models.ts";

export { CONSENT_KINDS } from "../../models/consentRecord.ts";
export { GSTIN_PATTERN } from "../../models/billingProfile.ts";
export { FEEDBACK_CATEGORIES } from "../../models/feedbackReport.ts";
export { REGION_PROFILES, SUPPORTED_LOCALES } from "../../models/userPreference.ts";
export type { IMessage } from "../../models/conversation.ts";
export {
  assertTenantContext,
  createTenantContext,
  TenantContextError,
  withTenantFilter,
  withTenantOwner,
  type TenantContext,
} from "./context.ts";
export { createScopedCollection, type ScopedCollection } from "./scoped.ts";
export {
  createCollectionFieldTransform,
  decryptPhiDocument,
  decryptPhiString,
  encryptPhiDocument,
  encryptPhiString,
  encryptPhiUpdate,
  ENCRYPTED_PHI_FIELDS,
  getEnvelopeCrypto,
  isCiphertext,
  isFieldEncryptionEnabled,
  phiAad,
  resetEnvelopeCryptoCache,
} from "./encryption-hooks.ts";

export interface TenantReposOptions {
  /** Override envelope crypto instance (used by tests or custom KMS wiring). */
  envelopeCrypto?: EnvelopeCrypto;
}

/**
 * Returns tenant-scoped collections bound to the server-derived `userId` (N6).
 * When `options.envelopeCrypto` is passed or `KMS_PROVIDER` is configured, PHI
 * fields listed in `ENCRYPTED_PHI_FIELDS` are transparently encrypted before
 * write and decrypted on read (T2.4).
 *
 * Owner field mappings match `docs/security/DATA_INVENTORY.md`:
 * - Appointment uses `patientId`
 * - VaultShare uses `ownerId`
 * - All other tenant collections use `userId`
 */
export function tenantRepos(ctxOrUserId: TenantContext | string, options?: TenantReposOptions) {
  const ctx = typeof ctxOrUserId === "string" ? createTenantContext(ctxOrUserId) : ctxOrUserId;
  const overrideCrypto = options?.envelopeCrypto;
  const encryptionActive = Boolean(overrideCrypto) || isFieldEncryptionEnabled();
  const cryptoProvider = overrideCrypto ? () => overrideCrypto : () => getEnvelopeCrypto();
  const txFor = (collection: string) =>
    encryptionActive
      ? createCollectionFieldTransform(collection, cryptoProvider, {
          generateId: () => new Types.ObjectId(),
        })
      : undefined;

  return {
    ctx,
    reports: createScopedCollection(Report, ctx, "userId", txFor("reports")),
    labs: createScopedCollection(LabResult, ctx, "userId", txFor("labresults")),
    labCorrections: createScopedCollection(LabCorrection, ctx, "userId"),
    operationReceipts: createScopedCollection(OperationReceipt, ctx, "userId"),
    educationCards: createScopedCollection(EducationCard, ctx, "userId"),
    appointments: createScopedCollection(Appointment, ctx, "patientId", txFor("appointments")),
    medications: createScopedCollection(Medication, ctx, "userId", txFor("medications")),
    conversations: createScopedCollection(Conversation, ctx, "userId", txFor("conversations")),
    reminders: createScopedCollection(RetestReminder, ctx, "userId"),
    shares: createScopedCollection(VaultShare, ctx, "ownerId"),
    labBrands: createScopedCollection(LabBrand, ctx, "userId"),
    subscriptions: createScopedCollection(Subscription, ctx, "userId"),
    billingProfiles: createScopedCollection(BillingProfile, ctx, "userId"),
    invoices: createScopedCollection(Invoice, ctx, "userId"),
    apiKeys: createScopedCollection(ApiKey, ctx, "userId"),
    apiJobs: createScopedCollection(ApiJob, ctx, "userId"),
    consents: createScopedCollection(ConsentRecord, ctx, "userId"),
    preferences: createScopedCollection(UserPreference, ctx, "userId"),
    trendAnnotations: createScopedCollection(TrendAnnotation, ctx, "userId"),
    visitPreparations: createScopedCollection(VisitPreparation, ctx, "userId"),
    healthTasks: createScopedCollection(HealthTask, ctx, "userId"),
    profiles: createScopedCollection(Profile, ctx, "ownerUserId"),
    // F01 grants: owner-scoped for grantor operations; the grantee-scoped
    // twin serves accessible-subject lookups. Both wrap the same model.
    subjectGrants: createScopedCollection(SubjectGrant, ctx, "subjectOwnerUserId"),
    subjectGrantsByGrantee: createScopedCollection(SubjectGrant, ctx, "granteeUserId"),
    subjectInvitations: createScopedCollection(SubjectInvitation, ctx, "subjectOwnerUserId"),
    medicalDocuments: createScopedCollection(MedicalDocument, ctx, "userId"),
    emergencyCards: createScopedCollection(EmergencyCard, ctx, "userId"),
    auditLogs: createScopedCollection(AuditLog, ctx, "scope"),
    deletionReceipts: createScopedCollection(DeletionReceipt, ctx, "userId"),
    feedback: createScopedCollection(FeedbackReport, ctx, "userId", txFor("feedbackreports")),
    uploadSessions: createScopedCollection(UploadSession, ctx, "userId"),
    uploadChunks: createScopedCollection(UploadChunk, ctx, "userId"),
  };
}

/**
 * Explicitly named non-tenant / system-level operations for:
 * - Public catalog data (`providers`)
 * - Verified API-key jobs (`apiJobsByKey`)
 * - Verified webhook lookups (`subscriptionByRazorpayId`)
 * - Admin overview aggregates (`admin`) — callers MUST enforce `requireAdmin()` first
 * - Reminder unsubscribe by signed token (`remindersById`)
 * - Share verification by tokenHash (`sharesByTokenHash`)
 */
export const systemRepos = {
  providers: {
    find: (filter: Record<string, unknown> = {}) => Provider.find(filter as never),
    findOne: (filter: Record<string, unknown>) => Provider.findOne(filter as never),
  },
  apiJobsByKey: {
    findOne: (id: unknown, apiKeyId: unknown) => ApiJob.findOne({ _id: id, apiKeyId } as never),
    find: (apiKeyId: unknown, filter: Record<string, unknown> = {}) =>
      ApiJob.find({ ...filter, apiKeyId } as never),
  },
  sharesByTokenHash: {
    findOne: (filter: Record<string, unknown> | string) =>
      VaultShare.findOne((typeof filter === "string" ? { tokenHash: filter } : filter) as never),
    updateOne: (filter: Record<string, unknown>, update: Record<string, unknown>) =>
      VaultShare.updateOne(filter as never, update as never),
    findOneAndUpdate: (
      filter: Record<string, unknown>,
      update: Record<string, unknown>,
      options?: Record<string, unknown>,
    ) => VaultShare.findOneAndUpdate(filter as never, update as never, options as never),
  },
  billingWebhooks: {
    findSubscriptionByRazorpayId: (razorpaySubscriptionId: string) =>
      Subscription.findOne({ razorpaySubscriptionId: { $eq: String(razorpaySubscriptionId) } }),
    updateSubscriptionById: (id: unknown, update: Record<string, unknown>) =>
      Subscription.updateOne({ _id: id } as never, update as never),
  },
  remindersById: {
    disableBySignedId: (reminderId: string) =>
      RetestReminder.findByIdAndUpdate(String(reminderId), { $set: { enabled: false } }),
    disableByIdAndUser: (id: unknown, userId: string) =>
      RetestReminder.findOneAndUpdate(
        { _id: id, userId: { $eq: String(userId) } } as never,
        { $set: { enabled: false } },
        { new: true },
      ),
  },
  /**
   * F01: display lookup for profiles a verified grant points at.
   * Callers MUST have already authorized via SubjectGrant resolution
   * (active grant for the caller) — never expose this by raw id input.
   */
  profilesById: {
    find: (ids: unknown[]) => Profile.find({ _id: { $in: ids } } as never),
    findOne: (id: unknown) => Profile.findOne({ _id: id } as never),
  },
  /**
   * F01 invitation acceptance by token hash. Callers MUST treat the
   * token as a bearer secret: anyone presenting it can accept (that
   * is the local-sink delivery model), and acceptance is single-use.
   */
  subjectInvitationsByTokenHash: {
    findOne: (tokenHash: string) =>
      SubjectInvitation.findOne({ tokenHash: { $eq: tokenHash } } as never),
  },
  /** Admin-only cross-tenant read helpers. Always call requireAdmin() / isAdminUser() before invoking. */
  admin: {
    countReports: (filter: Record<string, unknown> = {}) => Report.countDocuments(filter as never),
    countUploadSessions: (filter: Record<string, unknown> = {}) =>
      UploadSession.countDocuments(filter as never),
    countWebhookEvents: (filter: Record<string, unknown> = {}) =>
      ProcessedWebhookEvent.countDocuments(filter as never),
    findWebhookEvents: (filter: Record<string, unknown> = {}) =>
      ProcessedWebhookEvent.find(filter as never),
    countFeedback: (filter: Record<string, unknown> = {}) =>
      FeedbackReport.countDocuments(filter as never),
    findFeedback: (filter: Record<string, unknown> = {}) => FeedbackReport.find(filter as never),
    estimatedAccountCount: () => UserPreference.estimatedDocumentCount(),
    aggregateLlmUsage: (pipeline: unknown[]) => LlmUsageRecord.aggregate(pipeline as never),
  },
};
