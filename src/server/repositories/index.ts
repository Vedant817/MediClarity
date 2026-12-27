// T2.2: explicit tenant-scoped and audited system repositories.
// Every route in `src/app/**` and `src/actions/**` accesses MongoDB solely
// through these factories — never importing `@/models/*` directly.
import { createTenantContext, type TenantContext } from "./context.ts";
import { createScopedCollection } from "./scoped.ts";
import {
  ApiJob,
  ApiKey,
  Appointment,
  BillingProfile,
  ConsentRecord,
  Conversation,
  EducationCard,
  FeedbackReport,
  Invoice,
  LabBrand,
  LabCorrection,
  LabResult,
  LlmUsageRecord,
  Medication,
  ProcessedWebhookEvent,
  Provider,
  Report,
  RetestReminder,
  Subscription,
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
  decryptPhiDocument,
  decryptPhiString,
  encryptPhiDocument,
  encryptPhiString,
  ENCRYPTED_PHI_FIELDS,
  getEnvelopeCrypto,
  isFieldEncryptionEnabled,
  phiAad,
  resetEnvelopeCryptoCache,
} from "./encryption-hooks.ts";

/**
 * Returns tenant-scoped collections bound to the server-derived `userId` (N6).
 * Owner field mappings match `docs/security/DATA_INVENTORY.md`:
 * - Appointment uses `patientId`
 * - VaultShare uses `ownerId`
 * - All other tenant collections use `userId`
 */
export function tenantRepos(ctxOrUserId: TenantContext | string) {
  const ctx = typeof ctxOrUserId === "string" ? createTenantContext(ctxOrUserId) : ctxOrUserId;
  return {
    ctx,
    reports: createScopedCollection(Report, ctx, "userId"),
    labs: createScopedCollection(LabResult, ctx, "userId"),
    labCorrections: createScopedCollection(LabCorrection, ctx, "userId"),
    educationCards: createScopedCollection(EducationCard, ctx, "userId"),
    appointments: createScopedCollection(Appointment, ctx, "patientId"),
    medications: createScopedCollection(Medication, ctx, "userId"),
    conversations: createScopedCollection(Conversation, ctx, "userId"),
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
    feedback: createScopedCollection(FeedbackReport, ctx, "userId"),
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
