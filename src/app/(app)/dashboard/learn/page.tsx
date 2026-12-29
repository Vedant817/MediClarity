"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { BookOpen } from "lucide-react";
import { Button } from "@/components/ui/button";
import AiDisclaimer from "@/components/AiDisclaimer";

type Card = { _id: string; title: string; summary: string; locale: string; createdAt: string };

export default function LearnPage() {
  const [cards, setCards] = useState<Card[]>([]);
  const [message, setMessage] = useState("Loading report topics…");
  const [upgradeRequired, setUpgradeRequired] = useState(false);
  const [failed, setFailed] = useState(false);

  const load = useCallback(async (signal?: AbortSignal) => {
    setMessage("Loading report topics…");
    setUpgradeRequired(false);
    setFailed(false);
    let isUpgrade = false;
    try {
      const response = await fetch("/api/education", { signal });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        if (response.status === 402) {
          isUpgrade = true;
          setUpgradeRequired(true);
        } else {
          setFailed(true);
        }
        throw new Error(data.error || "Topics could not be loaded");
      }
      const loaded = Array.isArray(data.cards) ? data.cards : [];
      setCards(loaded);
      setMessage(
        loaded.length === 0
          ? "No topics yet — they appear after a report with an out-of-range result is processed."
          : "",
      );
    } catch (error) {
      if ((error as { name?: string })?.name === "AbortError") return;
      if (!isUpgrade) setFailed(true);
      setMessage(
        error instanceof Error && error.message
          ? error.message
          : "Topics could not be loaded. Check your connection.",
      );
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  return (
    <main className="mx-auto max-w-5xl space-y-6 p-4 md:p-8">
      <header className="border-l-4 border-brand-teal pl-5">
        <p className="font-mono text-xs uppercase tracking-[0.2em] text-brand-teal">
          From your reports
        </p>
        <h1 className="mt-2 text-3xl font-semibold">Topics to understand before your visit</h1>
        <p className="mt-2 text-brand-muted">
          Short, general explanations linked to findings present in your reports.
        </p>
      </header>
      {message && (
        <div className="border border-brand-line bg-card p-8 text-center text-brand-muted">
          <p>{message}</p>
          {upgradeRequired ? (
            <Link
              href="/pricing"
              className="mt-3 inline-block font-semibold text-brand-teal underline"
            >
              Compare plans
            </Link>
          ) : failed ? (
            <Button variant="outline" size="sm" className="mt-3" onClick={() => void load()}>
              Try again
            </Button>
          ) : null}
        </div>
      )}
      <section className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
        {cards.map((card) => (
          <article key={card._id} className="border border-brand-line bg-card p-5 shadow-sm">
            <BookOpen className="h-5 w-5 text-brand-teal" />
            <h2 className="mt-6 text-lg font-semibold">{card.title}</h2>
            <p className="mt-3 text-sm leading-6 text-brand-muted">{card.summary}</p>
            <p className="mt-5 font-mono text-[10px] uppercase text-brand-muted">
              {card.locale} · report-linked
            </p>
          </article>
        ))}
      </section>
      <AiDisclaimer variant="learn" className="text-xs text-brand-muted" />
    </main>
  );
}
