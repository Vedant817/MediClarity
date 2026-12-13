"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useClerk } from "@clerk/nextjs";
import { CreditCard, Crown, Globe, LogOut, Shield } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import BillingDetailsCard from "@/components/BillingDetailsCard";
import CreditsCard from "@/components/CreditsCard";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { VOICE_LANGUAGES, type PreferenceLocale } from "@/config/voice-languages";
import { applyTextSizePreference } from "@/components/theme-provider";

const languages = Object.fromEntries(
  VOICE_LANGUAGES.map((language) => [
    language.preference,
    `${language.label} · ${language.nativeLabel}`,
  ]),
) as Record<PreferenceLocale, string>;
const regions = {
  GLOBAL: "Global / source-lab defaults",
  IN: "India deployment profile",
  US: "United States deployment profile",
  EU: "European Union deployment profile",
  GCC: "GCC deployment profile",
} as const;
type Preferences = {
  locale: keyof typeof languages;
  regionProfile: keyof typeof regions;
  dateFormat: "YYYY-MM-DD" | "DD/MM/YYYY" | "MM/DD/YYYY";
  /** P6 T6.1: show the parked destinations in the sidebar. */
  labs: boolean;
  /** Suite 9: large-text (elderly/low-vision) scaling. */
  textSize: "standard" | "large";
  /** Goal 6/7 DPDP: auto-delete reports older than this (null = keep). */
  reportRetentionMonths: number | null;
};

type ConsentEntry = { kind: string; version: string; granted: boolean };

const CONSENT_LABELS: Record<string, { label: string; hint: string }> = {
  essential_processing: {
    label: "Essential processing",
    hint: "Account, uploads, reports and security logs needed to run MediClarity. Always on while your account exists.",
  },
  ai_processing: {
    label: "AI explanation",
    hint: "Sending report text to the configured AI provider (self-hosted by default) to explain your reports.",
  },
  analytics: {
    label: "Anonymous analytics",
    hint: "Usage events without health content, used to improve the product.",
  },
  marketing_email: {
    label: "Product email",
    hint: "Not yet used — we send no marketing email today. This switch is recorded for when we do.",
  },
};
const defaults: Preferences = {
  locale: "en",
  regionProfile: "GLOBAL",
  dateFormat: "YYYY-MM-DD",
  labs: false,
  textSize: "standard",
  reportRetentionMonths: null,
};

export default function SettingsPage() {
  const [preferences, setPreferences] = useState<Preferences>(defaults);
  const [status, setStatus] = useState("");
  const [signingOut, setSigningOut] = useState(false);
  const [consents, setConsents] = useState<ConsentEntry[]>([]);
  const [consentStatus, setConsentStatus] = useState("");
  const [deleteConfirm, setDeleteConfirm] = useState("");
  const [deleting, setDeleting] = useState(false);
  const [plan, setPlan] = useState<string | null>(null);
  const [quota, setQuota] = useState<{ used: number; limit: number | null } | null>(null);
  const { signOut } = useClerk();

  const [consentLoadFailed, setConsentLoadFailed] = useState(false);
  const [settingsLoadFailed, setSettingsLoadFailed] = useState(false);
  const loadSettings = useCallback(async () => {
    try {
      const response = await fetch("/api/settings");
      if (!response.ok) throw new Error("settings load failed");
      const data = await response.json();
      // Merge over defaults: legacy preference docs lack newer fields
      // (e.g. reportRetentionMonths) and must not blank their controls.
      if (data?.preferences) setPreferences({ ...defaults, ...data.preferences });
      setSettingsLoadFailed(false);
    } catch {
      // Never present unsaved defaults as the user's saved choices (QA2 M1).
      setSettingsLoadFailed(true);
    }
  }, []);
  useEffect(() => {
    void loadSettings();
  }, [loadSettings]);
  const loadConsents = useCallback(async () => {
    try {
      const response = await fetch("/api/account/consent");
      if (!response.ok) throw new Error("consent load failed");
      const data = await response.json();
      setConsents(data.consents ?? []);
      setConsentLoadFailed(false);
    } catch {
      // Never render unchecked defaults that look like withdrawn consent.
      setConsentLoadFailed(true);
    }
  }, []);
  useEffect(() => {
    void loadConsents();
  }, [loadConsents]);
  useEffect(() => {
    fetch("/api/user-data")
      .then((response) => (response.ok ? response.json() : null))
      .then((data) => {
        if (data?.plan) setPlan(String(data.plan));
        if (data?.reportQuota) setQuota(data.reportQuota);
      })
      .catch(() => null);
  }, []);

  async function save() {
    setStatus("Saving…");
    const response = await fetch("/api/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(preferences),
    });
    if (response.ok) applyTextSizePreference(preferences.textSize);
    setStatus(response.ok ? "Preferences saved" : "Preferences could not be saved");
  }

  async function setConsent(kind: string, granted: boolean) {
    setConsentStatus("Saving…");
    let response: Response;
    try {
      response = await fetch("/api/account/consent", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kind, granted }),
      });
    } catch {
      setConsentStatus("Consent could not be saved — check your connection and try again");
      return;
    }
    if (response.ok) {
      setConsents((prev) => {
        const rest = prev.filter((c) => c.kind !== kind);
        return [...rest, { kind, version: "2026-12-13.v1", granted }];
      });
      setConsentStatus(granted ? "Consent saved" : "Consent withdrawn");
    } else {
      setConsentStatus("Consent could not be saved — please try again");
    }
  }

  async function deleteAccount() {
    if (deleteConfirm !== "DELETE") return;
    setDeleting(true);
    const response = await fetch("/api/account", {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ confirm: "DELETE" }),
    });
    if (response.ok) {
      const data = await response.json().catch(() => ({}));
      const failures = Array.isArray(data.failures) ? data.failures : [];
      if (failures.length > 0 || data.accountDeleted === false) {
        setConsentStatus(
          "Your account sign-in was deleted, but some data could not be removed yet. Our operators have a record and will finish the deletion — please contact support if you need confirmation.",
        );
        setDeleting(false);
        setTimeout(() => void signOut({ redirectUrl: "/login" }), 4000);
        return;
      }
      void signOut({ redirectUrl: "/login" });
      return;
    }
    setDeleting(false);
    setConsentStatus(
      "Deletion could not complete. Retrying is safe — if it persists, contact support.",
    );
  }

  const [feedbackCategory, setFeedbackCategory] = useState<"bug" | "feedback" | "other">("bug");
  const [feedbackMessage, setFeedbackMessage] = useState("");
  const [feedbackPage, setFeedbackPage] = useState("");
  const [feedbackStatus, setFeedbackStatus] = useState("");
  const [sendingFeedback, setSendingFeedback] = useState(false);

  async function submitFeedback() {
    setSendingFeedback(true);
    setFeedbackStatus("Sending…");
    try {
      const response = await fetch("/api/feedback", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          category: feedbackCategory,
          message: feedbackMessage.trim(),
          page: feedbackPage.trim() || undefined,
        }),
      });
      if (response.ok) {
        setFeedbackMessage("");
        setFeedbackStatus("Thanks — we received your feedback.");
      } else if (response.status === 429) {
        setFeedbackStatus("Too many messages sent. Please wait a moment and try again.");
      } else {
        setFeedbackStatus("We couldn't send that. Please try again.");
      }
    } catch {
      setFeedbackStatus("We couldn't send that. Please check your connection and try again.");
    } finally {
      setSendingFeedback(false);
    }
  }

  async function manageBilling() {
    const response = await fetch("/api/billing/portal", { method: "POST" });
    const data = await response.json();
    if (response.ok) window.location.assign(data.url);
    else setStatus(data.error || "Billing portal is unavailable");
  }

  return (
    <main className="flex-1 p-4 md:p-8">
      <header className="mb-6 border-l-4 border-brand-teal pl-5">
        <p className="font-mono text-xs uppercase tracking-[0.2em] text-brand-teal">
          Account controls
        </p>
        <h1 className="mt-2 text-3xl font-semibold">Settings</h1>
      </header>
      <div className="mx-auto max-w-4xl space-y-6">
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Globe className="h-5 w-5 text-brand-teal" />
              Locale pack
            </CardTitle>
          </CardHeader>
          <CardContent className="grid gap-4 md:grid-cols-2">
            <label className="text-sm font-medium">
              Language
              <Select
                value={preferences.locale}
                onValueChange={(value) =>
                  setPreferences({ ...preferences, locale: value as Preferences["locale"] })
                }
              >
                <SelectTrigger className="mt-2 w-full" aria-label="Language">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {Object.entries(languages).map(([value, label]) => (
                    <SelectItem key={value} value={value}>
                      {label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </label>
            <label className="text-sm font-medium">
              Date display
              <Select
                value={preferences.dateFormat}
                onValueChange={(value) =>
                  setPreferences({ ...preferences, dateFormat: value as Preferences["dateFormat"] })
                }
              >
                <SelectTrigger className="mt-2 w-full" aria-label="Date display">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {["YYYY-MM-DD", "DD/MM/YYYY", "MM/DD/YYYY"].map((value) => (
                    <SelectItem key={value} value={value}>
                      {value}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </label>
            <label className="text-sm font-medium md:col-span-2">
              Deployment requirements profile
              <Select
                value={preferences.regionProfile}
                onValueChange={(value) =>
                  setPreferences({
                    ...preferences,
                    regionProfile: value as Preferences["regionProfile"],
                  })
                }
              >
                <SelectTrigger className="mt-2 w-full" aria-label="Deployment requirements profile">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {Object.entries(regions).map(([value, label]) => (
                    <SelectItem key={value} value={value}>
                      {label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </label>
            <label className="text-sm font-medium">
              Text size
              <Select
                value={preferences.textSize}
                onValueChange={(value) =>
                  setPreferences({ ...preferences, textSize: value as Preferences["textSize"] })
                }
              >
                <SelectTrigger className="mt-2 w-full" aria-label="Text size">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="standard">Standard</SelectItem>
                  <SelectItem value="large">Large (easier to read)</SelectItem>
                </SelectContent>
              </Select>
              <span className="mt-1 block font-normal text-brand-muted">
                Applies across MediClarity after saving. Large makes all text bigger.
              </span>
            </label>
            <label className="text-sm font-medium">
              Keep my reports for
              <Select
                value={
                  preferences.reportRetentionMonths === null
                    ? "keep"
                    : String(preferences.reportRetentionMonths)
                }
                onValueChange={(value) =>
                  setPreferences({
                    ...preferences,
                    reportRetentionMonths: value === "keep" ? null : Number(value),
                  })
                }
              >
                <SelectTrigger className="mt-2 w-full" aria-label="Report retention">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="keep">Keep until I delete them</SelectItem>
                  <SelectItem value="3">3 months</SelectItem>
                  <SelectItem value="6">6 months</SelectItem>
                  <SelectItem value="12">12 months</SelectItem>
                  <SelectItem value="24">24 months</SelectItem>
                </SelectContent>
              </Select>
              <span className="mt-1 block font-normal text-brand-muted">
                {preferences.reportRetentionMonths === null
                  ? "Reports are kept until you delete them or erase your account. Choosing a period above starts automatic deletion of older reports."
                  : "Older reports (and their files) are permanently deleted by the daily retention sweep. This cannot be undone — export first if you need a copy."}
              </span>
            </label>
            <label className="flex items-start gap-3 text-sm font-medium md:col-span-2">
              <input
                type="checkbox"
                checked={preferences.labs}
                onChange={(event) => setPreferences({ ...preferences, labs: event.target.checked })}
                className="mt-1 h-4 w-4 accent-teal-700"
              />
              <span>
                Labs features
                <span className="mt-1 block font-normal text-brand-muted">
                  Show voice, 3D Explain, care direction and appointments in the sidebar. Their
                  pages stay reachable by URL either way.
                </span>
              </span>
            </label>
            {settingsLoadFailed ? (
              <div
                className="rounded-md border border-brand-line bg-card p-3 text-brand-muted md:col-span-2"
                role="alert"
              >
                <p>
                  We couldn&apos;t load your saved settings. The values shown are defaults — saving
                  now could overwrite your saved choices.
                </p>
                <Button
                  variant="outline"
                  size="sm"
                  className="mt-2"
                  onClick={() => void loadSettings()}
                >
                  Try again
                </Button>
              </div>
            ) : null}
            <div className="flex items-center gap-3 md:col-span-2">
              <Button
                onClick={save}
                disabled={settingsLoadFailed}
                className="bg-brand-teal hover:bg-brand-teal-deep"
              >
                Save preferences
              </Button>
              <span className="text-sm text-brand-muted" aria-live="polite">
                {status}
              </span>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Shield className="h-5 w-5 text-brand-teal" />
              Privacy &amp; your data
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-5 text-sm">
            {consentLoadFailed ? (
              <div
                className="rounded-md border border-brand-line bg-card p-3 text-brand-muted"
                role="alert"
              >
                <p>
                  We couldn&apos;t load your privacy choices. The toggles below may not show your
                  saved choices.
                </p>
                <Button
                  variant="outline"
                  size="sm"
                  className="mt-2"
                  onClick={() => void loadConsents()}
                >
                  Try again
                </Button>
              </div>
            ) : null}
            <div className="space-y-3">
              {Object.entries(CONSENT_LABELS).map(([kind, meta]) => {
                const entry = consents.find((c) => c.kind === kind);
                const locked = kind === "essential_processing";
                return (
                  <label key={kind} className="flex items-start gap-3 font-medium">
                    <input
                      type="checkbox"
                      checked={locked ? true : (entry?.granted ?? true)}
                      disabled={locked}
                      onChange={(event) => void setConsent(kind, event.target.checked)}
                      className="mt-1 h-4 w-4 accent-teal-700"
                      aria-label={meta.label}
                    />
                    <span>
                      {meta.label}
                      <span className="mt-1 block font-normal text-brand-muted">
                        {meta.hint}
                        {entry
                          ? ` Current policy version: ${entry.version}.`
                          : locked
                            ? ""
                            : " Currently on by default — turn off to withdraw."}
                      </span>
                    </span>
                  </label>
                );
              })}
              <p className="text-brand-muted" aria-live="polite">
                {consentStatus}
              </p>
            </div>
            <div className="border-t border-brand-line pt-4">
              <p className="font-medium">Download your data (JSON)</p>
              <p className="mt-1 text-brand-muted">
                A single JSON file with your reports (up to 1,000 per export), results, corrections,
                conversations, medications, billing profile, invoices, credits, settings, consents
                and access-log entries. API-key hashes, share-token hashes and provider customer ids
                are never exported.
              </p>
              <Button
                variant="outline"
                className="mt-3"
                onClick={() => window.location.assign("/api/account/export")}
              >
                Download my data (JSON)
              </Button>
            </div>
            <div className="border-t border-rose-200 pt-4">
              <p className="font-medium text-rose-700">Delete your account permanently</p>
              <p className="mt-1 text-brand-muted">
                Deletes your sign-in, every report file, results, conversations, billing profile,
                invoices and settings, and cancels any paid subscription. This cannot be undone.
                Type DELETE to confirm.
              </p>
              <div className="mt-3 flex flex-wrap items-center gap-3">
                <input
                  value={deleteConfirm}
                  onChange={(event) => setDeleteConfirm(event.target.value)}
                  placeholder="DELETE"
                  aria-label="Type DELETE to confirm account deletion"
                  className="w-40 rounded border border-input bg-transparent px-3 py-2"
                />
                <Button
                  onClick={() => void deleteAccount()}
                  disabled={deleteConfirm !== "DELETE" || deleting}
                  className="bg-rose-600 font-semibold text-white hover:bg-rose-700"
                >
                  {deleting ? "Deleting…" : "Delete my account"}
                </Button>
              </div>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Shield className="h-5 w-5 text-brand-teal" />
              Deployment and compliance boundary
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-3 text-sm leading-6 text-brand-muted">
            <p>
              Profiles record customer requirements; they do not certify compliance. The current
              hosted product provides authenticated access, expiring shares, and access logs.
            </p>
            <p>
              Data residency, DPDP/GDPR operating processes, a US HIPAA BAA, and private-VPC/on-prem
              deployment require separate infrastructure and contracts before they can be claimed.
            </p>
          </CardContent>
        </Card>

        <BillingDetailsCard />

        <CreditsCard />

        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Crown className="h-5 w-5 text-brand-teal" />
              Current plan
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-2 text-sm text-brand-muted">
            <p>
              You are on the <strong className="capitalize text-brand-pine">{plan ?? "…"}</strong>{" "}
              plan
              {quota && quota.limit !== null ? (
                <>
                  {" "}
                  · {quota.used} of {quota.limit} report uploads used this month
                </>
              ) : null}
              .
            </p>
            {plan && plan !== "free" ? (
              <p>
                Manage payment methods, invoices, and cancellation from the billing portal, or
                compare plans.
              </p>
            ) : (
              <p>
                Free includes 3 report uploads a month. Pro and Lab unlock trends, sharing,
                medications, and care direction.
              </p>
            )}
            <div className="flex flex-wrap gap-3 pt-1">
              <Button asChild className="bg-brand-teal hover:bg-brand-teal-deep">
                <Link href="/pricing">Compare plans</Link>
              </Button>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <CreditCard className="h-5 w-5 text-brand-teal" />
              Billing
            </CardTitle>
          </CardHeader>
          <CardContent>
            <p className="mb-4 text-sm text-brand-muted">
              Manage payment methods, invoices, and subscription cancellation from the billing
              portal.
            </p>
            <Button variant="outline" onClick={manageBilling}>
              Manage billing
            </Button>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Send feedback or report a bug</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3 text-sm">
            <p className="text-brand-muted">
              Please don&apos;t include lab values or health details in your message — we only need
              to know what went wrong.
            </p>
            <div className="grid gap-3 sm:grid-cols-[180px_1fr]">
              <Select
                value={feedbackCategory}
                onValueChange={(value) => setFeedbackCategory(value as typeof feedbackCategory)}
              >
                <SelectTrigger aria-label="Feedback type">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="bug">Something is broken</SelectItem>
                  <SelectItem value="feedback">Feedback</SelectItem>
                  <SelectItem value="other">Other</SelectItem>
                </SelectContent>
              </Select>
              <Input
                value={feedbackPage}
                onChange={(event) => setFeedbackPage(event.target.value)}
                placeholder="Page where it happened (optional)"
                aria-label="Page where it happened"
              />
            </div>
            <textarea
              value={feedbackMessage}
              onChange={(event) => setFeedbackMessage(event.target.value)}
              placeholder="What happened? What did you expect?"
              aria-label="Your message"
              rows={4}
              className="w-full rounded border border-input bg-transparent px-3 py-2"
            />
            <div className="flex items-center gap-3">
              <Button
                onClick={() => void submitFeedback()}
                disabled={feedbackMessage.trim().length < 10 || sendingFeedback}
                className="bg-brand-teal hover:bg-brand-teal-deep"
              >
                {sendingFeedback ? "Sending…" : "Send feedback"}
              </Button>
              <span className="text-brand-muted" aria-live="polite">
                {feedbackStatus}
              </span>
            </div>
          </CardContent>
        </Card>

        <Card className="border-rose-200">
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-rose-700">
              <LogOut className="h-5 w-5" />
              Sign out
            </CardTitle>
          </CardHeader>
          <CardContent>
            <p className="mb-4 text-sm text-brand-muted">
              End this signed-in session on this device.
            </p>
            <Button
              onClick={() => {
                setSigningOut(true);
                void signOut({ redirectUrl: "/login" });
              }}
              disabled={signingOut}
              className="bg-rose-600 font-semibold text-white hover:bg-rose-700"
            >
              <LogOut className="mr-2 h-4 w-4" aria-hidden="true" />
              {signingOut ? "Signing out…" : "Log out"}
            </Button>
          </CardContent>
        </Card>
      </div>
    </main>
  );
}
