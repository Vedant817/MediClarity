import { useCallback, useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  Linking,
  RefreshControl,
  ScrollView,
  Share,
  Switch,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from "react-native";
import { useUser } from "@clerk/expo";
import { useRouter, type Href } from "expo-router";
import BookOpen from "lucide-react-native/icons/book-open";
import HeartPulse from "lucide-react-native/icons/heart-pulse";
import KeyRound from "lucide-react-native/icons/key-round";
import Mic from "lucide-react-native/icons/mic";
import Pill from "lucide-react-native/icons/pill";
import Stethoscope from "lucide-react-native/icons/stethoscope";
import TrendingUp from "lucide-react-native/icons/trending-up";
import TriangleAlert from "lucide-react-native/icons/triangle-alert";
import { api, ApiError, fetchAllLabs, safeUpgradeUrl } from "../api";
import {
  Banner,
  Button,
  Disclaimer,
  EmptyState,
  Enter,
  FlagChip,
  IconBadge,
  ScreenHeader,
  SelectChip,
  Skeleton,
  initialsOf,
  PageWash,
} from "../components/ui";
import {
  DISCLAIMER_LEARN,
  DISCLAIMER_MEDS,
  DISCLAIMER_RECORDS,
  DISCLAIMER_TRENDS,
  DISCLAIMER_TRIAGE,
  EMERGENCY_SHORT,
  WEB_APP_URL,
  colors,
  fonts,
  istDateIso,
  radius,
  styles,
  useMobileColorScheme,
} from "../theme";

function errText(err: unknown): string {
  return err instanceof ApiError ? err.message : "Something went wrong. Please try again.";
}

function SectionTitle({ children }: { children: string }) {
  return (
    <View style={{ marginBottom: 4 }}>
      <ScreenHeader title={children} />
    </View>
  );
}

function LoadingRows() {
  return (
    <View>
      {[0, 1, 2].map((k) => (
        <Skeleton key={k} style={{ height: 84, borderRadius: radius.xl, marginBottom: 14 }} />
      ))}
    </View>
  );
}

/* ---------------- Triage (Care direction) ---------------- */

type TriageResult = {
  urgency?: string;
  timeframe?: string;
  specialist?: string;
  redFlags?: string[];
  selfCare?: string[];
  disclaimer?: string;
};

export function TriageScreen() {
  useMobileColorScheme();
  const router = useRouter();
  const [symptoms, setSymptoms] = useState("");
  const [age, setAge] = useState("");
  const [result, setResult] = useState<TriageResult | null>(null);
  const [error, setError] = useState("");
  const [errorCode, setErrorCode] = useState<string | undefined>();
  const [upgradeRequired, setUpgradeRequired] = useState(false);
  const [upgradeUrl, setUpgradeUrl] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);

  async function submit() {
    if (busy) return;
    const list = symptoms
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    if (list.length === 0) {
      setError("Describe your symptoms, separated by commas.");
      return;
    }
    if (list.some((s) => s.length > 120)) {
      setError("Keep each symptom under 120 characters.");
      return;
    }
    const trimmedAge = age.trim();
    const parsedAge = trimmedAge ? Number(trimmedAge) : undefined;
    if (
      parsedAge !== undefined &&
      (!Number.isInteger(parsedAge) || parsedAge < 0 || parsedAge > 120)
    ) {
      setError("Enter a whole-number age between 0 and 120, or leave it blank.");
      return;
    }
    setBusy(true);
    setError("");
    setErrorCode(undefined);
    setUpgradeRequired(false);
    setUpgradeUrl(undefined);
    setResult(null);
    try {
      const data = await api.post<TriageResult>("/api/triage", {
        symptoms: list,
        age: parsedAge,
      });
      setResult(data);
    } catch (err) {
      if (err instanceof ApiError) {
        if (err.status === 402) {
          setUpgradeRequired(true);
          setUpgradeUrl(err.upgradeUrl);
        }
        setErrorCode(err.code);
      }
      setError(errText(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: colors.bg }}
      contentContainerStyle={{ padding: 18, paddingBottom: 36 }}
      keyboardShouldPersistTaps="handled"
    >
      <PageWash />
      <SectionTitle>Where should I take these findings?</SectionTitle>
      <Text style={[styles.muted, { marginBottom: 10 }]}>
        Describe symptoms in plain language. This directs care; it does not diagnose.
      </Text>
      <TextInput
        style={styles.input}
        value={symptoms}
        onChangeText={setSymptoms}
        placeholder="chest pain, shortness of breath"
        placeholderTextColor={colors.faint}
      />
      <TextInput
        style={styles.input}
        value={age}
        onChangeText={setAge}
        placeholder="Age (optional)"
        placeholderTextColor={colors.faint}
        keyboardType="number-pad"
      />
      <Button
        label={busy ? "Checking…" : "Check care urgency"}
        loading={busy}
        onPress={submit}
        icon={<Stethoscope size={18} color="#fff" />}
      />
      {!!error && (
        <View style={{ marginBottom: 12 }}>
          <Banner tone={upgradeRequired ? "warn" : "danger"}>{error}</Banner>
          {upgradeRequired && (
            <Button
              label="Compare plans on web"
              variant="ghost"
              onPress={() =>
                void Linking.openURL(safeUpgradeUrl(WEB_APP_URL, upgradeUrl)).catch(() => undefined)
              }
            />
          )}
          {errorCode === "AI_CONSENT_WITHDRAWN" && (
            <Button
              label="Open Privacy Settings"
              variant="ghost"
              onPress={() => router.push("/more/settings" as Href)}
            />
          )}
        </View>
      )}
      {result && (
        <View
          style={[
            styles.card,
            result.urgency === "high"
              ? { borderColor: colors.danger, borderWidth: 1.5, backgroundColor: colors.dangerTint }
              : null,
          ]}
        >
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 8,
            }}
          >
            <Text
              style={[
                styles.h2,
                { color: result.urgency === "high" ? colors.danger : colors.ink, marginBottom: 0 },
              ]}
            >
              {(result.urgency ?? "").toUpperCase()} URGENCY
            </Text>
            {result.urgency === "high" && (
              <FlagChip label="Act promptly" ink="#fff" bg={colors.danger} />
            )}
          </View>
          <Text style={[styles.body, { marginTop: 8 }]}>{result.timeframe}</Text>
          {!!result.specialist && (
            <Text style={[styles.body, { marginTop: 4 }]}>Route: {result.specialist}</Text>
          )}
          {(result.redFlags ?? []).map((line, i) => (
            <Text key={i} style={[styles.body, { marginTop: 4 }]}>
              • {line}
            </Text>
          ))}
          {(result.selfCare ?? []).map((line, i) => (
            <Text key={`s${i}`} style={[styles.muted, { marginTop: 4 }]}>
              • {line}
            </Text>
          ))}
          {result.urgency === "high" && (
            <Button
              label="Call 112 (Emergency)"
              variant="danger"
              onPress={() => void Linking.openURL("tel:112").catch(() => undefined)}
              style={{ marginTop: 12, marginBottom: 4 }}
            />
          )}
          <Text style={[styles.muted, { marginTop: 10 }]}>
            {result.disclaimer || DISCLAIMER_TRIAGE}
          </Text>
        </View>
      )}
      <Banner
        tone="warn"
        icon={<TriangleAlert size={19} color={colors.warnInk} style={{ marginTop: 1 }} />}
      >
        {EMERGENCY_SHORT}
      </Banner>
      <Disclaimer text={DISCLAIMER_TRIAGE} />
    </ScrollView>
  );
}

/* ---------------- Medications ---------------- */

type Medication = {
  _id: string;
  name?: string;
  dose?: string;
  frequency?: string;
  status?: string;
  source?: string;
};

export function MedsScreen() {
  useMobileColorScheme();
  const [meds, setMeds] = useState<Medication[] | null>(null);
  const [error, setError] = useState("");
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(async () => {
    setError("");
    try {
      const d = await api.get<{ medications: Medication[] }>("/api/meds");
      setMeds(d.medications ?? []);
    } catch (e) {
      setError(errText(e));
    }
  }, []);

  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    await load();
    setRefreshing(false);
  }, [load]);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: colors.bg }}
      contentContainerStyle={{ padding: 18, paddingBottom: 36 }}
      refreshControl={
        <RefreshControl
          refreshing={refreshing}
          onRefresh={onRefresh}
          tintColor={colors.brand}
          colors={[colors.brand]}
        />
      }
    >
      <PageWash />
      <SectionTitle>Medicines found in reports</SectionTitle>
      <Text style={[styles.muted, { marginBottom: 10 }]}>
        Confirm OCR-derived entries against the prescription or packaging.
      </Text>
      {!!error && (
        <View style={{ marginBottom: 12 }}>
          <Banner tone="danger">{error}</Banner>
          <Button label="Retry" variant="ghost" onPress={() => void load()} />
        </View>
      )}
      {meds === null && !error && <LoadingRows />}
      {(meds ?? []).map((m) => (
        <View
          key={m._id}
          style={[styles.card, { flexDirection: "row", gap: 14, alignItems: "center" }]}
        >
          <IconBadge icon={Pill} tint="#ede9fe" ink="#6d28d9" />
          <View style={{ flex: 1 }}>
            <Text style={{ fontFamily: fonts.semiBody, fontSize: 16, color: colors.ink }}>
              {m.name || "Medicine"}
            </Text>
            {!!(m.dose || m.frequency) && (
              <Text style={styles.muted}>{[m.dose, m.frequency].filter(Boolean).join(" · ")}</Text>
            )}
            <Text style={styles.muted}>
              {[m.status ? `Status: ${m.status}` : null, m.source ? `source: ${m.source}` : null]
                .filter(Boolean)
                .join(" · ")}
            </Text>
          </View>
        </View>
      ))}
      {meds !== null && meds.length === 0 && (
        <View style={styles.card}>
          <EmptyState
            icon={Pill}
            title="No medicines recorded"
            body="Upload a report that lists medicines to build your record automatically."
          />
        </View>
      )}
      <Disclaimer text={DISCLAIMER_MEDS} />
    </ScrollView>
  );
}

/* ---------------- Learn ---------------- */

type EduCard = { _id: string; title?: string; summary?: string };

export function LearnScreen() {
  useMobileColorScheme();
  const [cards, setCards] = useState<EduCard[] | null>(null);
  const [error, setError] = useState("");
  const [upgradeRequired, setUpgradeRequired] = useState(false);
  const [upgradeUrl, setUpgradeUrl] = useState<string | undefined>();
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(async () => {
    setError("");
    setUpgradeRequired(false);
    setUpgradeUrl(undefined);
    try {
      const d = await api.get<{ cards: EduCard[] }>("/api/education");
      setCards(d.cards ?? []);
    } catch (e) {
      if (e instanceof ApiError && e.status === 402) {
        setUpgradeRequired(true);
        setUpgradeUrl(e.upgradeUrl);
      }
      setError(errText(e));
    }
  }, []);

  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    await load();
    setRefreshing(false);
  }, [load]);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: colors.bg }}
      contentContainerStyle={{ padding: 18, paddingBottom: 36 }}
      refreshControl={
        <RefreshControl
          refreshing={refreshing}
          onRefresh={onRefresh}
          tintColor={colors.brand}
          colors={[colors.brand]}
        />
      }
    >
      <PageWash />
      <SectionTitle>Topics to understand before your visit</SectionTitle>
      <Text style={[styles.muted, { marginBottom: 10 }]}>
        Short, general explanations linked to findings present in your reports.
      </Text>
      {!!error && (
        <View style={{ marginBottom: 12 }}>
          <Banner tone={upgradeRequired ? "warn" : "danger"}>{error}</Banner>
          {upgradeRequired ? (
            <Button
              label="Compare plans on web"
              variant="ghost"
              onPress={() =>
                void Linking.openURL(safeUpgradeUrl(WEB_APP_URL, upgradeUrl)).catch(() => undefined)
              }
            />
          ) : (
            <Button label="Retry" variant="ghost" onPress={() => void load()} />
          )}
        </View>
      )}
      {cards === null && !error && <LoadingRows />}
      {(cards ?? []).map((c) => (
        <View key={c._id} style={styles.card}>
          <View style={{ flexDirection: "row", gap: 12, alignItems: "flex-start" }}>
            <IconBadge icon={BookOpen} tint="#ffe4e6" ink="#9f1239" size={40} />
            <View style={{ flex: 1 }}>
              <Text style={styles.h2}>{c.title}</Text>
              <Text style={styles.body}>{c.summary}</Text>
            </View>
          </View>
        </View>
      ))}
      {cards !== null && cards.length === 0 && (
        <View style={styles.card}>
          <EmptyState
            icon={BookOpen}
            title="No topics yet"
            body="Topics appear after a report with an out-of-range result is processed."
          />
        </View>
      )}
      <Disclaimer text={DISCLAIMER_LEARN} />
    </ScrollView>
  );
}

/* ---------------- Trends ---------------- */

type LabRow = {
  id?: string;
  _id?: string;
  test?: string;
  canonicalName?: string | null;
  value?: number | string;
  unit?: string | null;
  refMin?: number | null;
  refMax?: number | null;
  refText?: string | null;
  referenceRangeSource?: string | null;
  seriesKey?: string;
  date?: string;
};

function safeDateTime(value?: string): number {
  if (!value) return 0;
  const t = new Date(value).getTime();
  return Number.isFinite(t) ? t : 0;
}

function safeShortDate(value?: string): string {
  if (!value) return "";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

export function TrendsScreen() {
  useMobileColorScheme();
  const [groups, setGroups] = useState<Array<{
    key: string;
    label: string;
    unit: string | null;
    labs: LabRow[];
  }> | null>(null);
  const [error, setError] = useState("");
  const [upgradeRequired, setUpgradeRequired] = useState(false);
  const [upgradeUrl, setUpgradeUrl] = useState<string | undefined>();
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(async () => {
    setError("");
    setUpgradeRequired(false);
    setUpgradeUrl(undefined);
    try {
      const allLabs = await fetchAllLabs<LabRow>();
      // Group by server seriesKey (one analyte in one unit — never mix mg/dL and mmol/L).
      const byKey = new Map<string, { label: string; unit: string | null; labs: LabRow[] }>();
      for (const lab of allLabs) {
        const label = lab.canonicalName || lab.test || "Result";
        const unit = lab.unit ?? null;
        const key = lab.seriesKey || `${label}|${unit ?? ""}`;
        const existing = byKey.get(key) ?? { label, unit, labs: [] };
        existing.labs.push(lab);
        byKey.set(key, existing);
      }
      // Sort each series chronologically ascending so the latest 5 appear left-to-right.
      const sorted = [...byKey.entries()].map(([key, g]) => ({
        key,
        label: g.label,
        unit: g.unit,
        labs: [...g.labs].sort((a, b) => safeDateTime(a.date) - safeDateTime(b.date)),
      }));
      setGroups(sorted);
    } catch (e) {
      if (e instanceof ApiError && e.status === 402) {
        setUpgradeRequired(true);
        setUpgradeUrl(e.upgradeUrl);
      }
      setError(errText(e));
    }
  }, []);

  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    await load();
    setRefreshing(false);
  }, [load]);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: colors.bg }}
      contentContainerStyle={{ padding: 18, paddingBottom: 36 }}
      refreshControl={
        <RefreshControl
          refreshing={refreshing}
          onRefresh={onRefresh}
          tintColor={colors.brand}
          colors={[colors.brand]}
        />
      }
    >
      <PageWash />
      <SectionTitle>Lab trends</SectionTitle>
      <Text style={[styles.muted, { marginBottom: 10 }]}>
        Compare repeated measurements. Each series is one test in one unit, with the range your lab
        printed alongside each point.
      </Text>
      {!!error && (
        <View style={{ marginBottom: 14 }}>
          {upgradeRequired ? (
            <View style={styles.warnBox}>
              <Text style={[styles.body, { fontFamily: fonts.displayBold, marginBottom: 4 }]}>
                See your values move over time
              </Text>
              <Text style={styles.body}>{error}</Text>
              <Button
                label="Compare plans on web"
                onPress={() =>
                  void Linking.openURL(safeUpgradeUrl(WEB_APP_URL, upgradeUrl)).catch(
                    () => undefined,
                  )
                }
                style={{ marginTop: 12, marginBottom: 0 }}
              />
            </View>
          ) : (
            <>
              <Banner tone="danger">{error}</Banner>
              <Button label="Retry" variant="ghost" onPress={() => void load()} />
            </>
          )}
        </View>
      )}
      {groups === null && !error && <LoadingRows />}
      {groups !== null && groups.length === 0 && (
        <View style={styles.card}>
          <EmptyState
            icon={TrendingUp}
            title="No structured lab results yet"
            body="Upload a lab report to begin tracking repeated values over time."
          />
        </View>
      )}
      {(groups ?? []).map((g) => {
        const points = g.labs.slice(-5);
        const numeric = points.map((l) =>
          typeof l.value === "number" ? l.value : Number(l.value),
        );
        const allNumeric = numeric.every((n) => Number.isFinite(n));
        const allBounds = points.flatMap((p) => {
          const out: number[] = [];
          const val = typeof p.value === "number" ? p.value : Number(p.value);
          if (Number.isFinite(val)) out.push(val);
          if (p.referenceRangeSource !== "not_provided") {
            if (typeof p.refMin === "number" && Number.isFinite(p.refMin)) out.push(p.refMin);
            if (typeof p.refMax === "number" && Number.isFinite(p.refMax)) out.push(p.refMax);
          }
          return out;
        });
        const lo = allBounds.length > 0 ? Math.min(...allBounds) : 0;
        const hi = allBounds.length > 0 ? Math.max(...allBounds) : 1;
        const span = hi - lo || 1;
        return (
          <View key={g.key} style={styles.card}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 10, marginBottom: 12 }}>
              <IconBadge icon={TrendingUp} tint="#dcfce7" ink="#15803d" size={38} />
              <View style={{ flex: 1 }}>
                <Text style={[styles.h2, { marginBottom: 0 }]}>{g.label}</Text>
                <Text style={styles.muted}>
                  {g.unit ? `Unit: ${g.unit}` : "Reported unit"}
                  {g.labs.length > 5 ? ` · Latest 5 of ${g.labs.length}` : ""}
                </Text>
              </View>
            </View>
            {allNumeric && points.length > 1 && (
              <View
                style={{
                  flexDirection: "row",
                  alignItems: "flex-end",
                  gap: 8,
                  height: 70,
                  marginBottom: 14,
                }}
              >
                {numeric.map((n, i) => {
                  const pt = points[i];
                  const hasBand =
                    pt?.referenceRangeSource !== "not_provided" &&
                    typeof pt?.refMin === "number" &&
                    typeof pt?.refMax === "number";
                  const barHeight = Math.max(10, Math.round(((n - lo) / span) * 44) + 10);
                  const bandBottom = hasBand ? Math.round(((pt.refMin! - lo) / span) * 44) + 10 : 0;
                  const bandHeight = hasBand
                    ? Math.max(4, Math.round(((pt.refMax! - pt.refMin!) / span) * 44))
                    : 0;
                  return (
                    <View key={i} style={{ flex: 1, alignItems: "center", gap: 5 }}>
                      <View
                        style={{
                          width: "100%",
                          maxWidth: 34,
                          height: 54,
                          justifyContent: "flex-end",
                          position: "relative",
                        }}
                      >
                        {hasBand && (
                          <View
                            style={{
                              position: "absolute",
                              left: 0,
                              right: 0,
                              bottom: bandBottom,
                              height: bandHeight,
                              backgroundColor: colors.brandTint,
                              borderRadius: 4,
                            }}
                          />
                        )}
                        <View
                          style={{
                            width: "100%",
                            height: barHeight,
                            borderRadius: 8,
                            backgroundColor:
                              i === numeric.length - 1 ? colors.brand : colors.brandTint2,
                            opacity: 0.9,
                          }}
                        />
                      </View>
                      <Text style={{ fontFamily: fonts.medium, fontSize: 10, color: colors.muted }}>
                        {safeShortDate(pt?.date)}
                      </Text>
                    </View>
                  );
                })}
              </View>
            )}
            {points.map((lab, i) => {
              const hasRange =
                lab.referenceRangeSource !== "not_provided" &&
                (Boolean(lab.refText) || lab.refMin != null || lab.refMax != null);
              const rangeLabel = hasRange
                ? lab.refText ||
                  `${lab.refMin ?? "…"}–${lab.refMax ?? "…"} ${lab.unit ?? ""}`.trim()
                : "not provided by the lab";
              const formattedDay =
                lab.date && !Number.isNaN(new Date(lab.date).getTime())
                  ? new Date(lab.date).toLocaleDateString()
                  : "—";
              return (
                <View
                  key={lab.id ?? lab._id ?? i}
                  style={{
                    flexDirection: "row",
                    justifyContent: "space-between",
                    alignItems: "center",
                    paddingVertical: 7,
                    borderTopWidth: i === 0 ? 0 : 1,
                    borderTopColor: colors.line,
                  }}
                >
                  <View>
                    <Text style={styles.muted}>{formattedDay}</Text>
                    <Text style={{ fontFamily: fonts.body, fontSize: 11.5, color: colors.faint }}>
                      Range: {rangeLabel}
                    </Text>
                  </View>
                  <Text style={{ fontFamily: fonts.semiBody, fontSize: 15, color: colors.ink }}>
                    {String(lab.value ?? "")} {lab.unit ?? ""}
                  </Text>
                </View>
              );
            })}
          </View>
        );
      })}
      <Disclaimer text={DISCLAIMER_TRENDS} />
    </ScrollView>
  );
}

/* ---------------- Reminders ---------------- */

type Reminder = {
  id?: string;
  bundleId: string;
  intervalMonths: number;
  enabled?: boolean;
  lastReportDay?: string | null;
  nextDueDay?: string | null;
};
type RemindersData = {
  reminders: Reminder[];
  bundles: Array<{ id: string; label: string }>;
  intervals: number[];
  emailEnabled?: boolean;
};

export function RemindersScreen() {
  useMobileColorScheme();
  const [data, setData] = useState<RemindersData | null>(null);
  const [error, setError] = useState("");
  const [savingIds, setSavingIds] = useState<string[]>([]);
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(async () => {
    setError("");
    try {
      setData(await api.get<RemindersData>("/api/reminders"));
    } catch (e) {
      setError(errText(e));
    }
  }, []);

  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    await load();
    setRefreshing(false);
  }, [load]);

  useEffect(() => {
    void load();
  }, [load]);

  async function save(bundleId: string, intervalMonths: number, enabled: boolean) {
    if (savingIds.includes(bundleId)) return;
    setError("");
    setSavingIds((prev) => [...prev, bundleId]);
    try {
      await api.post("/api/reminders", { bundleId, intervalMonths, enabled });
      await load();
    } catch (e) {
      setError(errText(e));
    } finally {
      setSavingIds((prev) => prev.filter((id) => id !== bundleId));
    }
  }

  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: colors.bg }}
      contentContainerStyle={{ padding: 18, paddingBottom: 36 }}
      refreshControl={
        <RefreshControl
          refreshing={refreshing}
          onRefresh={onRefresh}
          tintColor={colors.brand}
          colors={[colors.brand]}
        />
      }
    >
      <PageWash />
      <SectionTitle>Retest reminders</SectionTitle>
      <Text style={[styles.muted, { marginBottom: 10 }]}>
        Choose how often you want a reminder to retest. These are reminders you set; your doctor can
        advise how often to retest.
      </Text>
      {!!error && (
        <View style={{ marginBottom: 12 }}>
          <Banner tone="danger">{error}</Banner>
          {!data && <Button label="Retry" variant="ghost" onPress={() => void load()} />}
        </View>
      )}
      {data === null && !error && <ActivityIndicator color={colors.brand} />}
      {(data?.bundles ?? []).map((bundle) => {
        const current = data?.reminders.find((r) => r.bundleId === bundle.id);
        const interval = current?.intervalMonths ?? 6;
        const enabled = current?.enabled ?? false;
        return (
          <View key={bundle.id} style={styles.card}>
            <View
              style={{
                flexDirection: "row",
                justifyContent: "space-between",
                alignItems: "center",
              }}
            >
              <Text style={styles.h2}>{bundle.label}</Text>
              <Switch
                accessibilityLabel={`${bundle.label} reminder`}
                value={enabled}
                disabled={savingIds.includes(bundle.id)}
                onValueChange={(v) => void save(bundle.id, interval, v)}
                trackColor={{ true: colors.brand, false: colors.track }}
                thumbColor="#fff"
              />
            </View>
            {!!current?.nextDueDay && (
              <Text style={styles.muted}>
                Next reminder around {current.nextDueDay}
                {current.lastReportDay ? ` (last report ${current.lastReportDay})` : ""}
              </Text>
            )}
            <View style={{ flexDirection: "row", gap: 8, marginTop: 12, flexWrap: "wrap" }}>
              {(data?.intervals ?? [3, 6, 12]).map((months) => (
                <SelectChip
                  key={months}
                  label={`every ${months} months`}
                  active={interval === months}
                  onPress={() => {
                    if (!savingIds.includes(bundle.id)) void save(bundle.id, months, enabled);
                  }}
                />
              ))}
            </View>
          </View>
        );
      })}
      {data?.emailEnabled === false && (
        <Banner tone="warn">
          Email sending is not enabled on this deployment yet, so your reminders are saved but no
          reminder emails are sent.
        </Banner>
      )}
      <Disclaimer text={DISCLAIMER_RECORDS} />
    </ScrollView>
  );
}

/* ---------------- Appointments ---------------- */

const APPOINTMENT_TYPES = [
  { id: "check-up", label: "Check-up" },
  { id: "follow-up", label: "Follow-up" },
  { id: "consultation", label: "Consultation" },
  { id: "procedure", label: "Procedure" },
  { id: "lab-work", label: "Lab Work" },
  { id: "specialist", label: "Specialist Visit" },
] as const;

type Appointment = {
  _id: string;
  providerId?: string;
  appointmentType?: string;
  date?: string;
  time?: string;
  status?: string;
  reason?: string;
};
type Provider = { id: string; name?: string; specialty?: string };

export function AppointmentsScreen() {
  useMobileColorScheme();
  const [items, setItems] = useState<Appointment[] | null>(null);
  const [providers, setProviders] = useState<Provider[] | null>(null);
  const [providersError, setProvidersError] = useState("");
  const [typeId, setTypeId] = useState<string>("check-up");
  const [date, setDate] = useState(() => istDateIso(1));
  const [providerId, setProviderId] = useState("");
  const [slots, setSlots] = useState<Array<{ value: string; label: string }>>([]);
  const [loadingSlots, setLoadingSlots] = useState(false);
  const [time, setTime] = useState("");
  const [reason, setReason] = useState("");
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [rowBusyIds, setRowBusyIds] = useState<string[]>([]);
  const [refreshing, setRefreshing] = useState(false);
  const slotReqIdRef = useRef(0);

  const load = useCallback(async () => {
    setError("");
    setProvidersError("");
    const [apptRes, provRes] = await Promise.allSettled([
      api.get<{ appointments: Appointment[] }>("/api/appointments"),
      api.get<{ providers: Provider[] }>("/api/providers"),
    ]);

    if (apptRes.status === "fulfilled") {
      setItems(apptRes.value.appointments ?? []);
    } else {
      setError(errText(apptRes.reason));
    }

    if (provRes.status === "fulfilled") {
      setProviders((provRes.value.providers ?? []).filter((p) => p?.id));
    } else {
      setProviders([]);
      setProvidersError("Could not load physicians. Tap Retry to try again.");
    }
  }, []);

  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    await load();
    setRefreshing(false);
  }, [load]);

  useEffect(() => {
    void load();
  }, [load]);

  const loadSlots = useCallback(
    async (pid: string, forDate: string, opts?: { preserveNotice?: boolean }) => {
      const reqId = ++slotReqIdRef.current;
      setSlots([]);
      setTime("");
      if (!opts?.preserveNotice) setNotice("");
      if (!pid || !/^\d{4}-\d{2}-\d{2}$/.test(forDate)) {
        setLoadingSlots(false);
        return;
      }
      setLoadingSlots(true);
      try {
        const data = await api.get<{
          date?: string;
          availability?: Record<
            string,
            { timeSlots?: Array<{ time: string; label: string; available: boolean }> }
          >;
        }>(
          `/api/availability?providerId=${encodeURIComponent(pid)}&date=${encodeURIComponent(forDate)}&seek=1`,
        );
        if (reqId !== slotReqIdRef.current) return;
        const resolved = data.date && data.date !== forDate ? data.date : forDate;
        if (data.date && data.date !== forDate) {
          setDate(data.date);
          if (!opts?.preserveNotice) {
            setNotice(
              `No slots on ${forDate} — showing ${data.date}, the next day this doctor is available. Change the date to search from another day.`,
            );
          }
        }
        const list = (data.availability?.[resolved]?.timeSlots ?? [])
          .filter((s) => s.available)
          .map((s) => ({ value: s.time, label: s.label }));
        setSlots(list);
      } catch (e) {
        if (reqId === slotReqIdRef.current) setError(errText(e));
      } finally {
        if (reqId === slotReqIdRef.current) setLoadingSlots(false);
      }
    },
    [],
  );

  function onDateChange(next: string) {
    setDate(next);
    setSlots([]);
    setTime("");
    setNotice("");
    if (providerId && /^\d{4}-\d{2}-\d{2}$/.test(next)) {
      void loadSlots(providerId, next);
    }
  }

  async function book() {
    if (busy) return;
    if (!providerId) return setError("Select a physician.");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date))
      return setError("Use YYYY-MM-DD for the appointment date.");
    if (!time) return setError("Select a time slot.");
    if (reason.trim().length < 10) return setError("Add a short reason (at least 10 characters).");
    setBusy(true);
    setError("");
    try {
      await api.post("/api/appointments", {
        providerId,
        appointmentType: typeId,
        date,
        time,
        reason: reason.trim(),
      });
      setNotice("Appointment scheduled successfully!");
      setReason("");
      setTime("");
      await load();
      await loadSlots(providerId, date, { preserveNotice: true });
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(false);
    }
  }

  async function commitStatus(id: string, status: string) {
    if (rowBusyIds.includes(id)) return;
    setRowBusyIds((prev) => [...prev, id]);
    setError("");
    try {
      await api.patch("/api/appointments", { id, status });
      await load();
    } catch (e) {
      setError(errText(e));
    } finally {
      setRowBusyIds((prev) => prev.filter((x) => x !== id));
    }
  }

  function confirmStatus(id: string, status: "attended" | "cancelled") {
    if (rowBusyIds.includes(id)) return;
    Alert.alert(
      status === "cancelled" ? "Cancel appointment?" : "Mark appointment attended?",
      status === "cancelled"
        ? "This frees the slot and marks your appointment as cancelled."
        : "Record that you attended this visit.",
      [
        { text: "Back", style: "cancel" },
        {
          text: status === "cancelled" ? "Yes, cancel" : "Mark attended",
          style: status === "cancelled" ? "destructive" : "default",
          onPress: () => void commitStatus(id, status),
        },
      ],
    );
  }

  const providerName = (id?: string) =>
    (providers ?? []).find((p) => p.id === id)?.name || id || "Doctor";

  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: colors.bg }}
      contentContainerStyle={{ padding: 18, paddingBottom: 36 }}
      keyboardShouldPersistTaps="handled"
      refreshControl={
        <RefreshControl
          refreshing={refreshing}
          onRefresh={onRefresh}
          tintColor={colors.brand}
          colors={[colors.brand]}
        />
      }
    >
      <PageWash />
      <SectionTitle>Medical Appointments</SectionTitle>
      {!!error && (
        <View style={{ marginBottom: 12 }}>
          <Banner tone="danger">{error}</Banner>
          {items === null && <Button label="Retry" variant="ghost" onPress={() => void load()} />}
        </View>
      )}
      {!!notice && <Banner tone="ok">{notice}</Banner>}

      <Text style={styles.h2}>Schedule</Text>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, marginBottom: 14 }}>
        {APPOINTMENT_TYPES.map((t) => (
          <SelectChip
            key={t.id}
            label={t.label}
            active={typeId === t.id}
            onPress={() => setTypeId(t.id)}
          />
        ))}
      </View>
      <TextInput
        style={styles.input}
        value={date}
        onChangeText={onDateChange}
        placeholder="Date YYYY-MM-DD"
        placeholderTextColor={colors.faint}
        autoCapitalize="none"
      />
      <Text style={[styles.muted, { marginBottom: 6 }]}>Physician</Text>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, marginBottom: 10 }}>
        {providers === null && <Text style={styles.muted}>Loading physicians…</Text>}
        {(providers ?? []).map((p) => (
          <SelectChip
            key={p.id}
            label={`${p.name || p.id}${p.specialty ? ` — ${p.specialty}` : ""}`}
            active={providerId === p.id}
            onPress={() => {
              setProviderId(p.id);
              void loadSlots(p.id, date);
            }}
          />
        ))}
        {providers !== null && providers.length === 0 && (
          <View style={{ width: "100%" }}>
            <Text style={[styles.muted, { marginBottom: 8 }]}>
              {providersError || "No physicians are available right now."}
            </Text>
            <Button label="Retry" variant="ghost" onPress={() => void load()} />
          </View>
        )}
      </View>
      <Text style={[styles.muted, { marginBottom: 6 }]}>Available time</Text>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, marginBottom: 10 }}>
        {loadingSlots && <ActivityIndicator color={colors.brand} />}
        {slots.map((s) => (
          <SelectChip
            key={s.value}
            label={s.label}
            active={time === s.value}
            onPress={() => setTime(s.value)}
          />
        ))}
        {providerId && !loadingSlots && slots.length === 0 && (
          <Text style={styles.muted}>No slots — pick another date or doctor.</Text>
        )}
      </View>
      <TextInput
        style={styles.input}
        value={reason}
        onChangeText={setReason}
        placeholder="Reason for visit (at least 10 characters)"
        placeholderTextColor={colors.faint}
      />
      <Button label={busy ? "Scheduling…" : "Schedule Appointment"} loading={busy} onPress={book} />

      <Text style={[styles.h2, { marginTop: 8 }]}>Your Appointments</Text>
      {items === null && !error && <ActivityIndicator color={colors.brand} />}
      {(items ?? []).map((a) => (
        <View key={a._id} style={styles.card}>
          <Text style={styles.body}>
            {a.date ?? ""} {a.time ?? ""} · {providerName(a.providerId)} ·{" "}
            {APPOINTMENT_TYPES.find((t) => t.id === a.appointmentType)?.label ||
              a.appointmentType ||
              ""}
          </Text>
          <Text style={[styles.muted, { marginTop: 2 }]}>
            Status: {a.status === "completed" ? "attended" : a.status || "scheduled"}
          </Text>
          {!!a.reason && <Text style={[styles.muted, { marginTop: 2 }]}>{a.reason}</Text>}
          {a.status === "scheduled" && (
            <View style={{ flexDirection: "row", gap: 8, marginTop: 12 }}>
              <TouchableOpacity
                disabled={rowBusyIds.includes(a._id)}
                style={[
                  styles.buttonGhost,
                  { flex: 1, marginBottom: 0, opacity: rowBusyIds.includes(a._id) ? 0.5 : 1 },
                ]}
                onPress={() => confirmStatus(a._id, "attended")}
              >
                <Text style={styles.buttonGhostText}>Mark attended</Text>
              </TouchableOpacity>
              <TouchableOpacity
                disabled={rowBusyIds.includes(a._id)}
                style={[
                  styles.buttonGhost,
                  {
                    flex: 1,
                    marginBottom: 0,
                    borderColor: colors.dangerLine,
                    opacity: rowBusyIds.includes(a._id) ? 0.5 : 1,
                  },
                ]}
                onPress={() => confirmStatus(a._id, "cancelled")}
              >
                <Text style={[styles.buttonGhostText, { color: colors.danger }]}>Cancel</Text>
              </TouchableOpacity>
            </View>
          )}
        </View>
      ))}
      {items !== null && items.length === 0 && (
        <View style={styles.card}>
          <Text style={styles.body}>No appointments yet.</Text>
        </View>
      )}
      <Disclaimer text={DISCLAIMER_RECORDS} />
    </ScrollView>
  );
}

/* ---------------- Voice ---------------- */

export function VoiceScreen() {
  useMobileColorScheme();
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [text, setText] = useState("");
  const [isError, setIsError] = useState(false);

  async function checkAccess() {
    setBusy(true);
    setText("");
    setIsError(false);
    try {
      // Read-only preflight: never allocates a worker lease or charges budget.
      const data = await api.get<{
        available?: boolean;
        remainingSeconds?: number;
        maxSeconds?: number;
        reason?: string;
        error?: string;
      }>("/api/voice/session");
      if (data.available === false) {
        setIsError(true);
        setText(data.error || "Voice assistant is temporarily unavailable on this deployment.");
      } else {
        const mins =
          typeof data.remainingSeconds === "number"
            ? ` (~${Math.max(1, Math.round(data.remainingSeconds / 60))} min remaining this month)`
            : "";
        setText(
          `Voice assistant is available${mins}. Full hands-free voice runs on the web app; Live Camera + Voice works right here.`,
        );
      }
    } catch (e) {
      setIsError(true);
      setText(errText(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: colors.bg }}
      contentContainerStyle={{ padding: 18, paddingBottom: 36 }}
    >
      <PageWash />
      <SectionTitle>Talk through your health record</SectionTitle>
      <Text style={[styles.muted, { marginBottom: 10 }]}>
        Ask about saved reports, lab trends, medications, or upcoming visits.
      </Text>
      <View style={{ alignItems: "center", paddingVertical: 18 }}>
        <View
          style={{
            width: 104,
            height: 104,
            borderRadius: 52,
            backgroundColor: colors.brand,
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          <Mic size={42} color="#fff" />
        </View>
      </View>
      <Button label="Open Live Camera + Voice" onPress={() => router.push("/more/live" as Href)} />
      <Button
        label={busy ? "Checking voice access…" : "Check voice availability"}
        variant="ghost"
        loading={busy}
        onPress={checkAccess}
      />
      <Button
        label="Open Voice Assistant on web"
        variant="ghost"
        onPress={() =>
          void Linking.openURL(`${WEB_APP_URL}/dashboard/voice`).catch(() => undefined)
        }
      />
      <Button
        label="Use Record Chat instead"
        variant="ghost"
        onPress={() => router.push("/chat" as Href)}
      />
      {!!text && <Banner tone={isError ? "danger" : "ok"}>{text}</Banner>}
      <Text style={[styles.muted, { marginTop: 8 }]}>
        Information only. This AI does not replace a doctor or diagnosis. Not for emergencies. Call
        112 (India) or local emergency services for immediate danger.
      </Text>
    </ScrollView>
  );
}

/* ---------------- Lab API keys ---------------- */

type ApiKeyRow = {
  _id?: string;
  name?: string;
  prefix?: string;
  monthlyUsage?: number;
  quota?: number;
  createdAt?: string;
};

export function ApiKeysScreen() {
  useMobileColorScheme();
  const [keys, setKeys] = useState<ApiKeyRow[] | null>(null);
  const [name, setName] = useState("");
  const [createdKey, setCreatedKey] = useState("");
  const [creating, setCreating] = useState(false);
  const [revokingId, setRevokingId] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [upgradeRequired, setUpgradeRequired] = useState(false);
  const [upgradeUrl, setUpgradeUrl] = useState<string | undefined>();
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(async () => {
    setError("");
    setUpgradeRequired(false);
    setUpgradeUrl(undefined);
    try {
      const data = await api.get<{ apiKeys?: ApiKeyRow[]; keys?: ApiKeyRow[] }>("/api/api-keys");
      setKeys(data.apiKeys ?? data.keys ?? []);
    } catch (e) {
      if (e instanceof ApiError && e.status === 402) {
        setUpgradeRequired(true);
        setUpgradeUrl(e.upgradeUrl);
      }
      setError(errText(e));
    }
  }, []);

  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    await load();
    setRefreshing(false);
  }, [load]);

  useEffect(() => {
    void load();
  }, [load]);

  async function create() {
    if (creating) return;
    if (!name.trim()) {
      setError("Enter a name for the API key.");
      return;
    }
    setCreating(true);
    setError("");
    setCreatedKey("");
    try {
      const data = await api.post<{ apiKey?: string; key?: string }>("/api/api-keys", {
        name: name.trim(),
      });
      const secret = data.apiKey || data.key || "";
      setCreatedKey(secret);
      setName("");
      await load();
    } catch (e) {
      setError(errText(e));
    } finally {
      setCreating(false);
    }
  }

  async function commitRevoke(id: string) {
    if (revokingId) return;
    setRevokingId(id);
    setError("");
    try {
      await api.delete(`/api/api-keys?id=${encodeURIComponent(id)}`);
      await load();
    } catch (e) {
      setError(errText(e));
    } finally {
      setRevokingId(null);
    }
  }

  function confirmRevoke(k: ApiKeyRow) {
    if (!k._id || revokingId) return;
    Alert.alert(
      "Revoke API key?",
      `Revoking "${k.name || "API key"}" immediately stops any integration using it.`,
      [
        { text: "Cancel", style: "cancel" },
        { text: "Revoke", style: "destructive", onPress: () => void commitRevoke(k._id as string) },
      ],
    );
  }

  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: colors.bg }}
      contentContainerStyle={{ padding: 18, paddingBottom: 36 }}
      keyboardShouldPersistTaps="handled"
      refreshControl={
        <RefreshControl
          refreshing={refreshing}
          onRefresh={onRefresh}
          tintColor={colors.brand}
          colors={[colors.brand]}
        />
      }
    >
      <PageWash />
      <SectionTitle>Developer dashboard</SectionTitle>
      <Text style={[styles.muted, { marginBottom: 10 }]}>
        Manage API keys for the Lab Structure API. Keys are shown once — copy or share them
        immediately.
      </Text>
      {!!error && (
        <View style={{ marginBottom: 12 }}>
          <Banner tone={upgradeRequired ? "warn" : "danger"}>{error}</Banner>
          {upgradeRequired ? (
            <Button
              label="Compare plans on web"
              variant="ghost"
              onPress={() =>
                void Linking.openURL(safeUpgradeUrl(WEB_APP_URL, upgradeUrl)).catch(() => undefined)
              }
            />
          ) : (
            <Button label="Retry" variant="ghost" onPress={() => void load()} />
          )}
        </View>
      )}
      {!!createdKey && (
        <View style={{ marginBottom: 14 }}>
          <Banner tone="warn">
            <Text
              selectable
              style={{ fontFamily: fonts.medium, fontSize: 13.5, color: colors.warnInk }}
            >
              New key (shown once): {createdKey}
            </Text>
          </Banner>
          <Button
            label="Copy / share key"
            variant="ghost"
            onPress={() => void Share.share({ message: createdKey }).catch(() => undefined)}
          />
        </View>
      )}
      {keys === null && !error && <ActivityIndicator color={colors.brand} />}
      {(keys ?? []).map((k, i) => (
        <View key={k._id ?? i} style={styles.card}>
          <Text style={styles.h2}>{k.name || "API key"}</Text>
          {!!k.prefix && (
            <Text style={styles.muted}>
              {k.prefix}…
              {typeof k.monthlyUsage === "number" && typeof k.quota === "number"
                ? ` · ${k.monthlyUsage}/${k.quota} requests`
                : ""}
            </Text>
          )}
          {!!k._id && (
            <Button
              label={revokingId === k._id ? "Revoking…" : "Revoke key"}
              variant="ghost"
              disabled={revokingId !== null}
              onPress={() => confirmRevoke(k)}
              style={{ marginTop: 10, marginBottom: 0 }}
            />
          )}
        </View>
      ))}
      {keys !== null && keys.length === 0 && !upgradeRequired && (
        <View style={styles.card}>
          <Text style={styles.body}>No active API keys.</Text>
        </View>
      )}
      {!upgradeRequired && (
        <>
          <TextInput
            style={styles.input}
            value={name}
            onChangeText={setName}
            placeholder="New key name"
            placeholderTextColor={colors.faint}
          />
          <Button
            label={creating ? "Creating…" : "Create key"}
            loading={creating}
            onPress={create}
            icon={<KeyRound size={17} color="#fff" />}
          />
        </>
      )}
    </ScrollView>
  );
}

/* ---------------- Profile ---------------- */

export function ProfileScreen() {
  useMobileColorScheme();
  const router = useRouter();
  const { user, isLoaded } = useUser();
  const [accountMeta, setAccountMeta] = useState<{
    plan?: string;
    reportQuota?: { used?: number; limit?: number | null };
    metrics?: { totalReports?: number; totalAppointments?: number };
  } | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const loadMeta = useCallback(async () => {
    try {
      const data = await api.get<{
        plan?: string;
        reportQuota?: { used?: number; limit?: number | null };
        metrics?: { totalReports?: number; totalAppointments?: number };
      }>("/api/user-data");
      setAccountMeta(data);
    } catch {
      /* Non-fatal: basic Clerk identity remains visible. */
    }
  }, []);

  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    await loadMeta();
    setRefreshing(false);
  }, [loadMeta]);

  useEffect(() => {
    void loadMeta();
  }, [loadMeta]);

  const email =
    user?.primaryEmailAddress?.emailAddress || user?.emailAddresses?.[0]?.emailAddress || "—";
  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: colors.bg }}
      contentContainerStyle={{ padding: 18, paddingBottom: 36 }}
      refreshControl={
        <RefreshControl
          refreshing={refreshing}
          onRefresh={onRefresh}
          tintColor={colors.brand}
          colors={[colors.brand]}
        />
      }
    >
      <PageWash />
      <SectionTitle>My Profile</SectionTitle>
      <Text style={[styles.muted, { marginBottom: 10 }]}>
        Review your account details and care activity.
      </Text>
      {!isLoaded ? (
        <ActivityIndicator color={colors.brand} />
      ) : (
        <Enter index={1}>
          <View
            style={{
              backgroundColor: colors.brandDeep,
              borderRadius: radius.xl,
              padding: 22,
              alignItems: "center",
              marginBottom: 14,
            }}
          >
            <View
              style={{
                width: 68,
                height: 68,
                borderRadius: 34,
                backgroundColor: "rgba(255,255,255,0.22)",
                borderWidth: 1.5,
                borderColor: "rgba(255,255,255,0.45)",
                alignItems: "center",
                justifyContent: "center",
                marginBottom: 12,
              }}
            >
              <Text style={{ fontFamily: fonts.displayBold, fontSize: 24, color: "#fff" }}>
                {initialsOf(user?.fullName, email)}
              </Text>
            </View>
            <Text
              style={{
                fontFamily: fonts.displayBold,
                fontSize: 19,
                color: "#fff",
                textAlign: "center",
              }}
            >
              {user?.fullName || "Not provided"}
            </Text>
            <Text
              style={{
                fontFamily: fonts.body,
                fontSize: 14,
                color: "rgba(255,255,255,0.9)",
                marginTop: 3,
                textAlign: "center",
              }}
            >
              {email}
            </Text>
          </View>
        </Enter>
      )}
      <View style={styles.card}>
        <Text style={styles.h2}>Account Information</Text>
        {!isLoaded ? (
          <ActivityIndicator color={colors.brand} />
        ) : (
          <>
            <Text style={styles.body}>Name: {user?.fullName || "Not provided"}</Text>
            <Text style={[styles.body, { marginTop: 8 }]}>Email: {email}</Text>
            {accountMeta?.plan && (
              <Text style={[styles.body, { marginTop: 8, textTransform: "capitalize" }]}>
                Plan: {accountMeta.plan}
                {accountMeta.reportQuota?.limit != null
                  ? ` (${accountMeta.reportQuota.used ?? 0}/${accountMeta.reportQuota.limit} uploads this month)`
                  : ""}
              </Text>
            )}
            {accountMeta?.metrics && (
              <Text style={[styles.muted, { marginTop: 6 }]}>
                {accountMeta.metrics.totalReports ?? 0} report(s) ·{" "}
                {accountMeta.metrics.totalAppointments ?? 0} appointment(s)
              </Text>
            )}
          </>
        )}
      </View>
      <Button
        label="Open Settings"
        variant="ghost"
        onPress={() => router.push("/more/settings" as Href)}
      />
      <Banner
        tone="info"
        icon={<HeartPulse size={19} color={colors.brand} style={{ marginTop: 1 }} />}
      >
        <Text style={[styles.muted, { color: colors.ink }]}>
          Your reports and profile are visible only to your signed-in account.
        </Text>
      </Banner>
      <Disclaimer text={DISCLAIMER_RECORDS} />
    </ScrollView>
  );
}
