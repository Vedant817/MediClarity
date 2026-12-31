"use client";

import { Suspense, useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { signOutAction } from "@/actions/sign-out";
import { CreditCard, Crown, Globe, LogOut, Shield } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import BillingDetailsCard from "@/components/BillingDetailsCard";
import CreditsCard from "@/components/CreditsCard";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { VOICE_LANGUAGES, type PreferenceLocale } from "@/config/voice-languages";
import {
  applyTextSizePreference,
  applyThemePreference,
  readThemePreference,
  type ThemeMode,
} from "@/components/theme-provider";
import { useSessionIdentity } from "@/components/SessionIdentity";
import { consentRows } from "@/lib/consent-display";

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
  /** D03: idle-lock this device after 2 minutes without input. */
  privacyMode: boolean;
};

type ConsentEntry = { kind: string; version: string; granted: boolean };

const defaults: Preferences = {
  locale: "en",
  regionProfile: "GLOBAL",
  dateFormat: "YYYY-MM-DD",
  labs: false,
  privacyMode: false,
  textSize: "standard",
  reportRetentionMonths: null,
};

function ActivityCard() {
  const [events, setEvents] = useState<
    Array<{ seq: number; action: string; resourceType: string | null; createdAt: string | null }>
  >([]);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    void fetch("/api/account/activity?limit=20", { signal: controller.signal })
      .then((response) => (response.ok ? response.json() : null))
      .then((data) => {
        if (Array.isArray(data?.events)) setEvents(data.events);
        else setFailed(true);
      })
      .catch(() => setFailed(true));
    return () => controller.abort();
  }, []);
  return (
    <Card>
      <CardHeader>
        <CardTitle>Recent activity on your account</CardTitle>
        <CardDescription>
          Security-relevant events from your audit trail: shares, exports, corrections, sign-ins
          recorded by the app, and deletions.
        </CardDescription>
      </CardHeader>
      <CardContent>
        {failed ? (
          <p className="text-sm text-brand-muted">Could not load your activity. Please retry.</p>
        ) : events.length === 0 ? (
          <p className="text-sm text-brand-muted">No recorded activity yet.</p>
        ) : (
          <ul className="divide-y text-sm">
            {events.map((e) => (
              <li key={e.seq} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2">
                <span className="font-medium capitalize">{e.action.replaceAll("_", " ")}</span>
                {e.resourceType && <span className="text-brand-muted">{e.resourceType}</span>}
                <span className="ml-auto text-xs text-brand-muted">
                  {e.createdAt
                    ? new Date(e.createdAt).toLocaleString(undefined, {
                        day: "numeric",
                        month: "short",
                        hour: "2-digit",
                        minute: "2-digit",
                      })
                    : ""}
                </span>
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}

export default function SettingsPage() {
  // Server-derived identity (ADR-0028 mirrors Clerk's user shape); used only
  // to key the device-local voice-turn storage cleared on sign-out below.
  const { user } = useSessionIdentity();
  const [preferences, setPreferences] = useState<Preferences>(defaults);
  const [status, setStatus] = useState("");
  const [signingOut, setSigningOut] = useState(false);
  const [signOutError, setSignOutError] = useState("");
  const [consents, setConsents] = useState<ConsentEntry[]>([]);
  const [consentStatus, setConsentStatus] = useState("");
  const [deleteConfirm, setDeleteConfirm] = useState("");
  const [deleting, setDeleting] = useState(false);
  const [plan, setPlan] = useState<string | null>(null);
  const [quota, setQuota] = useState<{ used: number; limit: number | null } | null>(null);

  const [consentLoadFailed, setConsentLoadFailed] = useState(false);
  // Until the first consent load settles, the switches must not render at
  // all: consentRows defaults missing records to granted, so painting them
  // early shows a withdrawn AI consent as ON during the fetch (W23).
  const [consentsLoaded, setConsentsLoaded] = useState(false);
  const [settingsLoadFailed, setSettingsLoadFailed] = useState(false);
  const loadSettings = useCallback(async () => {
    try {
      const response = await fetch("/api/settings");
      if (!response.ok) throw new Error("settings load failed");
      const data = await response.json();
      // Merge over defaults: legacy preference docs lack newer fields
      // (e.g. reportRetentionMonths) and must not blank their controls.
      if (data?.preferences) {
        setPreferences({ ...defaults, ...data.preferences });
        setSavedRetentionMonths(data.preferences.reportRetentionMonths ?? null);
      }
      setSettingsLoadFailed(false);
    } catch {
      // Never present unsaved defaults as the user's saved choices (QA2 M1).
      setSettingsLoadFailed(true);
    }
  }, []);
  useEffect(() => {
    void loadSettings();
  }, [loadSettings]);

  // D02: preview exactly what the currently selected retention period
  // would delete (same definition as the sweep) before saving a change.
  useEffect(() => {
    const months = preferences.reportRetentionMonths;
    setRetentionConfirmed(false);
    if (months === null) {
      setRetentionPreview(null);
      return;
    }
    const controller = new AbortController();
    void fetch(`/api/reports/retention-preview?months=${months}`, { signal: controller.signal })
      .then((response) => (response.ok ? response.json() : null))
      .then((data) => {
        if (data) setRetentionPreview(data);
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, [preferences.reportRetentionMonths]);
  const loadConsents = useCallback(async () => {
    try {
      const response = await fetch("/api/account/consent");
      if (!response.ok) throw new Error("consent load failed");
      const data = await response.json();
      setConsents(data.consents ?? []);
      setConsentLoadFailed(false);
      setConsentsLoaded(true);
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

  const router = useRouter();
  const deleteTimerRef = useRef<number | null>(null);
  const [exportStatus, setExportStatus] = useState("");
  const [exporting, setExporting] = useState(false);
  const [deleteStatus, setDeleteStatus] = useState("");
  const [billingStatus, setBillingStatus] = useState("");
  const [savingPrefs, setSavingPrefs] = useState(false);
  const [savedRetentionMonths, setSavedRetentionMonths] = useState<number | null>(null);
  const [retentionPreview, setRetentionPreview] = useState<{
    months: number | null;
    total: number;
    upcoming: Array<{ id: string; reportDate: string | null; createdAt: string; basis: string }>;
  } | null>(null);
  const [retentionConfirmed, setRetentionConfirmed] = useState(false);
  // Device-local appearance (not synced): applied immediately on change.
  const [themeMode, setThemeMode] = useState<ThemeMode>("system");
  useEffect(() => {
    setThemeMode(readThemePreference());
  }, []);

  useEffect(
    () => () => {
      if (deleteTimerRef.current !== null) window.clearTimeout(deleteTimerRef.current);
    },
    [],
  );

  // Device-local only: voice/live-camera turns are kept in this browser's
  // localStorage keyed by user id and must not survive sign-out on a shared
  // device. Cleared before every sign-out exit from this page.
  function clearStoredVoiceTurns() {
    if (!user?.id) return;
    try {
      window.localStorage.removeItem(`mediclarity-voice-turns:${user.id}`);
      window.localStorage.removeItem(`mediclarity-live-turns:${user.id}`);
      window.localStorage.removeItem(`mediclarity-voice-session:${user.id}`);
      window.sessionStorage.removeItem(`mediclarity-voice-session:${user.id}`);
    } catch {
      /* storage unavailable; sign-out still proceeds */
    }
  }

  async function handleSignOut() {
    clearStoredVoiceTurns();
    setSignOutError("");
    // The server action ends in a redirect; if it never settles (slow
    // network, hung revoke) the button must not spin forever — after a
    // grace window, say so and let the user retry (W27). A redirect
    // rejection from Next is NOT a timeout: only our own flag counts.
    let timedOut = false;
    try {
      await Promise.race([
        signOutAction(),
        new Promise<void>((resolve) => {
          window.setTimeout(() => {
            timedOut = true;
            resolve();
          }, 10_000);
        }),
      ]);
    } catch {
      // Redirect in flight (or action failed): navigation/error handling
      // belongs to the router; only the timeout flag surfaces copy below.
    }
    if (timedOut) {
      setSigningOut(false);
      setSignOutError("Sign-out is taking longer than usual. Check your connection and try again.");
    }
  }

  async function save() {
    setSavingPrefs(true);
    setStatus("Saving…");
    try {
      const response = await fetch("/api/settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(preferences),
      });
      if (response.ok) {
        applyTextSizePreference(preferences.textSize);
        // Refresh server layout so sidebarLabs toggle updates immediately.
        router.refresh();
      }
      setStatus(response.ok ? "Preferences saved" : "Preferences could not be saved");
    } catch {
      setStatus("Preferences could not be saved — check your connection and try again");
    } finally {
      setSavingPrefs(false);
    }
  }

  async function downloadExport() {
    setExporting(true);
    setExportStatus("");
    try {
      const response = await fetch("/api/account/export");
      if (!response.ok) {
        const data = (await response.json().catch(() => ({}))) as { error?: string };
        setExportStatus(data.error || "Could not prepare export. Please try again.");
        return;
      }
      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = "mediclarity-export.json";
      a.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
      setExportStatus("Download started.");
    } catch {
      setExportStatus("Could not reach the server. Check your connection and try again.");
    } finally {
      setExporting(false);
    }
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
      const data = (await response.json().catch(() => ({}))) as {
        consent?: { version?: string };
        version?: string;
      };
      const version = data.consent?.version ?? data.version ?? "2026-12-13.v1";
      setConsents((prev) => {
        const rest = prev.filter((c) => c.kind !== kind);
        return [...rest, { kind, version, granted }];
      });
      setConsentStatus(granted ? "Consent saved" : "Consent withdrawn");
    } else {
      setConsentStatus("Consent could not be saved — please try again");
    }
  }

  async function deleteAccount() {
    if (deleteConfirm !== "DELETE") return;
    setDeleting(true);
    setDeleteStatus("");
    try {
      const response = await fetch("/api/account", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ confirm: "DELETE" }),
      });
      if (response.ok) {
        const data = await response.json().catch(() => ({}));
        const failures = Array.isArray(data.failures) ? data.failures : [];
        if (failures.length > 0 || data.accountDeleted === false) {
          setDeleteStatus(
            "Your account sign-in was deleted, but some data could not be removed yet. Our operators have a record and will finish the deletion — please contact support if you need confirmation.",
          );
          setDeleting(false);
          deleteTimerRef.current = window.setTimeout(() => handleSignOut(), 4000);
          return;
        }
        handleSignOut();
        return;
      }
      setDeleting(false);
      setDeleteStatus(
        "Deletion could not complete. Retrying is safe — if it persists, contact support.",
      );
    } catch {
      setDeleting(false);
      setDeleteStatus("Could not reach the server. Check your connection and try again.");
    }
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
    setBillingStatus("");
    try {
      const response = await fetch("/api/billing/portal", { method: "POST" });
      const data = await response.json().catch(() => ({}));
      if (response.ok && typeof data.url === "string") window.location.assign(data.url);
      else setBillingStatus(data.error || "Billing portal is unavailable");
    } catch {
      setBillingStatus("Could not reach the billing portal. Check your connection and try again.");
    }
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
              <NativeSelect
                value={preferences.locale}
                onValueChange={(value) =>
                  setPreferences({ ...preferences, locale: value as Preferences["locale"] })
                }
                ariaLabel="Language"
                className="mt-2 w-full"
                options={Object.entries(languages).map(([value, label]) => ({ value, label }))}
              />
            </label>
            <label className="text-sm font-medium">
              Date display
              <NativeSelect
                value={preferences.dateFormat}
                onValueChange={(value) =>
                  setPreferences({ ...preferences, dateFormat: value as Preferences["dateFormat"] })
                }
                ariaLabel="Date display"
                className="mt-2 w-full"
                options={["YYYY-MM-DD", "DD/MM/YYYY", "MM/DD/YYYY"].map((value) => ({
                  value,
                  label: value,
                }))}
              />
            </label>
            <label className="text-sm font-medium md:col-span-2">
              Deployment requirements profile
              <NativeSelect
                value={preferences.regionProfile}
                onValueChange={(value) =>
                  setPreferences({
                    ...preferences,
                    regionProfile: value as Preferences["regionProfile"],
                  })
                }
                ariaLabel="Deployment requirements profile"
                className="mt-2 w-full"
                options={Object.entries(regions).map(([value, label]) => ({ value, label }))}
              />
            </label>
            <label className="text-sm font-medium">
              Text size
              <NativeSelect
                value={preferences.textSize}
                onValueChange={(value) =>
                  setPreferences({ ...preferences, textSize: value as Preferences["textSize"] })
                }
                ariaLabel="Text size"
                className="mt-2 w-full"
                options={[
                  { value: "standard", label: "Standard" },
                  { value: "large", label: "Large (easier to read)" },
                ]}
              />
              <span className="mt-1 block font-normal text-brand-muted">
                Applies across MediClarity after saving. Large makes all text bigger.
              </span>
            </label>
            <label className="text-sm font-medium">
              Appearance
              <NativeSelect
                value={themeMode}
                onValueChange={(value) => {
                  const mode = value as ThemeMode;
                  setThemeMode(mode);
                  applyThemePreference(mode);
                }}
                ariaLabel="Appearance"
                className="mt-2 w-full"
                options={[
                  { value: "system", label: "System default" },
                  { value: "light", label: "Light" },
                  { value: "dark", label: "Dark" },
                ]}
              />
              <span className="mt-1 block font-normal text-brand-muted">
                Applies instantly on this device only.
              </span>
            </label>
            <label className="text-sm font-medium">
              Keep my reports for
              <NativeSelect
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
                ariaLabel="Report retention"
                className="mt-2 w-full"
                options={[
                  { value: "keep", label: "Keep until I delete them" },
                  { value: "3", label: "3 months" },
                  { value: "6", label: "6 months" },
                  { value: "12", label: "12 months" },
                  { value: "24", label: "24 months" },
                ]}
              />
              <span className="mt-1 block font-normal text-brand-muted">
                {preferences.reportRetentionMonths === null
                  ? "Reports are kept until you delete them or erase your account. Choosing a period above starts automatic deletion of older reports."
                  : "Older reports (and their files) are permanently deleted by the daily retention sweep. This cannot be undone — export first if you need a copy."}
              </span>
            </label>
            {retentionPreview &&
              retentionPreview.total > 0 &&
              preferences.reportRetentionMonths !== savedRetentionMonths && (
                <div
                  role="alert"
                  className="border border-rose-300 bg-rose-50 p-3 text-sm text-rose-900 md:col-span-2"
                >
                  <p>
                    {retentionPreview.total} report
                    {retentionPreview.total === 1 ? "" : "s"}{" "}
                    {retentionPreview.total === 1 ? "is" : "are"} already past this retention period
                    and will be permanently deleted by the next daily sweep
                    {retentionPreview.upcoming[0]
                      ? `, starting with the report from ${new Date(
                          retentionPreview.upcoming[0].reportDate ??
                            retentionPreview.upcoming[0].createdAt,
                        ).toLocaleDateString("en-IN", {
                          day: "numeric",
                          month: "short",
                          year: "numeric",
                          timeZone: "UTC",
                        })}`
                      : ""}
                    .
                  </p>
                  <label className="mt-2 flex items-start gap-2">
                    <input
                      type="checkbox"
                      checked={retentionConfirmed}
                      onChange={(event) => setRetentionConfirmed(event.target.checked)}
                      className="mt-1 h-4 w-4 accent-red-700"
                    />
                    <span>I understand these reports will be permanently deleted</span>
                  </label>
                </div>
              )}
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
            <label className="flex items-start gap-3 text-sm font-medium md:col-span-2">
              <input
                type="checkbox"
                checked={preferences.privacyMode}
                onChange={(event) =>
                  setPreferences({ ...preferences, privacyMode: event.target.checked })
                }
                className="mt-1 h-4 w-4 accent-teal-700"
              />
              <span>
                Privacy mode (shared devices)
                <span className="mt-1 block font-normal text-brand-muted">
                  Lock this device automatically after 2 minutes without input. Your session stays
                  signed in; tap Unlock to continue.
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
                disabled={
                  settingsLoadFailed ||
                  savingPrefs ||
                  (retentionPreview !== null &&
                    retentionPreview.total > 0 &&
                    preferences.reportRetentionMonths !== savedRetentionMonths &&
                    !retentionConfirmed)
                }
                className="bg-brand-teal hover:bg-brand-teal-deep"
              >
                {savingPrefs ? "Saving…" : "Save preferences"}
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
              {!consentsLoaded && !consentLoadFailed ? (
                <p className="text-brand-muted" aria-live="polite">
                  Loading your privacy choices…
                </p>
              ) : null}
              {consentsLoaded
                ? consentRows(consents).map((row) => (
                    <label key={row.kind} className="flex items-start gap-3 font-medium">
                      <input
                        type="checkbox"
                        checked={row.checked}
                        disabled={row.locked}
                        onChange={(event) => void setConsent(row.kind, event.target.checked)}
                        className="mt-1 h-4 w-4 accent-teal-700"
                        aria-label={row.label}
                      />
                      <span>
                        {row.label}
                        <span className="mt-1 block font-normal text-brand-muted">
                          {row.hint}
                          {row.suffix}
                        </span>
                      </span>
                    </label>
                  ))
                : null}
              <p className="text-brand-muted" aria-live="polite">
                {consentStatus}
              </p>
            </div>
            <div className="border-t border-brand-line pt-4">
              <p className="font-medium">Download your data (JSON)</p>
              <p className="mt-1 text-brand-muted">
                A single JSON file with your reports (up to 1,000 per export), results, corrections,
                conversations, medications, billing profile, invoices, credits, settings, consents
                and access-log entries. No hash values of any kind (API-key, share-token, report
                content or IP hashes) and no provider customer ids are ever exported.
              </p>
              <Button
                variant="outline"
                className="mt-3"
                disabled={exporting}
                onClick={() => void downloadExport()}
              >
                {exporting ? "Preparing download…" : "Download my data (JSON)"}
              </Button>
              {exportStatus && (
                <p className="mt-2 text-xs text-brand-muted" aria-live="polite">
                  {exportStatus}
                </p>
              )}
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
              {deleteStatus && (
                <p className="mt-2 text-xs text-rose-700" role="alert">
                  {deleteStatus}
                </p>
              )}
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

        <ActivityCard />

        <Suspense fallback={null}>
          <CreditsCard />
        </Suspense>

        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Crown className="h-5 w-5 text-brand-teal" />
              Current plan
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-2 text-sm text-brand-muted">
            <p>
              {plan ? (
                <>
                  You are on the <strong className="capitalize text-brand-pine">{plan}</strong> plan
                  {quota && quota.limit !== null ? (
                    <>
                      {" "}
                      · {quota.used} of {quota.limit} report uploads used this month
                    </>
                  ) : null}
                  .
                </>
              ) : (
                "Loading your plan…"
              )}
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
            <Button variant="outline" onClick={() => void manageBilling()}>
              Manage billing
            </Button>
            {billingStatus && (
              <p className="mt-2 text-xs text-rose-700" role="alert">
                {billingStatus}
              </p>
            )}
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
              <NativeSelect
                value={feedbackCategory}
                onValueChange={(value) => setFeedbackCategory(value as typeof feedbackCategory)}
                ariaLabel="Feedback type"
                options={[
                  { value: "bug", label: "Something is broken" },
                  { value: "feedback", label: "Feedback" },
                  { value: "other", label: "Other" },
                ]}
              />
              <Input
                value={feedbackPage}
                onChange={(event) => setFeedbackPage(event.target.value)}
                placeholder="Page where it happened (optional)"
                aria-label="Page where it happened"
              />
            </div>
            <textarea
              value={feedbackMessage}
              maxLength={2_000}
              onChange={(event) => setFeedbackMessage(event.target.value)}
              placeholder="What happened? What did you expect? (at least 10 characters)"
              aria-label="Your message"
              rows={4}
              className="w-full rounded border border-input bg-transparent px-3 py-2"
            />
            <p className="text-xs text-brand-muted">
              {feedbackMessage.trim().length < 10
                ? `Enter at least 10 characters (${feedbackMessage.trim().length}/10).`
                : `${feedbackMessage.length}/2000 characters`}
            </p>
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
                void handleSignOut();
              }}
              disabled={signingOut}
              className="bg-rose-600 font-semibold text-white hover:bg-rose-700"
            >
              <LogOut className="mr-2 h-4 w-4" aria-hidden="true" />
              {signingOut ? "Signing out…" : "Log out"}
            </Button>
            {signOutError ? (
              <p role="alert" className="mt-3 text-sm text-rose-700">
                {signOutError}
              </p>
            ) : null}
          </CardContent>
        </Card>
      </div>
    </main>
  );
}
