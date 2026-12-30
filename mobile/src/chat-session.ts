// Persisted records-chat session id, scoped per Clerk user.
//
// The server upserts the conversation by (userId, kind, sessionId) and
// returns its stored messages on initialize-session, so reusing the same
// session id across app restarts restores the conversation instead of
// starting a new one. Keyed by user id (like the web localStorage key) so
// one account's session is never handed to another on a shared device.
// All functions fail safe: storage errors resolve to null / no-op so chat
// still works (with a fresh ephemeral session) if SecureStore is missing.
import * as SecureStore from "expo-secure-store";

// SecureStore rejects keys outside /^[\w.-]+$/ — no ':' allowed.
const KEY_PREFIX = "mc-records-chat-session-";

function storageKey(userId: string): string {
  return `${KEY_PREFIX}${userId}`;
}

export async function loadChatSessionId(userId: string | null | undefined): Promise<string | null> {
  if (!userId) return null;
  try {
    const value = await SecureStore.getItemAsync(storageKey(userId));
    return value && value.trim() ? value : null;
  } catch {
    return null;
  }
}

export async function saveChatSessionId(
  userId: string | null | undefined,
  sessionId: string | null | undefined,
): Promise<void> {
  if (!userId || !sessionId) return;
  try {
    await SecureStore.setItemAsync(storageKey(userId), sessionId);
  } catch {
    return;
  }
}

export async function clearChatSessionId(userId: string | null | undefined): Promise<void> {
  if (!userId) return;
  try {
    await SecureStore.deleteItemAsync(storageKey(userId));
  } catch {
    return;
  }
}
