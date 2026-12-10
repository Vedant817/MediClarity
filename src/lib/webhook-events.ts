// T2.13: webhook idempotency.
//
// Insert-first: the unique (provider, eventId) index is the lock, so a
// duplicate delivery finds its claim already taken and is acknowledged
// without running the handler twice. A failed handler leaves a `failed` row
// so a redelivery can retry it (providers retry on non-2xx).

import ProcessedWebhookEvent, { type WebhookProvider } from "@/models/processedWebhookEvent";

export type ClaimInput = {
  provider: WebhookProvider;
  eventId: string;
  type: string;
  created?: number;
};

/** The claim id when this delivery is new, or null when it was already seen. */
export async function claimWebhookEvent(input: ClaimInput): Promise<string | null> {
  try {
    const event = await ProcessedWebhookEvent.create({
      ...input,
      status: "processing",
      receivedAt: new Date(),
    });
    return String(event._id);
  } catch (error) {
    if ((error as { code?: number }).code === 11000) return null;
    throw error;
  }
}

export async function finishWebhookEvent(
  claimId: string,
  status: "processed" | "failed",
  error?: unknown,
): Promise<void> {
  await ProcessedWebhookEvent.updateOne(
    { _id: claimId },
    {
      $set: {
        status,
        processedAt: status === "processed" ? new Date() : null,
        error:
          status === "failed" ? String((error as Error)?.message ?? error).slice(0, 500) : null,
      },
    },
  );
}

/**
 * A redelivery of a previously failed event may retry; a processed or
 * in-flight one may not.
 */
export async function claimWebhookEventForRetry(input: ClaimInput): Promise<string | null> {
  const claim = await claimWebhookEvent(input);
  if (claim) return claim;
  const existing = await ProcessedWebhookEvent.findOne({
    provider: input.provider,
    eventId: input.eventId,
  }).lean<{ _id: unknown; status: string }>();
  if (existing?.status !== "failed") return null;
  const updated = await ProcessedWebhookEvent.findOneAndUpdate(
    { _id: existing._id, status: "failed" },
    { $set: { status: "processing", receivedAt: new Date(), error: null } },
    { new: true },
  );
  return updated ? String(updated._id) : null;
}
