// Pure pending-send resync logic for Record Chat (web).
// Extracted from the chat page so the reconnect decision is unit-testable
// without mounting the page. Structural types only: the page's Message and
// PendingSend satisfy these shapes.

export type PendingServerMessage = {
  role: string;
  content: string;
  /** Server-persisted turn id (echoed from clientMessageId), when present. */
  clientId?: string;
};

export type PendingSendLike = {
  text: string;
  clientId: string;
  /** Bubble index when first appended; expected index of our turn server-side. */
  index: number;
};

/**
 * Decide whether the synced server history already holds our pending turn
 * paired with an assistant reply. The server persists pairs atomically, so a
 * trailing lone user turn means the reply never landed (or never persisted).
 */
export function locatePendingServerTurn(
  serverMessages: PendingServerMessage[],
  pending: PendingSendLike,
): { hasAssistantReply: boolean; userIndex: number } {
  const hasAssistantAt = (idx: number) => serverMessages[idx + 1]?.role === "assistant";

  // Primary: stable client turn id persisted by the server. Bounded
  // history ($slice: -200) shifts absolute indices, so index matching
  // alone can miss a persisted pair (or false-adopt an earlier identical
  // question's reply). The client id is exact.
  const byClientId = serverMessages.findIndex(
    (message) => message.role === "user" && message.clientId === pending.clientId,
  );
  if (byClientId >= 0) {
    return { hasAssistantReply: hasAssistantAt(byClientId), userIndex: byClientId };
  }

  // Legacy fallback (turns sent before client ids existed): only the LAST
  // user turn can be ours — pairs persist atomically at the tail, and an
  // identical earlier question must never adopt as this turn's reply.
  const target = pending.text.trim();
  // The server bounds persisted history to the last 200 messages ($slice),
  // so a landed pair can sit up to that trim below the pending index. An
  // identical turn BELOW that floor predates our send: it is an earlier
  // question's pair (e.g. a repeated ask whose first fetch never reached
  // the server while offline) and must not adopt — adopting it cleared the
  // pending bubble with no delivery and no resend.
  const sliceTrim = Math.max(0, pending.index + 2 - 200);
  const earliestOursIndex = pending.index - sliceTrim;
  for (let i = serverMessages.length - 1; i >= 0; i -= 1) {
    const message = serverMessages[i]!;
    if (message.role !== "user") continue;
    if (message.content.trim() !== target) {
      return { hasAssistantReply: false, userIndex: -1 };
    }
    // A tail turn carrying a different client id is provably another send.
    if (message.clientId && message.clientId !== pending.clientId) {
      return { hasAssistantReply: false, userIndex: -1 };
    }
    if (i < earliestOursIndex) {
      return { hasAssistantReply: false, userIndex: -1 };
    }
    return { hasAssistantReply: hasAssistantAt(i), userIndex: i };
  }
  return { hasAssistantReply: false, userIndex: -1 };
}
