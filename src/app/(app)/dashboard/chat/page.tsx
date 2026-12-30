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

type Message = {
  role: "user" | "assistant";
  content: string;
  /** What the server grounded this answer in (no ids, no values). */
  sources?: Array<{ type: string; label: string; date?: string | null }>;
};

const ChatBubble = memo(function ChatBubble({ msg }: { msg: Message }) {
  return (
    <div
      className={clsx(
        "px-4 py-3 rounded-lg shadow-sm",
        msg.role === "user"
          ? "ml-auto max-w-md md:max-w-lg bg-brand-mint text-brand-pine whitespace-pre-wrap"
          : "mr-auto max-w-2xl lg:max-w-3xl w-full bg-brand-paper border border-brand-line text-brand-pine",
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

  const initializeSession = useCallback(
    async (reportSummary: string, reportOcr: string) => {
      if (!user) return;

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
        if (Array.isArray(data.messages)) {
          setMessages(
            data.messages.filter(
              (message: Message) => message.role === "user" || message.role === "assistant",
            ),
          );
        }
        setIsSessionInitialized(true);
      } catch (error) {
        console.error("Session initialization error:", error);
        setInitError("Could not start your chat session. Check your connection and try again.");
      } finally {
        setIsThinking(false);
      }
    },
    [user],
  );

  const fetchSummaryAndOcr = useCallback(async () => {
    if (!user) return;

    try {
      const res = await fetch("/api/chatbot/user-data");
      let reportSummary = "";
      let reportOcr = "";
      if (!res.ok) {
        if (res.status !== 404) {
          setInitError("Could not load your report context. Please try again.");
          return;
        }
      } else {
        const data = await res.json();
        reportSummary = data.summary || "";
        reportOcr = data.ocr || "";
      }
      await initializeSession(reportSummary, reportOcr);
    } catch {
      setInitError("Could not reach MediClarity chat. Check your connection and try again.");
    } finally {
      setIsLoadingData(false);
    }
  }, [user, initializeSession]);

  useEffect(() => {
    let didInit = false;
    if (user) {
      const storageKey = `mediclarity-records-chat-session:${user.id}`;
      const existingSessionId = window.localStorage.getItem(storageKey);
      sessionIdRef.current = existingSessionId || uuidv4();
      if (!existingSessionId) {
        window.localStorage.setItem(storageKey, sessionIdRef.current);
      }
      didInit = true;
      void fetchSummaryAndOcr();
    }

    return () => {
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
    setMessages([]);
    fetchSummaryAndOcr();
  }, [fetchSummaryAndOcr]);

  const sendMessage = async () => {
    if (!input.trim() || !user || isLoadingData || !isSessionInitialized || aiConsentWithdrawn)
      return;

    const userMessage: Message = { role: "user", content: input };
    const updatedMessages = [...messages, userMessage];
    setMessages(updatedMessages);
    setInput("");
    setIsThinking(true);

    try {
      const res = await fetch("/api/chatbot/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          sessionId: sessionIdRef.current,
          userMessage: input,
        }),
      });

      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        const serverReply =
          typeof data?.reply === "string" && data.reply.trim()
            ? data.reply
            : typeof data?.error === "string" && data.error.trim()
              ? data.error
              : "Something went wrong. Please try again.";
        setMessages((prev) => [...prev, { role: "assistant", content: serverReply }]);
        return;
      }

      const assistantMessage: Message = {
        role: "assistant",
        content: data.reply,
        sources: Array.isArray(data.sources) ? data.sources : [],
      };
      setMessages((prev) => [...prev, assistantMessage]);
    } catch (error) {
      console.error("Chat error:", error);
      setMessages((prev) => [
        ...prev,
        { role: "assistant", content: "❌ Something went wrong. Please try again." },
      ]);
    } finally {
      setIsThinking(false);
    }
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

  if (isLoadingData) {
    return (
      <div className="flex items-center justify-center h-screen w-full">
        <LoaderCircle className="w-8 h-8 animate-spin text-brand-teal" />
        <span className="ml-2">Loading your data...</span>
      </div>
    );
  }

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

            {messages.length === 0 && (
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
              <ChatBubble key={index} msg={msg} />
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
              className="flex-grow"
              disabled={isThinking || !isSessionInitialized || aiConsentWithdrawn}
            />
            <Button
              aria-label="Send message"
              onClick={sendMessage}
              disabled={isThinking || !input.trim() || !isSessionInitialized || aiConsentWithdrawn}
              className="bg-brand-teal"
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
