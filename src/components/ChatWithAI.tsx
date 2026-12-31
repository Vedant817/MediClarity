"use client";
import Link from "next/link";
import { useState, useRef, useEffect, useCallback } from "react";
import AiDisclaimer from "@/components/AiDisclaimer";
import Markdown from "@/components/Markdown";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { v4 as uuidv4 } from "uuid";

type Props = {
  summary: string;
  ocr: string | undefined;
};

type ChatMessage = { role: "user" | "assistant"; content: string };

async function computeFingerprint(raw: string): Promise<string> {
  if (typeof window !== "undefined" && window.crypto?.subtle) {
    const content = new TextEncoder().encode(raw);
    const digest = await window.crypto.subtle.digest("SHA-256", content);
    return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join(
      "",
    );
  }
  // Simple FNV-1a fallback for non-HTTPS LAN dev contexts without crypto.subtle.
  let hash = 2166136261;
  for (let i = 0; i < raw.length; i += 1) {
    hash ^= raw.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

export default function ChatWithAI({ summary, ocr }: Props) {
  const [chatHistory, setChatHistory] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState("");
  const [loading, setLoading] = useState(false);
  const [sessionReady, setSessionReady] = useState(false);
  const [error, setError] = useState<{ message: string; code?: string; status?: number } | null>(
    null,
  );
  const sessionIdRef = useRef<string>("");

  const loadHistory = useCallback(async () => {
    setSessionReady(false);
    setError(null);
    try {
      const fingerprint = await computeFingerprint(`${summary}\n${ocr ?? ""}`);
      const storageKey = `mediclarity-report-chat-${fingerprint}`;
      const existingSessionId = window.localStorage.getItem(storageKey);
      sessionIdRef.current = existingSessionId || uuidv4();
      if (!existingSessionId) {
        window.localStorage.setItem(storageKey, sessionIdRef.current);
      }

      const response = await fetch(
        `/api/chat?sessionId=${encodeURIComponent(sessionIdRef.current)}`,
      );
      if (!response.ok) {
        setError({ message: "Could not load chat history. You can still retry below." });
        return;
      }
      const data = await response.json().catch(() => ({ messages: [] }));
      const persistedMessages = Array.isArray(data.messages)
        ? data.messages.filter(
            (message: { role?: string; content?: string }) =>
              (message.role === "user" || message.role === "assistant") &&
              typeof message.content === "string",
          )
        : [];
      setChatHistory(persistedMessages);
      setSessionReady(true);
    } catch {
      setError({ message: "Could not reach report chat. Check your connection and retry." });
    }
  }, [summary, ocr]);

  useEffect(() => {
    void loadHistory();
  }, [loadHistory]);

  const sendMessage = async () => {
    const trimmed = input.trim();
    if (!trimmed || !sessionReady || loading) return;

    const priorHistory = chatHistory;
    const newHistory: ChatMessage[] = [...priorHistory, { role: "user", content: trimmed }];
    setChatHistory(newHistory);
    setInput("");
    setError(null);
    setLoading(true);

    try {
      const res = await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          sessionId: sessionIdRef.current,
          summary,
          ocr: ocr ?? "",
          messages: newHistory,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        reply?: string;
        error?: string;
        code?: string;
      };
      if (!res.ok || typeof data.reply !== "string") {
        setChatHistory(priorHistory);
        setInput(trimmed);
        setError({
          message: data.error || "Could not send your message. Please try again.",
          code: data.code,
          status: res.status,
        });
      } else {
        setChatHistory([...newHistory, { role: "assistant", content: data.reply }]);
      }
    } catch {
      setChatHistory(priorHistory);
      setInput(trimmed);
      setError({ message: "Network error. Check your connection and try again." });
    } finally {
      setLoading(false);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter" && !loading && input.trim()) {
      e.preventDefault();
      void sendMessage();
    }
  };

  return (
    <div className="mt-4 rounded-md border border-brand-line bg-card p-4">
      <h2 className="mb-2 text-lg font-bold">Ask about your report</h2>
      <div className="h-64 space-y-3 overflow-y-auto rounded border border-brand-line bg-brand-paper p-2">
        {chatHistory.length === 0 && (
          <p className="p-2 text-xs text-brand-muted">
            Ask a question about this report summary or printed values.
          </p>
        )}
        {chatHistory.map((msg, idx) => (
          <div key={idx} className={`text-sm ${msg.role === "user" ? "text-right" : "text-left"}`}>
            <div
              className={`inline-block max-w-[90%] rounded-lg p-2 text-left ${
                msg.role === "user"
                  ? "bg-primary text-primary-foreground"
                  : "border border-brand-line bg-card text-brand-pine"
              }`}
            >
              <Markdown>{msg.content}</Markdown>
            </div>
          </div>
        ))}
      </div>
      {error && (
        <div
          className="mt-3 flex flex-wrap items-center gap-2 rounded-md border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800"
          role="alert"
        >
          <span className="flex-1">{error.message}</span>
          {!sessionReady && (
            <button
              type="button"
              onClick={() => void loadHistory()}
              className="font-semibold underline"
            >
              Retry
            </button>
          )}
          {(error.code === "AI_CONSENT_WITHDRAWN" || error.status === 403) && (
            <Link href="/dashboard/settings" className="font-semibold underline">
              Privacy settings
            </Link>
          )}
          {error.status === 429 && error.code === "VOICE_QUOTA_EXCEEDED" && (
            <Link href="/pricing" className="font-semibold underline">
              View plans
            </Link>
          )}
        </div>
      )}
      <div className="mt-4 flex gap-2">
        <Input
          aria-label="Question about report summary"
          value={input}
          maxLength={2_000}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={handleKeyDown}
          placeholder="Ask a question about your summary..."
        />
        <Button
          onClick={() => void sendMessage()}
          disabled={loading || !sessionReady || !input.trim()}
          className="bg-primary text-primary-foreground hover:bg-primary/90"
        >
          {loading ? "Sending..." : "Send"}
        </Button>
      </div>
      <AiDisclaimer variant="chat" className="mt-3" />
    </div>
  );
}
