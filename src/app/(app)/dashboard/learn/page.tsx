"use client";

import { useEffect, useState } from "react";
import { BookOpen } from "lucide-react";
import AiDisclaimer from "@/components/AiDisclaimer";

type Card = { _id: string; title: string; summary: string; locale: string; createdAt: string };

export default function LearnPage() {
  const [cards, setCards] = useState<Card[]>([]);
  const [message, setMessage] = useState("Loading report topics…");
  useEffect(() => {
    fetch("/api/education")
      .then(async (response) => {
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || "Topics could not be loaded");
        setCards(data.cards);
        setMessage("");
      })
      .catch((error: Error) => setMessage(error.message));
  }, []);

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
        <p className="border border-brand-line bg-white p-8 text-center text-brand-muted">
          {message}
        </p>
      )}
      <section className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
        {cards.map((card) => (
          <article key={card._id} className="border border-brand-line bg-white p-5 shadow-sm">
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
