import { z } from "zod";
import connectDB from "./db.ts";
import { VoiceConversationSeed } from "../models/voiceConversationSeed.ts";

/**
 * Recent spoken-turn seed carried into a re-minted voice session.
 *
 * The worker rebuilds record facts from the database on every connect, but
 * spoken-turn history lives only in the client (and in the Durable Object,
 * whose PHI snapshot is wiped on call end — F-P2-02). On a fresh mint after
 * a drop the client may send its last turns here; they ride along inside
 * the existing worker context snapshot as untrusted data (never
 * instructions) so the conversation resumes instead of restarting blank.
 *
 * Fail-safe by contract: any absent/invalid/hostile shape sanitizes to
 * `undefined` and minting must never fail because of the seed.
 */

export interface VoiceConversationTurn {
  role: "user" | "assistant";
  content: string;
}

export const VOICE_CONVERSATION_SEED_MAX_TURNS = 12;
export const VOICE_CONVERSATION_SEED_MAX_TURN_CHARS = 500;
// The per-turn and count caps above are the primary bound: 12 turns × 500
// chars can never exceed 6,000, so this total is a defense-in-depth
// backstop — it only bites if those caps are ever raised independently —
// not the mechanism that enforces the total today.
export const VOICE_CONVERSATION_SEED_MAX_TOTAL_CHARS = 6_000;
const SEED_TTL_MS = 10 * 60_000;

const turnSchema = z
  .object({
    role: z.enum(["user", "assistant"]),
    content: z.string(),
  })
  .strict();

// Same stripping class the worker applies to patient context text: control
// chars, zero-width marks, and bidi overrides never survive into a prompt.
const CONTROL_AND_BIDI_RE = /[\u0000-\u001F\u007F\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g;

function cleanContent(value: string): string {
  return value
    .replace(CONTROL_AND_BIDI_RE, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, VOICE_CONVERSATION_SEED_MAX_TURN_CHARS);
}

/**
 * Validate/sanitize an untrusted `recentTurns` payload. Keeps the newest
 * turns within the char budget (oldest are dropped first). Returns
 * `undefined` for anything unusable; never throws.
 */
export function sanitizeRecentTurns(value: unknown): VoiceConversationTurn[] | undefined {
  try {
    if (!Array.isArray(value) || value.length === 0) return undefined;
    const cleaned: VoiceConversationTurn[] = [];
    for (const item of value.slice(-VOICE_CONVERSATION_SEED_MAX_TURNS)) {
      const parsed = turnSchema.safeParse(item);
      if (!parsed.success) continue;
      const content = cleanContent(parsed.data.content);
      if (!content) continue;
      cleaned.push({ role: parsed.data.role, content });
    }
    if (cleaned.length === 0) return undefined;
    // Total budget: walk newest-first so the most recent turns survive.
    let total = 0;
    const kept: VoiceConversationTurn[] = [];
    for (let i = cleaned.length - 1; i >= 0; i -= 1) {
      const turn = cleaned[i]!;
      total += turn.content.length;
      if (total > VOICE_CONVERSATION_SEED_MAX_TOTAL_CHARS) break;
      kept.push(turn);
    }
    kept.reverse();
    return kept.length > 0 ? kept : undefined;
  } catch {
    return undefined;
  }
}

const SEED_SESSION_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Best-effort per-mint seed persistence, keyed by the minted sessionId.
 * Callers must swallow failures: the session mint succeeds without a seed.
 */
export async function storeVoiceConversationSeed(input: {
  sessionId: string;
  userId: string;
  turns: VoiceConversationTurn[];
  /** F01 subject profile (null = self/legacy). */
  profileId?: string | null;
}): Promise<void> {
  // Session ids are server-minted UUIDs (session route randomUUID); anything
  // else is not a value this process issued, so never query/store under it.
  if (!SEED_SESSION_ID_RE.test(input.sessionId)) return;
  await connectDB();
  await VoiceConversationSeed.findOneAndUpdate(
    { _id: input.sessionId },
    {
      $set: {
        userId: input.userId,
        profileId: input.profileId ?? null,
        turns: input.turns,
        expiresAt: new Date(Date.now() + SEED_TTL_MS),
      },
    },
    { upsert: true, new: true },
  );
}

/**
 * Load (and re-sanitize) the seed for a session being served to the worker.
 * Scoped by userId so a seed can only ever reach its owner's session.
 */
export async function loadVoiceConversationSeed(
  sessionId: string,
  userId: string,
  profileId?: string | null,
): Promise<VoiceConversationTurn[] | undefined> {
  if (!SEED_SESSION_ID_RE.test(sessionId)) return undefined;
  await connectDB();
  // B09: expiry is enforced on read, not only by the TTL sweeper — an
  // expired seed must never prime a later session. F01: when a
  // subject profile is bound (capability claim), the seed must match
  // it exactly (null matches legacy/self seeds stored without one).
  const doc = await VoiceConversationSeed.findOne({
    _id: sessionId,
    userId,
    expiresAt: { $gt: new Date() },
    ...(profileId === undefined ? {} : { profileId: profileId ?? null }),
  })
    .select({ turns: 1 })
    .lean<{ turns?: unknown }>();
  return sanitizeRecentTurns(doc?.turns);
}
