import { logger } from "./logger";
import ChatTurnClaim from "../models/chatTurnClaim";

/**
 * Server-side idempotency for web record-chat turns.
 *
 * The client sends a stable clientMessageId per turn. Before any budget
 * spend or inference the route atomically claims (userId, clientId): the
 * unique index lets exactly one of two concurrent sends win. A reconnect
 * resend racing the original request either replays the stored reply
 * (state "done") or gets a retryable in-progress result — never a second
 * inference run or a duplicate persisted pair. Failures release the claim
 * so the turn can be retried; documents TTL-expire regardless.
 */

export type ChatTurnClaimAcquire =
  { outcome: "claimed" } | { outcome: "replay"; reply: string } | { outcome: "in-progress" };

export async function acquireChatTurnClaim(input: {
  userId: string;
  clientId: string;
  sessionId: string;
}): Promise<ChatTurnClaimAcquire> {
  try {
    await ChatTurnClaim.create({
      userId: input.userId,
      clientId: input.clientId,
      sessionId: input.sessionId,
      state: "processing",
      expiresAt: new Date(Date.now() + 15 * 60_000),
    });
    return { outcome: "claimed" };
  } catch (error) {
    const dup =
      typeof error === "object" && error !== null && (error as { code?: unknown }).code === 11000;
    if (!dup) {
      // Fail-open: availability beats dedupe when the claim store errors.
      logger.error({ err: error }, "Chat turn claim failed; proceeding unclaimed:");
      return { outcome: "claimed" };
    }
    const existing = await ChatTurnClaim.findOne({
      userId: input.userId,
      clientId: input.clientId,
    }).lean<{ state?: string; reply?: string }>();
    if (existing?.state === "done" && typeof existing.reply === "string" && existing.reply) {
      return { outcome: "replay", reply: existing.reply };
    }
    return { outcome: "in-progress" };
  }
}

export async function completeChatTurnClaim(input: {
  userId: string;
  clientId: string;
  reply: string;
}): Promise<void> {
  try {
    await ChatTurnClaim.updateOne(
      { userId: input.userId, clientId: input.clientId },
      {
        $set: { state: "done", reply: input.reply, expiresAt: new Date(Date.now() + 15 * 60_000) },
      },
    );
  } catch (error) {
    // The pair is already persisted; history resync adopts it regardless.
    logger.error({ err: error }, "Chat turn claim completion failed:");
  }
}

export async function releaseChatTurnClaim(input: {
  userId: string;
  clientId: string;
}): Promise<void> {
  try {
    await ChatTurnClaim.deleteOne({
      userId: input.userId,
      clientId: input.clientId,
      state: "processing",
    }).exec();
  } catch {
    // Best effort only; the TTL index bounds the residue.
  }
}
