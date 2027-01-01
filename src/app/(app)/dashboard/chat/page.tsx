"use client";

import React, { memo, useState, useRef, useEffect, useCallback } from "react";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Send, LoaderCircle, PlusCircle } from "lucide-react";
import { v4 as uuidv4 } from "uuid";
import clsx from "clsx";
import Link from "next/link";
import { useSessionIdentity } from "@/components/SessionIdentity";
import MarkdownLazy from "@/components/MarkdownLazy";
import AiDisclaimer from "@/components/AiDisclaimer";
import { locatePendingServerTurn } from "@/lib/pending-send";

type Message = {
  role: "user" | "assistant";
  content: string;
  /** What the server grounded this answer in (no ids, no values). */
  sources?: Array<{ type: string; label: string; date?: string | null }>;
  /** AI01: per-result evidence persisted with the reply (owner-scoped refs). */
  evidence?: Array<{
    labId: string;
    reportId: string;
    test: string;
    date: string | null;
    printedValue: string;
    printedUnit: string;
    corrected: boolean;
    page: number | null;
    superseded?: boolean;
  }>;
  /** AI02: honest search coverage for this turn. */
  coverage?: {
    reportsConsidered: number;
    reportsSearched: number;
    labsSearched: number;
    truncated: boolean;
  } | null;
  /** Client-only id for a locally appended turn. */
  id?: string;
  /** Server-persisted turn id (echoed from clientMessageId) for dedupe. */
  clientId?: string;
  /** Client-only delivery state for a local user turn whose send is unresolved. */
  sendStatus?: "awaiting-reconnect" | "needs-manual-retry";
};

/**
 * In-flight send lifecycle (one pending turn at a time):
 *   sending --server reply (ok or error reply)--> resolved (pending cleared)
 *   sending --network-level failure--> awaiting-reconnect
 *   awaiting-reconnect --online/visible--> resync via initialize-session:
 *       server pair present  -> resolved (adopt server messages, no resend)
 *       only user turn/absent -> sending (one automatic resend per reconnect)
 *       sync itself fails    -> awaiting-reconnect, or needs-manual-retry at cap
 *   awaiting-reconnect --attempts reach MAX_AUTO_RESENDS--> needs-manual-retry
 *   needs-manual-retry --Retry--> sending with autoAttempts reset (manual)
 */
type PendingPhase = "sending" | "awaiting-reconnect" | "needs-manual-retry";

type PendingSend = {
  text: string;
  clientId: string;
  /** Bubble index when first appended; expected index of our turn server-side. */
  index: number;
  /** Automatic resends already used (initial send and manual retries excluded). */
  autoAttempts: number;
  /** Consecutive failed history syncs while online (server restarting/500s). */
  syncFailures: number;
  phase: PendingPhase;
};

const MAX_AUTO_RESENDS = 2;
/** Sync-failure budget (~1 min at the 3s recovery cadence) before manual retry. */
const MAX_SYNC_FAILURES = 20;

const ChatBubble = memo(function ChatBubble({
  msg,
  onRetry,
  retryDisabled,
}: {
  msg: Message;
  onRetry?: () => void;
  retryDisabled?: boolean;
}) {
  const [flagged, setFlagged] = useState(false);
  const flagAnswer = async () => {
    if (flagged || !msg.evidence?.length) return;
    setFlagged(true);
    try {
      const response = await fetch("/api/feedback", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          category: "bug",
          message: `Incorrect chat answer flagged. Evidence labs: ${msg.evidence
            .map((e) => e.labId)
            .join(", ")}`,
          page: "/dashboard/chat",
        }),
      });
      if (!response.ok) setFlagged(false);
    } catch {
      setFlagged(false);
    }
  };
  return (
    <div
      className={clsx(
        "px-4 py-3 rounded-[24px] shadow-sm",
        msg.role === "user"
          ? "ml-auto max-w-md md:max-w-lg bg-brand-mint text-brand-pine whitespace-pre-wrap rounded-br-md"
          : "mr-auto max-w-2xl lg:max-w-3xl w-full bg-brand-paper border border-brand-line text-brand-pine rounded-bl-md",
      )}
    >
      <MarkdownLazy>{msg.content}</MarkdownLazy>
      {msg.role === "assistant" && (msg.sources?.length ?? 0) > 0 && (
        <p className="mt-2 border-t border-brand-line pt-2 text-xs text-brand-muted">
          From your record — dates show the report date when printed on the report, otherwise the
          uploaded date:{" "}
          {(msg.sources ?? [])
            .map((source) => (source.date ? `${source.label} (${source.date})` : source.label))
            .join(" · ")}
        </p>
      )}
      {msg.role === "assistant" && (msg.evidence?.length ?? 0) > 0 && (
        <div className="mt-2 flex flex-wrap items-center gap-1.5 border-t border-brand-line pt-2">
          {(msg.evidence ?? []).map((item) => (
            <Link
              key={item.labId}
              href={`/dashboard/reports?report=${item.reportId}&lab=${item.labId}`}
              className="rounded-full border border-brand-line bg-card px-2 py-0.5 text-[11px] font-medium text-brand-teal hover:border-brand-teal"
            >
              {item.test} {item.printedValue} {item.printedUnit}
              {item.corrected ? " · corrected" : ""}
              {item.superseded ? " · updated since" : ""}
              {item.page != null ? ` · p.${item.page}` : ""}
            </Link>
          ))}
          <button
            type="button"
            disabled={flagged}
            onClick={() => void flagAnswer()}
            className="text-[11px] text-brand-muted underline disabled:no-underline"
          >
            {flagged ? "Flagged — thank you" : "Report incorrect answer"}
          </button>
        </div>
      )}
      {msg.role === "assistant" && msg.coverage?.truncated && (
        <p className="mt-1 text-[11px] text-brand-muted">
          Searched the latest {msg.coverage.labsSearched} results across{" "}
          {msg.coverage.reportsSearched} reports. Older results may not be included.
        </p>
      )}
      {msg.role === "user" && msg.sendStatus && (
        <div className="mt-2 border-t border-brand-line pt-2">
          <p className="text-xs font-medium">
            {msg.sendStatus === "awaiting-reconnect"
              ? "Couldn't send — retrying when you're back online."
              : "Couldn't send. Check your connection and try again."}
          </p>
          {msg.sendStatus === "needs-manual-retry" && onRetry && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="mt-1.5 bg-white/70 text-xs"
              onClick={onRetry}
              disabled={retryDisabled}
              aria-label="Retry sending message"
            >
              Retry
            </Button>
          )}
        </div>
      )}
    </div>
  );
});

const AIChatPage = () => {
  const { user } = useSessionIdentity();
  const [input, setInput] = useState("");
  const [messages, setMessages] = useState<Message[]>([]);
  const [isThinking, setIsThinking] = useState(false);
  const [isLoadingData, setIsLoadingData] = useState(true);
  const [isSessionInitialized, setIsSessionInitialized] = useState(false);
  const [initError, setInitError] = useState("");
  const [aiConsentWithdrawn, setAiConsentWithdrawn] = useState(false);
  const [pendingSend, setPendingSend] = useState<PendingSend | null>(null);

  const pendingSendRef = useRef<PendingSend | null>(null);
  const resyncInFlightRef = useRef(false);

  const updatePendingSend = useCallback((next: PendingSend | null) => {
    pendingSendRef.current = next;
    setPendingSend(next);
  }, []);

  // UX pre-block only: the server still enforces withdrawn ai_processing
  // consent on send. Fail open on fetch error so a consent-endpoint blip
  // never locks a user out of a working chat.
  useEffect(() => {
    let cancelled = false;
    fetch("/api/account/consent")
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (cancelled || !data) return;
        const consents = Array.isArray(data.consents) ? data.consents : [];
        setAiConsentWithdrawn(
          consents.some(
            (c: { kind?: string; granted?: boolean }) =>
              c.kind === "ai_processing" && c.granted === false,
          ),
        );
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  const sessionIdRef = useRef<string>("");
  const bottomRef = useRef<HTMLDivElement>(null);

  // Returns the synced server messages (null on failure) so the reconnect
  // resync can decide whether our pending turn already landed server-side.
  const initializeSession = useCallback(
    async (reportSummary: string, reportOcr: string): Promise<Message[] | null> => {
      if (!user) return null;

      setIsThinking(true);
      setInitError("");
      try {
        const res = await fetch("/api/chatbot/initialize-session", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            sessionId: sessionIdRef.current,
            summary: reportSummary,
            ocr: reportOcr,
          }),
        });

        if (!res.ok) throw new Error("Failed to initialize session");
        const data = await res.json();
        const synced: Message[] | null = Array.isArray(data.messages)
          ? data.messages.filter(
              (message: Message) => message.role === "user" || message.role === "assistant",
            )
          : null;
        if (synced) {
          // Never clobber an unsent local turn (wave-1 strong QA W17): any
          // sync landing while a bubble awaits reconnect (timer, visibility,
          // a second tab init) replaced the transcript with server state
          // and the pending question vanished live (orphan answer) until
          // reload. Re-attach it unless the server already holds the turn.
          const pending = pendingSendRef.current;
          if (pending && pending.phase === "awaiting-reconnect") {
            const match = locatePendingServerTurn(synced, pending);
            if (!match.hasAssistantReply && match.userIndex < 0) {
              setMessages([
                ...synced,
                {
                  id: pending.clientId,
                  role: "user" as const,
                  content: pending.text,
                  sendStatus: "awaiting-reconnect" as const,
                },
              ]);
            } else if (match.userIndex >= 0 && !match.hasAssistantReply) {
              setMessages(
                synced.map((message, idx) =>
                  idx === match.userIndex ? { ...message, id: pending.clientId } : message,
                ),
              );
            } else {
              setMessages(synced);
            }
          } else {
            setMessages(synced);
          }
        }
        setIsSessionInitialized(true);
        return synced;
      } catch (error) {
        console.error("Session initialization error:", error);
        setInitError("Could not start your chat session. Check your connection and try again.");
        return null;
      } finally {
        setIsThinking(false);
      }
    },
    [user],
  );

  const fetchSummaryAndOcr = useCallback(async (): Promise<Message[] | null> => {
    if (!user) return null;

    try {
      const etagKey = `mediclarity-chat-context-etag:${sessionIdRef.current}`;
      const cachedEtag = (() => {
        try {
          return window.sessionStorage.getItem(etagKey);
        } catch {
          return null;
        }
      })();
      const res = await fetch("/api/chatbot/user-data", {
        headers: cachedEtag ? { "If-None-Match": cachedEtag } : undefined,
      });
      let reportSummary = "";
      let reportOcr = "";
      if (res.status === 304) {
        // Unchanged: server keeps the stored conversation context and
        // initialize-session below only re-syncs stored messages.
      } else if (!res.ok) {
        if (res.status !== 404) {
          setInitError("Could not load your report context. Please try again.");
          return null;
        }
      } else {
        const data = await res.json();
        reportSummary = data.summary || "";
        reportOcr = data.ocr || "";
        const etag = res.headers.get("ETag");
        if (etag) {
          try {
            window.sessionStorage.setItem(etagKey, etag);
          } catch {}
        }
      }
      return await initializeSession(reportSummary, reportOcr);
    } catch {
      setInitError("Could not reach MediClarity chat. Check your connection and try again.");
      return null;
    } finally {
      setIsLoadingData(false);
    }
  }, [user, initializeSession]);

  useEffect(() => {
    let didInit = false;
    let cancelled = false;
    if (user) {
      const storageKey = `mediclarity-records-chat-session:${user.id}`;
      const existingSessionId = window.localStorage.getItem(storageKey);
      didInit = true;
      void (async () => {
        let sessionId = existingSessionId;
        if (!sessionId) {
          // Storage was cleared/evicted: adopt the server-side conversation
          // instead of minting a fresh id over orphaned history (W1-04).
          try {
            const res = await fetch("/api/chatbot/session");
            if (res.ok) {
              const data = await res.json();
              if (typeof data?.sessionId === "string" && data.sessionId) {
                sessionId = data.sessionId;
              }
            }
          } catch {}
        }
        sessionId ??= uuidv4();
        if (cancelled) return;
        sessionIdRef.current = sessionId;
        if (!existingSessionId) {
          window.localStorage.setItem(storageKey, sessionId);
        }
        void fetchSummaryAndOcr();
      })();
    }

    return () => {
      cancelled = true;
      if (didInit && sessionIdRef.current) endSession();
    };
  }, [user, fetchSummaryAndOcr]);

  const startNewChat = useCallback(() => {
    const storageKey = user
      ? `mediclarity-records-chat-session:${user.id}`
      : "mediclarity-records-chat-session";
    const newSessionId = uuidv4();
    sessionIdRef.current = newSessionId;
    if (typeof window !== "undefined") {
      window.localStorage.setItem(storageKey, newSessionId);
    }
    // Abandon any unresolved turn: it belongs to the previous session and
    // must never be resent into the new one.
    updatePendingSend(null);
    setMessages([]);
    fetchSummaryAndOcr();
  }, [fetchSummaryAndOcr, updatePendingSend, user]);

  const clearPendingIfCurrent = useCallback(
    (clientId: string) => {
      if (pendingSendRef.current?.clientId === clientId) updatePendingSend(null);
    },
    [updatePendingSend],
  );

  const markNeedsManualRetry = useCallback(
    (pending: PendingSend) => {
      const next: PendingSend = { ...pending, phase: "needs-manual-retry" };
      updatePendingSend(next);
      setMessages((prev) =>
        prev.map((message) =>
          message.id === pending.clientId
            ? { ...message, sendStatus: "needs-manual-retry" as const }
            : message,
        ),
      );
      // Restore the text so it is not lost; never clobber a newer draft.
      setInput((prev) => (prev.trim() ? prev : pending.text));
    },
    [updatePendingSend],
  );

  /**
   * One delivery attempt for an already-visible user bubble. A fetch throw,
   * a non-OK response with no server reply, or an OK response with no reply
   * is network-level (the server may already have stored the pair): keep the
   * bubble, retain the text in pendingSend, and await reconnect resync.
   * Any server reply — including emergency/diagnosis, consent, budget and
   * other error replies — is shown unchanged and resolves the turn.
   */
  const deliverPending = useCallback(
    async (pending: PendingSend): Promise<"replied" | "network-failed"> => {
      const sending: PendingSend = { ...pending, phase: "sending" };
      updatePendingSend(sending);
      setMessages((prev) =>
        prev.map((message) =>
          message.id === pending.clientId ? { ...message, sendStatus: undefined } : message,
        ),
      );
      setInput((prev) => (prev === pending.text ? "" : prev));
      setIsThinking(true);

      // Append the assistant reply WITHOUT ever orphaning it (wave-2 web
      // W17): if any concurrent sync dropped the local user bubble from
      // state, re-insert it immediately before the reply.
      const appendAssistant = (assistant: Message) =>
        setMessages((prev) => {
          const hasBubble = prev.some((message) => message.id === pending.clientId);
          const base = hasBubble
            ? prev
            : [...prev, { id: pending.clientId, role: "user" as const, content: pending.text }];
          return [...base, assistant];
        });

      try {
        const res = await fetch("/api/chatbot/chat", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            sessionId: sessionIdRef.current,
            userMessage: pending.text,
            clientMessageId: pending.clientId,
          }),
        });

        const data = await res.json().catch(() => ({}));

        // Server is still processing an earlier attempt of this same turn
        // (idempotency claim): not a failed attempt — keep pending without
        // burning auto-resend budget; the 3s recovery timer resyncs.
        if (!res.ok && data?.code === "TURN_IN_PROGRESS") {
          updatePendingSend({
            ...pending,
            autoAttempts: Math.max(0, pending.autoAttempts - 1),
            phase: "awaiting-reconnect",
          });
          setMessages((prev) =>
            prev.map((message) =>
              message.id === pending.clientId
                ? { ...message, sendStatus: "awaiting-reconnect" as const }
                : message,
            ),
          );
          return "network-failed";
        }

        if (res.ok && typeof data?.reply === "string") {
          const assistantMessage: Message = {
            role: "assistant",
            content: data.reply,
            sources: Array.isArray(data.sources) ? data.sources : [],
            evidence: Array.isArray(data.evidence) ? data.evidence : [],
            coverage: data.coverage ?? null,
          };
          appendAssistant(assistantMessage);
          clearPendingIfCurrent(pending.clientId);
          return "replied";
        }

        if (!res.ok) {
          const serverReply =
            typeof data?.reply === "string" && data.reply.trim()
              ? data.reply
              : typeof data?.error === "string" && data.error.trim()
                ? data.error
                : null;
          if (serverReply) {
            appendAssistant({ role: "assistant", content: serverReply });
            clearPendingIfCurrent(pending.clientId);
            return "replied";
          }
        }

        throw new Error("Chat send failed without a server reply");
      } catch (error) {
        console.error("Chat error:", error);
        if (pending.autoAttempts >= MAX_AUTO_RESENDS) {
          markNeedsManualRetry(pending);
        } else {
          const next: PendingSend = { ...pending, phase: "awaiting-reconnect" };
          updatePendingSend(next);
          setMessages((prev) =>
            prev.map((message) =>
              message.id === pending.clientId
                ? { ...message, sendStatus: "awaiting-reconnect" as const }
                : message,
            ),
          );
        }
        return "network-failed";
      } finally {
        setIsThinking(false);
      }
    },
    [clearPendingIfCurrent, markNeedsManualRetry, updatePendingSend],
  );

  /**
   * Reconnect resync: pull server state first. If the server already stored
   * our turn with its assistant reply, adopt it (no resend). Otherwise resend
   * exactly once for this reconnect, until the automatic-attempt cap.
   */
  const resyncPendingSend = useCallback(async () => {
    const pending = pendingSendRef.current;
    if (!pending || pending.phase !== "awaiting-reconnect" || resyncInFlightRef.current) {
      return;
    }
    resyncInFlightRef.current = true;
    try {
      const serverMessages = await fetchSummaryAndOcr();
      const current = pendingSendRef.current;
      if (
        !current ||
        current.clientId !== pending.clientId ||
        current.phase !== "awaiting-reconnect"
      ) {
        return;
      }

      if (!serverMessages) {
        // A failed sync is not a send attempt and must not burn the bounded
        // auto-resend budget: the 3s recovery timer would otherwise exhaust
        // it within seconds whenever the server is restarting or erroring,
        // long before it stabilizes. While the browser reports offline it
        // never counts (the 'online' event drives the real resync; identity
        // refresh re-arms the timer). Online sync failures count against a
        // separate generous budget (~1 min) before manual retry.
        if (typeof navigator !== "undefined" && !navigator.onLine) {
          updatePendingSend({ ...current, syncFailures: current.syncFailures });
          return;
        }
        const failures = current.syncFailures + 1;
        if (failures >= MAX_SYNC_FAILURES) {
          markNeedsManualRetry({ ...current, syncFailures: failures });
        } else {
          updatePendingSend({ ...current, syncFailures: failures });
        }
        return;
      }

      const match = locatePendingServerTurn(serverMessages, current);
      if (match.hasAssistantReply) {
        // initializeSession already replaced local messages with server state.
        clearPendingIfCurrent(current.clientId);
        return;
      }

      const resending: PendingSend = {
        ...current,
        autoAttempts: current.autoAttempts + 1,
        syncFailures: 0,
        phase: "sending",
        index: match.userIndex >= 0 ? match.userIndex : serverMessages.length,
      };
      updatePendingSend(resending);
      setMessages(
        match.userIndex >= 0
          ? serverMessages.map((message, idx) =>
              idx === match.userIndex ? { ...message, id: current.clientId } : message,
            )
          : [
              ...serverMessages,
              { id: current.clientId, role: "user" as const, content: current.text },
            ],
      );
      await deliverPending(resending);
    } finally {
      resyncInFlightRef.current = false;
    }
  }, [
    clearPendingIfCurrent,
    deliverPending,
    fetchSummaryAndOcr,
    markNeedsManualRetry,
    updatePendingSend,
  ]);

  useEffect(() => {
    const onOnline = () => {
      void resyncPendingSend();
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") void resyncPendingSend();
    };
    window.addEventListener("online", onOnline);
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      window.removeEventListener("online", onOnline);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [resyncPendingSend]);

  // Recovery while the browser stays online/visible: a transient failure
  // (connection reset, server restart) fires no 'online' event, so schedule
  // a bounded resync shortly after entering awaiting-reconnect instead of
  // waiting indefinitely for a connectivity/visibility change.
  useEffect(() => {
    if (pendingSend?.phase !== "awaiting-reconnect") return;
    const timer = window.setTimeout(() => {
      void resyncPendingSend();
    }, 3_000);
    return () => window.clearTimeout(timer);
  }, [pendingSend, resyncPendingSend]);

  const handleRetryPending = useCallback(() => {
    const pending = pendingSendRef.current;
    if (!pending || pending.phase !== "needs-manual-retry" || aiConsentWithdrawn) return;
    // Restore the retained text to the input only when no newer draft
    // exists (mirrors markNeedsManualRetry); deliverPending clears it
    // once sending. Never clobber what the user typed since the failure.
    setInput((prev) => (prev.trim() ? prev : pending.text));
    void deliverPending({ ...pending, autoAttempts: 0, syncFailures: 0, phase: "sending" });
  }, [aiConsentWithdrawn, deliverPending]);

  const sendMessage = () => {
    if (!input.trim() || !user || isLoadingData || !isSessionInitialized || aiConsentWithdrawn)
      return;

    const pending = pendingSendRef.current;
    if (pending && pending.phase !== "sending") {
      // The restored failed text reuses its bubble; any other send is held
      // until the in-flight turn resolves (one pending turn at a time).
      if (input.trim() === pending.text.trim() && pending.phase === "needs-manual-retry") {
        handleRetryPending();
      }
      return;
    }
    if (pending) return;

    const clientId = uuidv4();
    const userMessage: Message = { id: clientId, role: "user", content: input };
    const fresh: PendingSend = {
      text: input,
      clientId,
      index: messages.length,
      autoAttempts: 0,
      syncFailures: 0,
      phase: "sending",
    };
    setMessages((prev) => [...prev, userMessage]);
    setInput("");
    updatePendingSend(fresh);
    void deliverPending(fresh);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter" && !e.shiftKey && input.trim()) {
      e.preventDefault();
      sendMessage();
    }
  };

  const endSession = async () => {
    if (!sessionIdRef.current) return;
    try {
      await fetch("/api/chatbot/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sessionId: sessionIdRef.current, endSession: true }),
      });
    } catch (error) {
      console.error("Failed to end session:", error);
    }
  };

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, isThinking]);

  // No full-screen gate (wave-2 web W11): the composer shell renders
  // immediately with its preparing-context hint, so a returning user sees
  // WHY sending is not ready yet instead of a bare spinner with no context.
  return (
    <div className="flex flex-col h-screen w-full">
      <div className="flex-grow overflow-hidden">
        <ScrollArea className="h-full w-full">
          <div className="container mx-auto px-4 py-6 space-y-4 max-w-4xl">
            <div className="flex items-center justify-between border-b pb-3 mb-4">
              <div>
                <h1 className="text-2xl font-bold">💬 Record Chat</h1>
                <p className="text-xs text-brand-muted">
                  Ask questions and discuss precautions based on your medical records
                </p>
              </div>
              {messages.length > 0 && (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={startNewChat}
                  disabled={isThinking}
                  className="text-xs flex items-center gap-1.5"
                >
                  <PlusCircle className="w-3.5 h-3.5" />
                  New chat
                </Button>
              )}
            </div>

            {isLoadingData && (
              <div className="flex items-center justify-center gap-2 py-8 text-brand-muted">
                <LoaderCircle className="w-5 h-5 animate-spin text-brand-teal" />
                <span>Loading your data…</span>
              </div>
            )}

            {messages.length === 0 && !isLoadingData && (
              <div className="text-center text-brand-muted py-8">
                <p>Ask me anything about your medical reports, test results, or precautions.</p>
                {initError ? (
                  <div
                    className="mx-auto mt-3 max-w-md rounded-md border border-rose-200 bg-rose-50 p-3 text-sm text-rose-800"
                    role="alert"
                  >
                    <p>{initError}</p>
                    <Button
                      variant="outline"
                      size="sm"
                      className="mt-2"
                      onClick={() => void fetchSummaryAndOcr()}
                    >
                      Try again
                    </Button>
                  </div>
                ) : (
                  !isSessionInitialized && (
                    <div className="mt-2 flex items-center justify-center gap-2">
                      <LoaderCircle className="w-4 h-4 animate-spin" />
                      <span className="text-sm">Preparing your medical context...</span>
                    </div>
                  )
                )}
              </div>
            )}

            {messages.map((msg, index) => (
              <ChatBubble
                key={msg.id ?? index}
                msg={msg}
                onRetry={handleRetryPending}
                retryDisabled={isThinking || aiConsentWithdrawn}
              />
            ))}

            {isThinking && (
              <div className="mr-auto text-brand-muted text-sm flex items-center gap-2 animate-pulse">
                <LoaderCircle className="w-4 h-4 animate-spin" />
                Thinking...
              </div>
            )}

            <div ref={bottomRef} />
          </div>
        </ScrollArea>
      </div>

      <div className="border-t p-4 bg-card shadow-sm">
        <div className="container mx-auto max-w-4xl space-y-2">
          {(isLoadingData || !isSessionInitialized) && !initError && !aiConsentWithdrawn ? (
            <p role="status" className="flex items-center gap-2 text-sm text-brand-muted">
              <LoaderCircle className="h-4 w-4 animate-spin" />
              Preparing your medical context… sending opens in a moment.
            </p>
          ) : null}
          {aiConsentWithdrawn && (
            <p
              role="status"
              className="rounded-md border border-brand-line bg-brand-paper px-4 py-3 text-sm text-brand-pine"
            >
              AI chat is turned off in your privacy settings. You can turn it back on in{" "}
              <Link href="/dashboard/settings" className="font-semibold underline">
                Settings
              </Link>
              .
            </p>
          )}
          <div className="flex gap-2">
            <Input
              aria-label="Message about medical report"
              placeholder="Ask about your medical report..."
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={handleKeyDown}
              className="h-11 flex-grow rounded-full px-5"
              disabled={isThinking || isLoadingData || !isSessionInitialized || aiConsentWithdrawn}
            />
            <Button
              aria-label="Send message"
              onClick={sendMessage}
              disabled={
                isThinking ||
                isLoadingData ||
                !input.trim() ||
                !isSessionInitialized ||
                aiConsentWithdrawn ||
                (!!pendingSend &&
                  !(
                    pendingSend.phase === "needs-manual-retry" &&
                    input.trim() === pendingSend.text.trim()
                  ))
              }
              className="h-11 w-11 shrink-0 rounded-full bg-brand-teal px-0"
            >
              {isThinking ? (
                <LoaderCircle className="w-4 h-4 animate-spin" />
              ) : (
                <Send className="w-4 h-4" />
              )}
            </Button>
          </div>
          <AiDisclaimer variant="chat" className="text-xs text-brand-muted" />
        </div>
      </div>
    </div>
  );
};

export default AIChatPage;
