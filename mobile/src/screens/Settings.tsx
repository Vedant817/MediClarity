import { useCallback, useEffect, useState } from "react";
import {
  ActivityIndicator,
  ScrollView,
  Switch,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from "react-native";
import { useClerk } from "@clerk/expo";
import * as SecureStore from "expo-secure-store";
import { api, ApiError } from "../api";
import { DISCLAIMER_RECORDS, colors, styles } from "../theme";

function errText(err: unknown): string {
  return err instanceof ApiError ? err.message : String(err);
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
  const { signOut } = useClerk();
  const [prefs, setPrefs] = useState<Preferences | null>(null);
  const [consents, setConsents] = useState<ConsentEntry[] | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [deleteText, setDeleteText] = useState("");
  const [deleting, setDeleting] = useState(false);
  const [exportInfo, setExportInfo] = useState("");

  const load = useCallback(async () => {
    setError("");
    try {
      const [settings, consentData] = await Promise.all([
        api.get<{ preferences: Preferences }>("/api/settings"),
        api.get<{ consents: ConsentEntry[] }>("/api/account/consent"),
      ]);
      setPrefs(settings.preferences ?? {});
      setConsents(consentData.consents ?? []);
    } catch (e) {
      setError(errText(e));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function savePrefs(next: Preferences) {
    setError("");
    setNotice("");
    try {
      const merged = { ...(prefs ?? {}), ...next };
      // preferenceSchema requires these three enums; fall back to the
      // same defaults the web settings form uses when unset locally.
      const payload: Preferences = {
        locale: merged.locale || "en",
        regionProfile: merged.regionProfile || "global",
        dateFormat: merged.dateFormat || "DD/MM/YYYY",
        labs: merged.labs,
        textSize: merged.textSize,
        reportRetentionMonths: merged.reportRetentionMonths ?? null,
      };
      const saved = await api.put<{ preferences: Preferences }>("/api/settings", payload);
      setPrefs(saved.preferences ?? payload);
      if (next.textSize) {
        await SecureStore.setItemAsync("mc-text-size", next.textSize).catch(() => undefined);
      }
      setNotice("Preferences saved.");
    } catch (e) {
      setError(errText(e));
    }
  }

  async function toggleConsent(kind: string, granted: boolean) {
    setError("");
    setNotice("");
    try {
      await api.post("/api/account/consent", { kind, granted });
      await load();
    } catch (e) {
      setError(errText(e));
      await load();
    }
  }

  async function downloadExport() {
    setError("");
    setExportInfo("");
    try {
      const data = await api.get<Record<string, unknown>>("/api/account/export");
      const reports = Array.isArray(data.reports) ? data.reports.length : 0;
      setExportInfo(
        `Export ready: ${reports} report(s), exported at ${String(data.exportedAt ?? "")}. ` +
          `Sections: ${Object.keys(data).length}. Credential hashes are never included. ` +
          `Open the web app's Settings to download the JSON file.`,
      );
    } catch (e) {
      setError(errText(e));
    }
  }

  async function deleteAccount() {
    if (deleteText !== "DELETE") return;
    setDeleting(true);
    setError("");
    try {
      await api.delete("/api/account", { confirm: "DELETE" });
      await signOut();
    } catch (e) {
      setDeleting(false);
      setError(errText(e));
    }
  }

  return (
    <ScrollView style={styles.screen} keyboardShouldPersistTaps="handled">
      <Text style={styles.h1}>Settings</Text>
      {!!error && <Text style={styles.error}>{error}</Text>}
      {!!notice && (
        <Text style={[styles.body, { color: colors.brandDark, marginBottom: 8 }]}>{notice}</Text>
      )}

      <View style={styles.card}>
        <Text style={styles.h2}>Text size</Text>
        <View style={{ flexDirection: "row", gap: 8 }}>
          {["standard", "large"].map((size) => (
            <TouchableOpacity
              key={size}
              style={[
                styles.buttonGhost,
                { marginBottom: 0, opacity: prefs?.textSize === size ? 1 : 0.55 },
              ]}
              onPress={() => void savePrefs({ textSize: size })}
            >
              <Text style={styles.buttonGhostText}>
                {size === "large" ? "Large (easier to read)" : "Standard"}
              </Text>
            </TouchableOpacity>
          ))}
        </View>
        <Text style={[styles.muted, { marginTop: 8 }]}>
          Larger text makes all text bigger everywhere (saved to your account).
        </Text>
      </View>

      <View style={styles.card}>
        <Text style={styles.h2}>Privacy consent</Text>
        {consents === null && <ActivityIndicator color={colors.brand} />}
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
              <View style={{ flex: 1, paddingRight: 8 }}>
                <Text style={styles.body}>{label}</Text>
                <Text style={styles.muted}>{hint}</Text>
              </View>
              <Switch
                value={granted}
                disabled={locked}
                onValueChange={(v) => void toggleConsent(kind, v)}
                trackColor={{ true: colors.brand }}
              />
            </View>
          );
        })}
        <Text style={styles.muted}>
          Essential processing cannot be withdrawn while the account exists — delete the account to
          erase everything.
        </Text>
      </View>

      <View style={styles.card}>
        <Text style={styles.h2}>Your data</Text>
        <Text style={styles.body}>
          A single JSON file with your reports (up to 1,000 per export), results, corrections,
          conversations, medications, billing profile, invoices, credits, settings, consents and
          more. Password and share-token hashes are never exported.
        </Text>
        {!!exportInfo && <Text style={[styles.muted, { marginTop: 8 }]}>{exportInfo}</Text>}
        <TouchableOpacity style={[styles.button, { marginTop: 10 }]} onPress={downloadExport}>
          <Text style={styles.buttonText}>Download my data (JSON)</Text>
        </TouchableOpacity>
      </View>

      <View style={styles.card}>
        <Text style={styles.h2}>Session</Text>
        <TouchableOpacity
          style={styles.buttonGhost}
          onPress={async () => {
            await signOut().catch(() => undefined);
          }}
        >
          <Text style={styles.buttonGhostText}>Log out</Text>
        </TouchableOpacity>
      </View>

      <View style={[styles.card, { borderColor: "#f3b8b8" }]}>
        <Text style={[styles.h2, { color: colors.danger }]}>Delete your account permanently</Text>
        <Text style={styles.body}>
          Deletes your sign-in, every report file, results, conversations, billing profile, invoices
          and settings, and cancels any paid subscription. This cannot be undone. Type DELETE to
          confirm.
        </Text>
        <TextInput
          style={[styles.input, { marginTop: 10 }]}
          value={deleteText}
          onChangeText={setDeleteText}
          placeholder="DELETE"
          autoCapitalize="characters"
        />
        <TouchableOpacity
          style={[
            styles.button,
            {
              backgroundColor: colors.danger,
              opacity: deleteText === "DELETE" && !deleting ? 1 : 0.5,
            },
          ]}
          onPress={deleteAccount}
          disabled={deleteText !== "DELETE" || deleting}
        >
          <Text style={styles.buttonText}>{deleting ? "Deleting…" : "Delete my account"}</Text>
        </TouchableOpacity>
      </View>

      <Text style={[styles.muted, { marginTop: 8 }]}>{DISCLAIMER_RECORDS}</Text>
    </ScrollView>
  );
}
