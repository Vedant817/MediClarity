"use client";

// Operator console (Goal 7/7): aggregate counts only by default.
// Feedback messages are user-typed support content shown to the
// allowlisted operator; no clinical records are exposed here.
import { useCallback, useEffect, useState } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Shield } from "lucide-react";

type Overview = {
  counts: Record<string, number>;
  checkedAt: string;
};
type Feedback = {
  category: string;
  message: string;
  page?: string;
  createdAt: string;
};

export default function AdminPage() {
  const [overview, setOverview] = useState<Overview | null>(null);
  const [feedback, setFeedback] = useState<Feedback[]>([]);
  const [forbidden, setForbidden] = useState(false);
  const [failed, setFailed] = useState(false);
  const [feedbackFailed, setFeedbackFailed] = useState(false);

  const load = useCallback(async () => {
    setFailed(false);
    setFeedbackFailed(false);
    try {
      const [oRes, fRes] = await Promise.all([
        fetch("/api/admin/overview"),
        fetch("/api/admin/feedback"),
      ]);
      if (oRes.status === 403 || fRes.status === 403) {
        setForbidden(true);
        return;
      }
      if (!oRes.ok) {
        setFailed(true);
        return;
      }
      setOverview(await oRes.json());
      if (fRes.ok) setFeedback(((await fRes.json()).feedback ?? []) as Feedback[]);
      else setFeedbackFailed(true);
    } catch {
      setFailed(true);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <main className="flex-1 p-4 md:p-8">
      <header className="mb-6 border-l-4 border-brand-teal pl-5">
        <p className="font-mono text-xs uppercase tracking-[0.2em] text-brand-teal">
          Operator console
        </p>
        <h1 className="mt-2 text-3xl font-semibold">System overview</h1>
        <p className="mt-2 text-brand-muted">
          Aggregate counts only — no patient content is shown here.
        </p>
      </header>
      <div className="mx-auto max-w-4xl space-y-6">
        {forbidden ? (
          <Card>
            <CardContent className="p-5 text-sm text-brand-muted">
              This console is restricted to allowlisted operator accounts.
            </CardContent>
          </Card>
        ) : failed ? (
          <Card>
            <CardContent
              className="flex flex-wrap items-center gap-3 p-5 text-sm text-brand-muted"
              role="alert"
            >
              <span>
                We couldn&apos;t load the overview. Please check your connection and try again.
              </span>
              <Button variant="outline" size="sm" className="ml-auto" onClick={() => void load()}>
                Try again
              </Button>
            </CardContent>
          </Card>
        ) : overview ? (
          <>
            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2">
                  <Shield className="h-5 w-5 text-brand-teal" /> Counts (checked{" "}
                  {new Date(overview.checkedAt).toLocaleString()})
                </CardTitle>
              </CardHeader>
              <CardContent className="grid gap-3 sm:grid-cols-2">
                {Object.entries(overview.counts).map(([label, value]) => (
                  <div
                    key={label}
                    className="flex items-center justify-between rounded border border-brand-line px-4 py-3"
                  >
                    <span className="text-sm text-brand-muted">{label}</span>
                    <span className="font-semibold">{value}</span>
                  </div>
                ))}
              </CardContent>
            </Card>
            <Card>
              <CardHeader>
                <CardTitle>Recent feedback ({feedback.length})</CardTitle>
              </CardHeader>
              <CardContent className="space-y-3 text-sm">
                {feedbackFailed ? (
                  <p className="text-rose-700" role="alert">
                    Recent feedback could not be loaded.
                  </p>
                ) : feedback.length === 0 ? (
                  <p className="text-brand-muted">No feedback yet.</p>
                ) : (
                  feedback.map((item, i) => (
                    <div
                      key={`${item.createdAt}-${i}`}
                      className="rounded border border-brand-line p-3"
                    >
                      <p className="font-medium">
                        {item.category}
                        {item.page ? ` · ${item.page}` : ""}{" "}
                        <span className="font-normal text-brand-muted">
                          {new Date(item.createdAt).toLocaleString()}
                        </span>
                      </p>
                      <p className="mt-1 whitespace-pre-wrap text-brand-muted">{item.message}</p>
                    </div>
                  ))
                )}
              </CardContent>
            </Card>
          </>
        ) : (
          <p className="text-sm text-brand-muted">Loading…</p>
        )}
      </div>
    </main>
  );
}
