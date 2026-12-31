import { useCallback, useEffect, useState } from "react";
import { ActivityIndicator, Alert, Appearance, ScrollView, Switch, Text, View } from "react-native";
import * as SecureStore from "expo-secure-store";
// Legacy surface: still carries cacheDirectory/writeAsStringAsync in SDK 58
// (the main entry moved to the stream-based File/Paths API).
import * as FileSystem from "expo-file-system/legacy";
import * as Sharing from "expo-sharing";
import { useClerk, useUser } from "@clerk/expo";
import { useRouter, type Href } from "expo-router";
import { api, apiBaseUrl, ApiError } from "../api";
import { clearChatSessionId } from "../chat-session";
import { clearLiveTurns } from "../turns-store";
import {
  Banner,
  Button,
  Disclaimer,
  Field,
  ScreenHeader,
  SelectChip,
  PageWash,
} from "../components/ui";
import { clearDashboardStale } from "../dashboard-cache";
import { useTextSize } from "../text-size";
import {
  DISCLAIMER_RECORDS,
  MOBILE_THEME_STORAGE_KEY,
  colors,
  fonts,
  getMobileThemePreference,
  subscribeMobileColorScheme,
  radius,
  setMobileThemePreference,
  styles,
  type MobileThemePreference,
  useMobileColorScheme,
} from "../theme";

// Read version from package.json so Settings never drifts from the build.
import packageJson from "../../package.json";

const APP_VERSION: string = packageJson.version ?? "1.0.0";

function errText(err: unknown): string {
  return err instanceof ApiError ? err.message : "Something went wrong. Please try again.";
}

type Preferences = {
  locale?: string;
  regionProfile?: string;
  dateFormat?: string;
  labs?: boolean;
  textSize?: string;
  reportRetentionMonths?: number | null;
};
type ConsentEntry = { kind: string; granted?: boolean };

const PREF_DEFAULTS = {
  locale: "en",
  regionProfile: "GLOBAL",
  dateFormat: "YYYY-MM-DD",
  labs: false,
  textSize: "standard",
  reportRetentionMonths: null as number | null,
};

// Mirrors the web settings CONSENT_LABELS (same kinds, labels, defaults:
// granted unless a record says otherwise; essential_processing locked).
const CONSENT_KINDS = [
  {
    kind: "essential_processing",
    label: "Essential processing",
    hint: "Account, uploads, reports and security logs needed to run MediClarity. Always on while your account exists.",
  },
  {
    kind: "ai_processing",
    label: "AI explanation",
    hint: "Sending report text to the configured AI provider (self-hosted by default) to explain your reports.",
  },
  {
    kind: "analytics",
    label: "Anonymous analytics",
    hint: "Usage events without health content, used to improve the product.",
  },
  {
    kind: "marketing_email",
    label: "Product email",
    hint: "Not yet used — we send no marketing email today. This switch is recorded for when we do.",
  },
] as const;

export default function SettingsScreen() {
  useMobileColorScheme();
  const { signOut } = useClerk();
  const { user } = useUser();
  const router = useRouter();
  const { scale, setTextSize } = useTextSize();
  const [prefs, setPrefs] = useState<Preferences | null>(null);
  const [prefsFailed, setPrefsFailed] = useState(false);
  const [consents, setConsents] = useState<ConsentEntry[] | null>(null);
  const [consentsFailed, setConsentsFailed] = useState(false);
  const [consentError, setConsentError] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [savingPrefs, setSavingPrefs] = useState(false);
  // Device-local appearance (not synced to the account preference).
  const [themeMode, setThemeMode] = useState<MobileThemePreference>(() =>
    getMobileThemePreference(),
  );
  // Stay in sync when the root layout applies a stored preference after mount.
  useEffect(() => subscribeMobileColorScheme(() => setThemeMode(getMobileThemePreference())), []);
  const [savingConsentKind, setSavingConsentKind] = useState<string | null>(null);
  const [deleteText, setDeleteText] = useState("");
  const [deleting, setDeleting] = useState(false);
  const [exportInfo, setExportInfo] = useState("");
  const [exportBusy, setExportBusy] = useState(false);
  const [exportDownloading, setExportDownloading] = useState(false);
  const [feedbackCategory, setFeedbackCategory] = useState<"bug" | "feedback" | "other">("bug");
  const [feedbackMessage, setFeedbackMessage] = useState("");
  const [feedbackBusy, setFeedbackBusy] = useState(false);
  const [feedbackNotice, setFeedbackNotice] = useState("");

  const fetchConsents = useCallback(async (): Promise<ConsentEntry[] | null> => {
    try {
      const data = await api.get<{ consents: ConsentEntry[] }>("/api/account/consent");
      return data.consents ?? [];
    } catch {
      return null;
    }
  }, []);

  const load = useCallback(async () => {
    setError("");
    setPrefsFailed(false);
    setConsentsFailed(false);
    const [settingsRes, consentRes] = await Promise.allSettled([
      api.get<{ preferences: Preferences }>("/api/settings"),
      api.get<{ consents: ConsentEntry[] }>("/api/account/consent"),
    ]);

    if (settingsRes.status === "fulfilled") {
      const merged = { ...PREF_DEFAULTS, ...(settingsRes.value.preferences ?? {}) };
      setPrefs(merged);
      if (merged.textSize === "large" || merged.textSize === "standard") {
        setTextSize(merged.textSize);
      }
    } else {
      setPrefsFailed(true);
      setError(errText(settingsRes.reason));
    }

    if (consentRes.status === "fulfilled") {
      setConsents(consentRes.value.consents ?? []);
    } else {
      setConsentsFailed(true);
      if (settingsRes.status === "fulfilled") {
        setError(errText(consentRes.reason));
      }
    }
  }, [setTextSize]);

  useEffect(() => {
    void load();
  }, [load]);

  async function savePrefs(next: Preferences) {
    // A failed RELOAD must not silently swallow later taps (wave-1 mobile
    // QA B7: after one timeout the chips became no-ops). With prefs in
    // hand we can always attempt the save; without them, say so visibly.
    if (!prefs) {
      setError("Settings are still loading — try again in a moment.");
      return;
    }
    setError("");
    setNotice("");
    setSavingPrefs(true);
    try {
      const merged = { ...PREF_DEFAULTS, ...prefs, ...next };
      const payload: Preferences = {
        locale: merged.locale,
        // Server enum is uppercase ("GLOBAL" | "IN" | "US" | "EU" | "GCC").
        regionProfile: String(merged.regionProfile || "GLOBAL").toUpperCase(),
        dateFormat: merged.dateFormat,
        labs: Boolean(merged.labs),
        textSize: merged.textSize === "large" ? "large" : "standard",
        reportRetentionMonths: merged.reportRetentionMonths ?? null,
      };
      const saved = await api.put<{ preferences: Preferences }>("/api/settings", payload);
      const result = { ...PREF_DEFAULTS, ...(saved.preferences ?? payload) };
      setPrefs(result);
      setPrefsFailed(false);
      if (result.textSize === "large" || result.textSize === "standard") {
        setTextSize(result.textSize);
      }
      setNotice("Preferences saved.");
    } catch (e) {
      setError(errText(e));
    } finally {
      setSavingPrefs(false);
    }
  }

  async function commitConsent(kind: string, granted: boolean) {
    setError("");
    setNotice("");
    setConsentError("");
    setSavingConsentKind(kind);
    // Optimistically update, revert by reloading on failure.
    setConsents((prev) => [...(prev ?? []).filter((c) => c.kind !== kind), { kind, granted }]);
    try {
      await api.post("/api/account/consent", { kind, granted });
      setNotice(granted ? "Consent saved." : "Consent withdrawn.");
      await load();
    } catch {
      // A rejected request does NOT prove the write failed: the server
      // persists before responding, so the reply itself may have been lost
      // (Codex on PR #47). Reconcile against a fresh fetch: matching choice
      // = the save landed; differing choice = provably unchanged; no fetch
      // = genuinely unconfirmed. Never assert "unchanged" without evidence.
      const fresh = await fetchConsents().catch(() => null);
      if (fresh) {
        setConsents(fresh);
        setConsentsFailed(false);
        const entry = fresh.find((c) => c.kind === kind);
        const serverGranted = entry ? entry.granted : true;
        if (serverGranted === granted) {
          setNotice(granted ? "Consent saved." : "Consent withdrawn.");
        } else {
          setConsentError(
            "Couldn't save your privacy choice — it was not changed. Check your connection and try again.",
          );
        }
      } else {
        setConsentError(
          "We couldn't confirm whether that privacy choice was saved. Reload your choices above, and try again if the switch doesn't match what you picked.",
        );
        await load();
      }
    } finally {
      setSavingConsentKind(null);
    }
  }

  function toggleConsent(kind: string, granted: boolean) {
    if (consents === null || consentsFailed || savingConsentKind !== null) return;
    if (kind === "ai_processing" && !granted) {
      Alert.alert(
        "Withdraw AI explanation consent?",
        "Report summaries, chat, Live Camera + Voice, and care direction will stop working until you turn this back on. Your existing reports stay readable.",
        [
          { text: "Keep on", style: "cancel" },
          {
            text: "Withdraw",
            style: "destructive",
            onPress: () => void commitConsent(kind, false),
          },
        ],
      );
      return;
    }
    void commitConsent(kind, granted);
  }

  async function downloadExportData() {
    if (exportDownloading) return;
    setError("");
    setExportInfo("");
    setExportDownloading(true);
    try {
      // In-app download (wave-1 mobile QA B9): the previous flow opened the
      // production web app in Chrome, which dead-ended at a login wall and
      // never saved a file on the device.
      const bundle = await api.get<unknown>("/api/account/export");
      const directory = FileSystem.cacheDirectory ?? FileSystem.documentDirectory;
      if (!directory) throw new Error("Storage unavailable on this device.");
      const path = `${directory}mediclarity-export.json`;
      await FileSystem.writeAsStringAsync(path, JSON.stringify(bundle), {
        encoding: FileSystem.EncodingType.UTF8,
      });
      try {
        if (await Sharing.isAvailableAsync()) {
          await Sharing.shareAsync(path, {
            mimeType: "application/json",
            dialogTitle: "Your MediClarity data export",
          });
        }
      } finally {
        // The bundle is the full account record (reports, labs, consents):
        // never leave it sitting in cache after the share sheet closes
        // (Codex P2 on PR #47). Deleting is idempotent-safe.
        await FileSystem.deleteAsync(path, { idempotent: true }).catch(() => undefined);
      }
      setExportInfo("Your export file is ready — use the share sheet to save it on this device.");
    } catch (e) {
      setError(errText(e));
    } finally {
      setExportDownloading(false);
    }
  }

  async function checkExportSummary() {
    setError("");
    setExportInfo("");
    setExportBusy(true);
    try {
      // Server summary shape (route.ts): flat numeric fields —
      // { summaryOnly, reports, labResults, medications, appointments, conversations, truncated }.
      // Legacy counts/reports[] shapes are kept as a sane fallback.
      const data = await api.get<{
        summaryOnly?: boolean;
        reports?: number | unknown[];
        labResults?: number;
        medications?: number;
        appointments?: number;
        conversations?: number;
        truncated?: boolean;
        counts?: Record<string, number>;
      }>("/api/account/export?summary=1");
      const reports =
        typeof data.reports === "number"
          ? data.reports
          : (data.counts?.reports ??
            (Array.isArray(data.reports) ? data.reports.length : undefined));
      const labs = data.labResults ?? data.counts?.labResults;
      const meds = data.medications ?? data.counts?.medications;
      const appts = data.appointments ?? data.counts?.appointments;
      if (
        reports !== undefined &&
        labs !== undefined &&
        meds !== undefined &&
        appts !== undefined
      ) {
        setExportInfo(
          `Your export is ready: ${reports} report(s), ${labs} lab result(s), ${meds} medicine(s), ${appts} appointment(s). ` +
            "Credential hashes are never included. Use Download below to save the full JSON file on this device.",
        );
      } else {
        setExportInfo(
          `Your export is ready: ${reports ?? 0} report(s), ${Object.keys(data).length} section(s). ` +
            "Credential hashes are never included. Use Download below to save the full JSON file on this device.",
        );
      }
    } catch (e) {
      setError(errText(e));
    } finally {
      setExportBusy(false);
    }
  }

  async function sendFeedback() {
    const trimmed = feedbackMessage.trim();
    if (trimmed.length < 10) {
      setFeedbackNotice("Please write at least 10 characters.");
      return;
    }
    setFeedbackBusy(true);
    setFeedbackNotice("");
    try {
      await api.post("/api/feedback", {
        category: feedbackCategory,
        message: trimmed,
        page: "mobile-app",
      });
      setFeedbackMessage("");
      setFeedbackNotice("Thanks — we received your feedback.");
    } catch (e) {
      setFeedbackNotice(errText(e));
    } finally {
      setFeedbackBusy(false);
    }
  }

  async function deleteAccount() {
    if (deleteText !== "DELETE" || deleting) return;
    setDeleting(true);
    setError("");
    try {
      const result = await api.delete<{
        failures?: unknown[];
        accountDeleted?: boolean;
      }>("/api/account", { confirm: "DELETE" });
      const finishSignOut = async () => {
        clearDashboardStale();
        await clearChatSessionId(user?.id);
        // Account deletion must also erase device-local LiveCamera
        // transcripts: server erasure cannot reach SecureStore.
        if (user?.id) await clearLiveTurns(user.id);
        await signOut().catch(() => undefined);
        router.replace("/(auth)/sign-in" as Href);
      };
      if ((result.failures?.length ?? 0) > 0 || result.accountDeleted === false) {
        Alert.alert(
          "Account deletion started",
          "Your sign-in has been removed, and our operators have a record to finish clearing remaining data.",
          [{ text: "OK", onPress: () => void finishSignOut() }],
          { cancelable: false },
        );
        return;
      }
      await finishSignOut();
    } catch (e) {
      setDeleting(false);
      setError(errText(e));
    }
  }

  const bodySize = Math.round(15 * scale);
  const bodyLine = Math.round(22 * scale);

  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: colors.bg }}
      contentContainerStyle={{ padding: 18, paddingBottom: 44 }}
      keyboardShouldPersistTaps="handled"
    >
      <PageWash />
      <ScreenHeader title="Settings" subtitle="Privacy, consent and your data." />
      {!!error && (
        <View style={{ marginBottom: 12 }}>
          <Banner tone="danger">{error}</Banner>
          {(prefsFailed || consentsFailed) && (
            <Button label="Retry loading settings" variant="ghost" onPress={() => void load()} />
          )}
        </View>
      )}
      {!!notice && <Banner tone="ok">{notice}</Banner>}

      <View style={styles.card}>
        <Text style={styles.h2}>Text size</Text>
        {prefs === null && !prefsFailed ? (
          <ActivityIndicator
            color={colors.brand}
            style={{ alignSelf: "flex-start", marginVertical: 8 }}
          />
        ) : prefsFailed ? (
          <Text style={styles.muted}>
            Could not load saved preferences. Retry above before changing text size.
          </Text>
        ) : (
          <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
            {["standard", "large"].map((size) => (
              <SelectChip
                key={size}
                label={size === "large" ? "Large (easier to read)" : "Standard"}
                active={(prefs?.textSize ?? "standard") === size}
                onPress={() => {
                  if (!savingPrefs) void savePrefs({ textSize: size });
                }}
              />
            ))}
          </View>
        )}
        <Text style={[styles.muted, { marginTop: 8 }]}>
          Larger text makes reading easier across the app (saved to your account).
        </Text>
      </View>

      <View style={styles.card}>
        <Text style={styles.h2}>Appearance</Text>
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, marginTop: 10 }}>
          {(
            [
              { value: "system", label: "System default" },
              { value: "light", label: "Light" },
              { value: "dark", label: "Dark" },
            ] as const
          ).map((option) => (
            <SelectChip
              key={option.value}
              label={option.label}
              active={themeMode === option.value}
              onPress={() => {
                setThemeMode(option.value);
                // Persist first: even if applying ever threw, the choice
                // survives the relaunch.
                void SecureStore.setItemAsync(MOBILE_THEME_STORAGE_KEY, option.value).catch(
                  () => undefined,
                );
                setMobileThemePreference(option.value, Appearance.getColorScheme() === "dark");
              }}
            />
          ))}
        </View>
        <Text style={[styles.muted, { marginTop: 8 }]}>Applies instantly on this device only.</Text>
      </View>

      <View style={styles.card}>
        <Text style={styles.h2}>Privacy consent</Text>
        {consents === null && !consentsFailed ? (
          <ActivityIndicator
            color={colors.brand}
            style={{ alignSelf: "flex-start", marginVertical: 8 }}
          />
        ) : consentsFailed ? (
          <Text style={styles.muted}>
            We couldn&apos;t load your privacy choices. Retry above so we never show outdated
            switches.
          </Text>
        ) : (
          <>
            {CONSENT_KINDS.map(({ kind, label, hint }) => {
              const entry = (consents ?? []).find((c) => c.kind === kind);
              const locked = kind === "essential_processing";
              const granted = locked ? true : (entry?.granted ?? true);
              return (
                <View
                  key={kind}
                  style={{
                    flexDirection: "row",
                    justifyContent: "space-between",
                    alignItems: "flex-start",
                    marginBottom: 12,
                  }}
                >
                  <View style={{ flex: 1, paddingRight: 10 }}>
                    <Text style={[styles.body, { fontSize: bodySize, lineHeight: bodyLine }]}>
                      {label}
                    </Text>
                    <Text style={styles.muted}>{hint}</Text>
                  </View>
                  <Switch
                    accessibilityLabel={label}
                    value={granted}
                    disabled={locked || savingConsentKind !== null}
                    onValueChange={(v) => toggleConsent(kind, v)}
                    trackColor={{ true: colors.brand, false: colors.track }}
                    thumbColor="#fff"
                  />
                </View>
              );
            })}
            <Text style={styles.muted}>
              Essential processing cannot be withdrawn while the account exists — delete the account
              to erase everything.
            </Text>
          </>
        )}
        {!!consentError && (
          <View style={{ marginTop: 12 }}>
            <Banner tone="danger">{consentError}</Banner>
          </View>
        )}
      </View>

      <View style={styles.card}>
        <Text style={styles.h2}>Your data</Text>
        <Text style={[styles.body, { fontSize: bodySize, lineHeight: bodyLine }]}>
          A single JSON file with your reports (up to 1,000 per export), results, corrections,
          conversations, medications, settings and consents. Credential hashes are never exported.
        </Text>
        {!!exportInfo && (
          <Text style={[styles.muted, { marginTop: 10, marginBottom: 4 }]}>{exportInfo}</Text>
        )}
        <Button
          label={exportBusy ? "Checking export…" : "Check export summary"}
          loading={exportBusy}
          variant="ghost"
          onPress={checkExportSummary}
          style={{ marginTop: 12 }}
        />
        <Button
          label={exportDownloading ? "Preparing export…" : "Download my data (JSON)"}
          loading={exportDownloading}
          onPress={() => void downloadExportData()}
          style={{ marginBottom: 0 }}
        />
      </View>

      <View style={styles.card}>
        <Text style={styles.h2}>Send feedback or report a bug</Text>
        <Text style={[styles.muted, { marginBottom: 10 }]}>
          Please don&apos;t include lab values or health details — tell us what happened in the app.
        </Text>
        <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap", marginBottom: 12 }}>
          {(
            [
              ["bug", "Bug"],
              ["feedback", "Feedback"],
              ["other", "Other"],
            ] as const
          ).map(([id, label]) => (
            <SelectChip
              key={id}
              label={label}
              active={feedbackCategory === id}
              onPress={() => setFeedbackCategory(id)}
            />
          ))}
        </View>
        <Field
          value={feedbackMessage}
          onChangeText={setFeedbackMessage}
          placeholder="What happened? What did you expect?"
          maxLength={2000}
          multiline
          numberOfLines={3}
        />
        <Text style={[styles.muted, { marginTop: -8, marginBottom: 8, fontSize: 12 }]}>
          {feedbackMessage.trim().length < 10
            ? `Enter at least 10 characters (${feedbackMessage.trim().length}/10).`
            : `${feedbackMessage.length}/2000 characters`}
        </Text>
        {!!feedbackNotice && (
          <Text style={[styles.muted, { marginBottom: 8, color: colors.brandDark }]}>
            {feedbackNotice}
          </Text>
        )}
        <Button
          label={feedbackBusy ? "Sending…" : "Send feedback"}
          loading={feedbackBusy}
          disabled={feedbackMessage.trim().length < 10}
          onPress={sendFeedback}
          style={{ marginBottom: 0 }}
        />
      </View>

      <View style={styles.card}>
        <Text style={styles.h2}>Session</Text>
        <Button
          label="Log out"
          variant="ghost"
          style={{ marginBottom: 0 }}
          onPress={async () => {
            clearDashboardStale();
            await clearChatSessionId(user?.id);
            if (user?.id) await clearLiveTurns(user.id);
            await signOut().catch(() => undefined);
            router.replace("/(auth)/sign-in" as Href);
          }}
        />
      </View>

      <View
        style={[
          styles.card,
          {
            borderColor: colors.dangerLine,
            backgroundColor: colors.dangerTint,
            borderRadius: radius.xl,
          },
        ]}
      >
        <Text style={[styles.h2, { color: colors.danger }]}>Delete your account permanently</Text>
        <Text style={[styles.body, { fontSize: bodySize, lineHeight: bodyLine }]}>
          Deletes your sign-in, every report file, results, conversations, billing profile, invoices
          and settings, and cancels any paid subscription. This cannot be undone. Type DELETE to
          confirm.
        </Text>
        <View style={{ marginTop: 12 }}>
          <Field
            value={deleteText}
            onChangeText={setDeleteText}
            placeholder="DELETE"
            autoCapitalize="characters"
          />
        </View>
        <Button
          label={deleting ? "Deleting…" : "Delete my account"}
          variant="danger"
          loading={deleting}
          disabled={deleteText !== "DELETE"}
          onPress={deleteAccount}
          style={{ marginBottom: 0 }}
        />
      </View>

      <Text
        style={{
          fontFamily: fonts.body,
          fontSize: 12,
          color: colors.faint,
          textAlign: "center",
          marginTop: 6,
        }}
      >
        MediClarity v{APP_VERSION} · {apiBaseUrl().replace(/^https?:\/\//, "")}
      </Text>
      <Disclaimer text={DISCLAIMER_RECORDS} />
    </ScrollView>
  );
}
