import * as SecureStore from "expo-secure-store";

/**
 * Device-local persistence for LiveCamera turns.
 *
 * Turns are stored under a key derived from the Clerk user id, so one
 * account\'s conversation can never be restored into another account on the
 * same device. Stored text is capped to the same bounds the live history
 * slicing already uses when calling /api/voice/vision (last 50 turns,
 * 500 chars each) to keep the payload bounded.
 *
 * Sign-out clears this key (Settings Log out calls clearLiveTurns, as does
 * account-deletion finishSignOut), so LiveCamera turns do not linger on the
 * device after the signed-in session ends.
 */

export type PersistedLiveTurn = {
  id: string;
  role: "user" | "assistant";
  text: string;
  hasImage?: boolean;
  emergency?: boolean;
};

export const MAX_PERSISTED_TURNS = 50;
export const MAX_PERSISTED_TEXT_CHARS = 500;

function storageKey(userId: string): string {
  return `mc-live-turns-${userId}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Shape-validate a stored payload. A non-array / unparseable payload is
 * corrupt -> start empty; individual malformed entries are skipped so one
 * bad entry does not discard the valid history around it. Text is truncated
 * to the persisted cap and only the last MAX_PERSISTED_TURNS turns are kept.
 */
export function parsePersistedLiveTurns(raw: string | null): PersistedLiveTurn[] {
  if (!raw) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];

  const turns: PersistedLiveTurn[] = [];
  for (const entry of parsed) {
    if (!isRecord(entry)) continue;
    const { id, role, text, hasImage, emergency } = entry;
    if (typeof id !== "string" || id.length === 0 || id.length > 128) continue;
    if (role !== "user" && role !== "assistant") continue;
    if (typeof text !== "string") continue;
    if (hasImage !== undefined && typeof hasImage !== "boolean") continue;
    if (emergency !== undefined && typeof emergency !== "boolean") continue;
    const turn: PersistedLiveTurn = {
      id,
      role,
      text: text.slice(0, MAX_PERSISTED_TEXT_CHARS),
    };
    if (hasImage !== undefined) turn.hasImage = hasImage;
    if (emergency !== undefined) turn.emergency = emergency;
    turns.push(turn);
  }
  return turns.slice(-MAX_PERSISTED_TURNS);
}

export async function loadLiveTurns(userId: string): Promise<PersistedLiveTurn[]> {
  let raw: string | null;
  try {
    raw = await SecureStore.getItemAsync(storageKey(userId));
  } catch {
    return [];
  }
  return parsePersistedLiveTurns(raw);
}

export async function saveLiveTurns(
  userId: string,
  turns: readonly PersistedLiveTurn[],
): Promise<void> {
  const capped = turns.slice(-MAX_PERSISTED_TURNS).map((t) => {
    const turn: PersistedLiveTurn = {
      id: t.id,
      role: t.role,
      text: t.text.slice(0, MAX_PERSISTED_TEXT_CHARS),
    };
    if (t.hasImage !== undefined) turn.hasImage = t.hasImage;
    if (t.emergency !== undefined) turn.emergency = t.emergency;
    return turn;
  });
  try {
    await SecureStore.setItemAsync(storageKey(userId), JSON.stringify(capped));
  } catch {
    // Platform storage limits/errors must never break the live
    // conversation; the in-memory turns remain authoritative.
  }
}

export async function clearLiveTurns(userId: string): Promise<void> {
  try {
    await SecureStore.deleteItemAsync(storageKey(userId));
  } catch {
    // Best effort: a failed delete leaves the per-user entry to be
    // overwritten on that user\'s next conversation.
  }
}
