"use client";

import { useEffect, useState, type FormEvent } from "react";
import { Lock } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

type SharePinGateProps = {
  token: string;
  pinKind: "pin6" | "birth_year";
  lockedUntil?: string | null;
  expiresAt: string;
};

export default function SharePinGate({
  token,
  pinKind,
  lockedUntil,
  expiresAt,
}: SharePinGateProps) {
  const [passcode, setPasscode] = useState("");
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);

  const initiallyLocked = Boolean(
    lockedUntil && Number.isFinite(Date.parse(lockedUntil)) && Date.parse(lockedUntil) > Date.now(),
  );
  const [locked, setLocked] = useState(initiallyLocked);

  useEffect(() => {
    if (!locked || !lockedUntil) return;
    const ms = Date.parse(lockedUntil) - Date.now();
    if (!Number.isFinite(ms) || ms <= 0) {
      setLocked(false);
      return;
    }
    const timer = window.setTimeout(() => setLocked(false), Math.min(ms + 250, 2_147_483_647));
    return () => window.clearTimeout(timer);
  }, [locked, lockedUntil]);

  const isBirthYear = pinKind === "birth_year";
  const expectedLength = isBirthYear ? 4 : 6;
  const fieldLabel = isBirthYear ? "4-digit birth year" : "6-digit passcode";
  const helperText = isBirthYear
    ? "Enter the patient's 4-digit birth year to view this shared report."
    : "Enter the 6-digit passcode shared with you to view this shared report.";

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmed = passcode.trim();
    if (!new RegExp(`^[0-9]{${expectedLength}}$`).test(trimmed)) {
      setError(`Please enter ${isBirthYear ? "a 4-digit year" : "all 6 digits"}.`);
      return;
    }

    setSubmitting(true);
    setError("");
    try {
      const response = await fetch("/api/share/verify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token, passcode: trimmed }),
      });
      const payload = (await response.json().catch(() => null)) as {
        error?: string;
        remainingAttempts?: number;
      } | null;

      if (response.ok) {
        window.location.reload();
        return;
      }

      if (response.status === 423) {
        setLocked(true);
        setError(payload?.error || "Too many incorrect attempts. Please try again later.");
        return;
      }

      if (response.status === 429) {
        setError(payload?.error || "Too many attempts. Please wait a moment and try again.");
        return;
      }

      if (response.status === 401) {
        const remaining =
          typeof payload?.remainingAttempts === "number"
            ? ` (${payload.remainingAttempts} ${payload.remainingAttempts === 1 ? "attempt" : "attempts"} remaining)`
            : "";
        setError(`That passcode did not match${remaining}.`);
        return;
      }

      setError(payload?.error || "Unable to verify passcode right now.");
    } catch {
      setError("Network error while checking passcode. Please try again.");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <section
      aria-labelledby="share-gate-heading"
      className="border border-brand-line bg-card p-6 shadow-sm"
    >
      <div className="flex items-start gap-3">
        <div className="mt-0.5 rounded-md border border-brand-line bg-muted p-2 text-brand-teal">
          <Lock className="h-5 w-5" aria-hidden="true" />
        </div>
        <div className="flex-1">
          <p className="font-mono text-xs uppercase tracking-[0.2em] text-brand-teal">
            Protected shared record
          </p>
          <h1 id="share-gate-heading" className="mt-1 text-2xl font-semibold text-brand-pine">
            Passcode required
          </h1>
          <p className="mt-2 text-sm text-brand-muted">{helperText}</p>
          <p className="mt-1 text-xs text-brand-muted">
            Link available until {new Date(expiresAt).toLocaleDateString()}.
          </p>
        </div>
      </div>

      <form onSubmit={handleSubmit} className="mt-6 max-w-sm space-y-4" noValidate>
        <div className="space-y-2">
          <label htmlFor="share-passcode" className="block text-sm font-medium text-brand-pine">
            {fieldLabel}
          </label>
          <Input
            id="share-passcode"
            name="passcode"
            type="password"
            inputMode="numeric"
            autoComplete="one-time-code"
            maxLength={expectedLength}
            value={passcode}
            onChange={(event) => setPasscode(event.target.value.replace(/\D/g, ""))}
            disabled={submitting || locked}
            aria-describedby={
              error || locked ? "share-passcode-hint share-passcode-error" : "share-passcode-hint"
            }
            aria-invalid={Boolean(error)}
            placeholder={isBirthYear ? "YYYY" : "6 digits"}
            required
          />
          <p id="share-passcode-hint" className="text-xs text-brand-muted">
            Numbers only ({expectedLength} digits).
          </p>
        </div>

        {(error || locked) && (
          <p
            id="share-passcode-error"
            role="alert"
            aria-live="polite"
            className="text-sm font-medium text-rose-700"
          >
            {error || "Too many incorrect attempts. Please try again in 15 minutes."}
          </p>
        )}

        <Button type="submit" disabled={submitting || locked}>
          {submitting ? "Checking..." : "Unlock report"}
        </Button>
      </form>
    </section>
  );
}
