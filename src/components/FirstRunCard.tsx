"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { Compass } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { goalById, ONBOARDING_GOALS, type OnboardingGoalId } from "@/lib/onboarding";

/**
 * P6 T6.10: shown on the dashboard until the first report exists. The goal
 * only changes the framing of the same next step (upload); it is stored on the
 * user's preferences and emitted as an allowlisted analytics event.
 */
export default function FirstRunCard() {
  const [goal, setGoal] = useState<OnboardingGoalId | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    fetch("/api/onboarding")
      .then((response) => (response.ok ? response.json() : null))
      .then((data) => {
        if (data?.goal) setGoal(data.goal);
      })
      .catch(() => null);
  }, []);

  async function choose(id: OnboardingGoalId) {
    setGoal(id);
    setFailed(false);
    const response = await fetch("/api/onboarding", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ goal: id }),
    }).catch(() => null);
    if (!response?.ok) setFailed(true);
  }

  const selected = goalById(goal);

  return (
    <Card className="border-brand-teal/30">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Compass className="h-5 w-5 text-brand-teal" />
          Start here
        </CardTitle>
        <CardDescription>
          What brings you to MediClarity? This only changes what we show first - it is not medical
          advice.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="grid gap-2 md:grid-cols-3">
          {ONBOARDING_GOALS.map((item) => (
            <button
              key={item.id}
              type="button"
              aria-pressed={goal === item.id}
              onClick={() => void choose(item.id)}
              className={`rounded-lg border p-3 text-left text-sm ${
                goal === item.id
                  ? "border-brand-teal bg-brand-mint"
                  : "border-brand-line bg-white hover:bg-brand-paper"
              }`}
            >
              <span className="block font-medium text-brand-pine">{item.label}</span>
              <span className="mt-1 block text-xs text-brand-muted">{item.description}</span>
            </button>
          ))}
        </div>
        {failed && (
          <p className="text-xs text-rose-700" role="alert">
            Your choice could not be saved, but you can still continue.
          </p>
        )}
        {selected && (
          <div className="rounded-lg border bg-brand-paper p-4">
            <p className="font-medium text-brand-pine">{selected.nextTitle}</p>
            <p className="mt-1 text-sm text-brand-muted">{selected.nextBody}</p>
            <div className="mt-3 flex flex-wrap gap-2">
              <Button asChild className="bg-brand-teal hover:bg-brand-teal-deep">
                <Link href="/dashboard/upload">{selected.action}</Link>
              </Button>
              <Button asChild variant="outline">
                <Link href="/dashboard/sample">See a sample report</Link>
              </Button>
            </div>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
