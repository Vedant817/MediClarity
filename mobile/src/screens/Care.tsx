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
import { useUser } from "@clerk/expo";
import { api, ApiError } from "../api";
import { DISCLAIMER_AI, DISCLAIMER_RECORDS, EMERGENCY_SHORT, colors, styles } from "../theme";

function errText(err: unknown): string {
  return err instanceof ApiError ? err.message : String(err);
}

function SectionTitle({ children }: { children: string }) {
  return <Text style={styles.h1}>{children}</Text>;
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
  const [symptoms, setSymptoms] = useState("");
  const [age, setAge] = useState("");
  const [result, setResult] = useState<TriageResult | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit() {
    const list = symptoms
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    if (list.length === 0) {
      setError("Describe your symptoms, separated by commas.");
      return;
    }
    setBusy(true);
    setError("");
    setResult(null);
    try {
      const data = await api.post<TriageResult>("/api/triage", {
        symptoms: list,
        age: age.trim() ? Number(age) : undefined,
      });
      setResult(data);
    } catch (err) {
      setError(errText(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <ScrollView style={styles.screen} keyboardShouldPersistTaps="handled">
      <SectionTitle>Where should I take these findings?</SectionTitle>
      <Text style={[styles.muted, { marginBottom: 10 }]}>
        Describe symptoms in plain language. This directs care; it does not diagnose.
      </Text>
      <TextInput
        style={styles.input}
        value={symptoms}
        onChangeText={setSymptoms}
        placeholder="chest pain, shortness of breath"
      />
      <TextInput
        style={styles.input}
        value={age}
        onChangeText={setAge}
        placeholder="Age (optional)"
        keyboardType="number-pad"
      />
      <TouchableOpacity style={styles.button} onPress={submit} disabled={busy}>
        <Text style={styles.buttonText}>{busy ? "Checking…" : "Check care urgency"}</Text>
      </TouchableOpacity>
      {!!error && <Text style={styles.error}>{error}</Text>}
      {result && (
        <View style={styles.card}>
          <Text
            style={[styles.h2, { color: result.urgency === "high" ? colors.danger : colors.ink }]}
          >
            {(result.urgency ?? "").toUpperCase()} URGENCY
          </Text>
          <Text style={styles.body}>{result.timeframe}</Text>
          {!!result.specialist && <Text style={styles.body}>Route: {result.specialist}</Text>}
          {(result.redFlags ?? []).map((line, i) => (
            <Text key={i} style={styles.body}>
              • {line}
            </Text>
          ))}
          {(result.selfCare ?? []).map((line, i) => (
            <Text key={`s${i}`} style={styles.muted}>
              • {line}
            </Text>
          ))}
          <Text style={[styles.muted, { marginTop: 8 }]}>{result.disclaimer || DISCLAIMER_AI}</Text>
        </View>
      )}
      <Text style={[styles.muted, { marginTop: 8 }]}>{EMERGENCY_SHORT}</Text>
    </ScrollView>
  );
}

/* ---------------- Medications ---------------- */

type Medication = { _id: string; name?: string; frequency?: string; status?: string };

export function MedsScreen() {
  const [meds, setMeds] = useState<Medication[] | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    api
      .get<{ medications: Medication[] }>("/api/meds")
      .then((d) => setMeds(d.medications ?? []))
      .catch((e) => setError(errText(e)));
  }, []);

  return (
    <ScrollView style={styles.screen}>
      <SectionTitle>Medicines found in reports</SectionTitle>
      <Text style={[styles.muted, { marginBottom: 10 }]}>
        Confirm OCR-derived entries against the prescription or packaging.
      </Text>
      {!!error && <Text style={styles.error}>{error}</Text>}
      {meds === null && !error && <ActivityIndicator color={colors.brand} />}
      {(meds ?? []).map((m) => (
        <View key={m._id} style={styles.card}>
          <Text style={styles.body}>{m.name || "Medicine"}</Text>
          {!!m.frequency && <Text style={styles.muted}>{m.frequency}</Text>}
          {!!m.status && <Text style={styles.muted}>Status: {m.status}</Text>}
        </View>
      ))}
      {meds !== null && meds.length === 0 && (
        <View style={styles.card}>
          <Text style={styles.body}>No medicines found in your reports yet.</Text>
        </View>
      )}
      <Text style={[styles.muted, { marginTop: 8 }]}>{DISCLAIMER_RECORDS}</Text>
    </ScrollView>
  );
}

/* ---------------- Learn ---------------- */

type EduCard = { _id: string; title?: string; summary?: string };

export function LearnScreen() {
  const [cards, setCards] = useState<EduCard[] | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    api
      .get<{ cards: EduCard[] }>("/api/education")
      .then((d) => setCards(d.cards ?? []))
      .catch((e) => setError(errText(e)));
  }, []);

  return (
    <ScrollView style={styles.screen}>
      <SectionTitle>Topics to understand before your visit</SectionTitle>
      <Text style={[styles.muted, { marginBottom: 10 }]}>
        Short, general explanations linked to findings present in your reports.
      </Text>
      {!!error && <Text style={styles.error}>{error}</Text>}
      {cards === null && !error && <ActivityIndicator color={colors.brand} />}
      {(cards ?? []).map((c) => (
        <View key={c._id} style={styles.card}>
          <Text style={styles.h2}>{c.title}</Text>
          <Text style={styles.body}>{c.summary}</Text>
        </View>
      ))}
      {cards !== null && cards.length === 0 && (
        <View style={styles.card}>
          <Text style={styles.body}>
            No topics yet — they appear after a report with an out-of-range result is processed.
          </Text>
        </View>
      )}
      <Text style={[styles.muted, { marginTop: 8 }]}>{DISCLAIMER_AI}</Text>
    </ScrollView>
  );
}

/* ---------------- Trends ---------------- */

type LabRow = {
  _id?: string;
  test?: string;
  canonicalName?: string | null;
  value?: number | string;
  unit?: string | null;
  date?: string;
};

export function TrendsScreen() {
  const [groups, setGroups] = useState<Array<{ name: string; labs: LabRow[] }> | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    api
      .get<{ labs: LabRow[] }>("/api/labs")
      .then((d) => {
        const byName = new Map<string, LabRow[]>();
        for (const lab of d.labs ?? []) {
          const name = lab.canonicalName || lab.test || "Result";
          const arr = byName.get(name) ?? [];
          arr.push(lab);
          byName.set(name, arr);
        }
        setGroups([...byName.entries()].map(([name, labs]) => ({ name, labs })));
      })
      .catch((e) => setError(errText(e)));
  }, []);

  return (
    <ScrollView style={styles.screen}>
      <SectionTitle>Lab trends</SectionTitle>
      <Text style={[styles.muted, { marginBottom: 10 }]}>
        Compare repeated measurements. Each series is one test in one unit, with the range your lab
        printed alongside each point.
      </Text>
      {!!error && (
        <View style={styles.warnBox}>
          <Text style={[styles.body, { fontWeight: "700" }]}>See your values move over time</Text>
          <Text style={styles.body}>{error}</Text>
        </View>
      )}
      {groups === null && !error && <ActivityIndicator color={colors.brand} />}
      {(groups ?? []).map((g) => (
        <View key={g.name} style={styles.card}>
          <Text style={styles.h2}>{g.name}</Text>
          {g.labs.slice(-5).map((lab, i) => (
            <Text key={lab._id ?? i} style={styles.body}>
              {lab.date ? `${new Date(lab.date).toLocaleDateString()} · ` : ""}
              {String(lab.value ?? "")} {lab.unit ?? ""}
            </Text>
          ))}
        </View>
      ))}
      <Text style={[styles.muted, { marginTop: 8 }]}>{DISCLAIMER_RECORDS}</Text>
    </ScrollView>
  );
}

/* ---------------- Reminders ---------------- */

type Reminder = {
  id?: string;
  bundleId: string;
  intervalMonths: number;
  enabled?: boolean;
  nextDueDay?: string | null;
};
type RemindersData = {
  reminders: Reminder[];
  bundles: Array<{ id: string; label: string }>;
  intervals: number[];
};

export function RemindersScreen() {
  const [data, setData] = useState<RemindersData | null>(null);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    try {
      setData(await api.get<RemindersData>("/api/reminders"));
    } catch (e) {
      setError(errText(e));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function save(bundleId: string, intervalMonths: number, enabled: boolean) {
    setError("");
    try {
      await api.post("/api/reminders", { bundleId, intervalMonths, enabled });
      await load();
    } catch (e) {
      setError(errText(e));
    }
  }

  return (
    <ScrollView style={styles.screen}>
      <SectionTitle>Retest reminders</SectionTitle>
      <Text style={[styles.muted, { marginBottom: 10 }]}>
        Choose how often you want a reminder to retest. These are reminders you set; your doctor can
        advise how often to retest.
      </Text>
      {!!error && <Text style={styles.error}>{error}</Text>}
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
                value={enabled}
                onValueChange={(v) => void save(bundle.id, interval, v)}
                trackColor={{ true: colors.brand }}
              />
            </View>
            {!!current?.nextDueDay && (
              <Text style={styles.muted}>Next reminder around {current.nextDueDay}</Text>
            )}
            <View style={{ flexDirection: "row", gap: 8, marginTop: 8, flexWrap: "wrap" }}>
              {(data?.intervals ?? [3, 6, 12]).map((months) => (
                <TouchableOpacity
                  key={months}
                  style={[
                    styles.buttonGhost,
                    { marginBottom: 0, opacity: interval === months ? 1 : 0.55 },
                  ]}
                  onPress={() => void save(bundle.id, months, enabled)}
                >
                  <Text style={styles.buttonGhostText}>every {months} months</Text>
                </TouchableOpacity>
              ))}
            </View>
          </View>
        );
      })}
      <Text style={[styles.muted, { marginTop: 8 }]}>{DISCLAIMER_RECORDS}</Text>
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

function tomorrowIso(): string {
  const d = new Date();
  d.setDate(d.getDate() + 1);
  return d.toISOString().slice(0, 10);
}

export function AppointmentsScreen() {
  const [items, setItems] = useState<Appointment[] | null>(null);
  const [providers, setProviders] = useState<Provider[]>([]);
  const [typeId, setTypeId] = useState<string>("check-up");
  const [date, setDate] = useState(tomorrowIso());
  const [providerId, setProviderId] = useState("");
  const [slots, setSlots] = useState<Array<{ value: string; label: string }>>([]);
  const [time, setTime] = useState("");
  const [reason, setReason] = useState("");
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setError("");
    try {
      const [appt, prov] = await Promise.all([
        api.get<{ appointments: Appointment[] }>("/api/appointments"),
        api.get<{ providers: Provider[] }>("/api/providers").catch(() => ({ providers: [] })),
      ]);
      setItems(appt.appointments ?? []);
      setProviders((prov.providers ?? []).filter((p) => p?.id));
    } catch (e) {
      setError(errText(e));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function loadSlots(pid: string, forDate: string) {
    setSlots([]);
    setTime("");
    setNotice("");
    if (!pid || !/^\d{4}-\d{2}-\d{2}$/.test(forDate)) return;
    try {
      const data = await api.get<{
        date?: string;
        availability?: Record<
          string,
          { timeSlots?: Array<{ time: string; label: string; available: boolean }> }
        >;
      }>(`/api/availability?providerId=${encodeURIComponent(pid)}&date=${forDate}&seek=1`);
      const resolved = data.date && data.date !== forDate ? data.date : forDate;
      if (data.date && data.date !== forDate) {
        setDate(data.date);
        setNotice(
          `No slots on ${forDate} — showing ${data.date}, the next day this doctor is available. Change the date to search from another day.`,
        );
      }
      const list = (data.availability?.[resolved]?.timeSlots ?? [])
        .filter((s) => s.available)
        .map((s) => ({ value: s.time, label: s.label }));
      setSlots(list);
    } catch (e) {
      setError(errText(e));
    }
  }

  async function book() {
    if (!providerId) return setError("Select a physician.");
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
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(false);
    }
  }

  async function setStatus(id: string, status: string) {
    setError("");
    try {
      await api.patch("/api/appointments", { id, status });
      await load();
    } catch (e) {
      setError(errText(e));
    }
  }

  const providerName = (id?: string) => providers.find((p) => p.id === id)?.name || id || "Doctor";

  return (
    <ScrollView style={styles.screen} keyboardShouldPersistTaps="handled">
      <SectionTitle>Medical Appointments</SectionTitle>
      {!!error && <Text style={styles.error}>{error}</Text>}
      {!!notice && (
        <View style={styles.warnBox}>
          <Text style={styles.body}>{notice}</Text>
        </View>
      )}

      <Text style={styles.h2}>Schedule</Text>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, marginBottom: 10 }}>
        {APPOINTMENT_TYPES.map((t) => (
          <TouchableOpacity
            key={t.id}
            style={[styles.buttonGhost, { marginBottom: 0, opacity: typeId === t.id ? 1 : 0.55 }]}
            onPress={() => setTypeId(t.id)}
          >
            <Text style={styles.buttonGhostText}>{t.label}</Text>
          </TouchableOpacity>
        ))}
      </View>
      <TextInput
        style={styles.input}
        value={date}
        onChangeText={setDate}
        placeholder="Date YYYY-MM-DD"
        autoCapitalize="none"
      />
      <Text style={[styles.muted, { marginBottom: 6 }]}>Physician</Text>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, marginBottom: 10 }}>
        {providers.map((p) => (
          <TouchableOpacity
            key={p.id}
            style={[
              styles.buttonGhost,
              { marginBottom: 0, opacity: providerId === p.id ? 1 : 0.55 },
            ]}
            onPress={() => {
              setProviderId(p.id);
              void loadSlots(p.id, date);
            }}
          >
            <Text style={styles.buttonGhostText}>
              {p.name || p.id}
              {p.specialty ? ` — ${p.specialty}` : ""}
            </Text>
          </TouchableOpacity>
        ))}
        {providers.length === 0 && <Text style={styles.muted}>Loading physicians…</Text>}
      </View>
      <Text style={[styles.muted, { marginBottom: 6 }]}>Available time</Text>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, marginBottom: 10 }}>
        {slots.map((s) => (
          <TouchableOpacity
            key={s.value}
            style={[styles.buttonGhost, { marginBottom: 0, opacity: time === s.value ? 1 : 0.55 }]}
            onPress={() => setTime(s.value)}
          >
            <Text style={styles.buttonGhostText}>{s.label}</Text>
          </TouchableOpacity>
        ))}
        {providerId && slots.length === 0 && (
          <Text style={styles.muted}>No slots — pick another date or doctor.</Text>
        )}
      </View>
      <TextInput
        style={styles.input}
        value={reason}
        onChangeText={setReason}
        placeholder="Reason for visit (at least 10 characters)"
      />
      <TouchableOpacity
        style={[styles.button, busy ? { opacity: 0.6 } : null]}
        onPress={book}
        disabled={busy}
      >
        <Text style={styles.buttonText}>{busy ? "Scheduling…" : "Schedule Appointment"}</Text>
      </TouchableOpacity>

      <Text style={styles.h2}>Your Appointments</Text>
      {items === null && !error && <ActivityIndicator color={colors.brand} />}
      {(items ?? []).map((a) => (
        <View key={a._id} style={styles.card}>
          <Text style={styles.body}>
            {a.date ?? ""} {a.time ?? ""} · {providerName(a.providerId)} ·{" "}
            {APPOINTMENT_TYPES.find((t) => t.id === a.appointmentType)?.label ||
              a.appointmentType ||
              ""}
          </Text>
          <Text style={styles.muted}>Status: {a.status || "scheduled"}</Text>
          {!!a.reason && <Text style={styles.muted}>{a.reason}</Text>}
          {a.status === "scheduled" && (
            <View style={{ flexDirection: "row", gap: 8, marginTop: 8 }}>
              <TouchableOpacity
                style={styles.buttonGhost}
                onPress={() => void setStatus(a._id, "attended")}
              >
                <Text style={styles.buttonGhostText}>Mark attended</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={styles.buttonGhost}
                onPress={() => void setStatus(a._id, "cancelled")}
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
      <Text style={[styles.muted, { marginTop: 8 }]}>{DISCLAIMER_RECORDS}</Text>
    </ScrollView>
  );
}

/* ---------------- Voice ---------------- */

export function VoiceScreen() {
  const [busy, setBusy] = useState(false);
  const [text, setText] = useState("");

  async function start() {
    setBusy(true);
    setText("");
    try {
      const data = await api.post<Record<string, unknown>>("/api/voice/session", {});
      setText(
        `Voice session requested. Server response: ${JSON.stringify(data).slice(0, 300)}\n\nSpoken conversations currently run in the web app; use Record Chat here for typed questions.`,
      );
    } catch (e) {
      setText(
        `${errText(e)}\n\nSpoken conversations currently run in the web app; use Record Chat here for typed questions.`,
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <ScrollView style={styles.screen}>
      <SectionTitle>Talk through your health record</SectionTitle>
      <Text style={[styles.muted, { marginBottom: 10 }]}>
        Ask about saved reports, lab trends, medications, or upcoming visits.
      </Text>
      <TouchableOpacity style={styles.button} onPress={start} disabled={busy}>
        <Text style={styles.buttonText}>
          {busy ? "Preparing private session…" : "Start voice conversation"}
        </Text>
      </TouchableOpacity>
      {!!text && (
        <View style={styles.card}>
          <Text style={styles.body}>{text}</Text>
        </View>
      )}
      <Text style={[styles.muted, { marginTop: 8 }]}>
        Information only. This AI does not replace a doctor or diagnosis. Not for emergencies. Call
        112 (India) or local emergency services for immediate danger.
      </Text>
    </ScrollView>
  );
}

/* ---------------- Lab API keys ---------------- */

type ApiKeyRow = { _id?: string; name?: string; prefix?: string; createdAt?: string };

export function ApiKeysScreen() {
  const [keys, setKeys] = useState<ApiKeyRow[] | null>(null);
  const [name, setName] = useState("");
  const [created, setCreated] = useState("");
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    try {
      const data = await api.get<{ apiKeys?: ApiKeyRow[]; keys?: ApiKeyRow[] }>("/api/api-keys");
      setKeys(data.apiKeys ?? data.keys ?? []);
    } catch (e) {
      setError(errText(e));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function create() {
    setError("");
    setCreated("");
    try {
      const data = await api.post<{ apiKey?: string; key?: string }>("/api/api-keys", {
        name: name.trim(),
      });
      const secret = data.apiKey || data.key || "";
      setCreated(
        secret ? `New key (copy now, shown once): ${secret}` : "Key created. Check the list below.",
      );
      setName("");
      await load();
    } catch (e) {
      setError(errText(e));
    }
  }

  return (
    <ScrollView style={styles.screen} keyboardShouldPersistTaps="handled">
      <SectionTitle>Developer dashboard</SectionTitle>
      <Text style={[styles.muted, { marginBottom: 10 }]}>
        Manage API keys for the Lab Structure API. Keys are shown once — copy them now.
      </Text>
      {!!error && <Text style={styles.error}>{error}</Text>}
      {!!created && (
        <View style={styles.card}>
          <Text style={styles.body}>{created}</Text>
        </View>
      )}
      {keys === null && !error && <ActivityIndicator color={colors.brand} />}
      {(keys ?? []).map((k, i) => (
        <View key={k._id ?? i} style={styles.card}>
          <Text style={styles.body}>{k.name || "API key"}</Text>
          {!!k.prefix && <Text style={styles.muted}>{k.prefix}</Text>}
        </View>
      ))}
      {keys !== null && keys.length === 0 && (
        <View style={styles.card}>
          <Text style={styles.body}>No active API keys.</Text>
        </View>
      )}
      <TextInput
        style={styles.input}
        value={name}
        onChangeText={setName}
        placeholder="New key name"
      />
      <TouchableOpacity style={styles.button} onPress={create}>
        <Text style={styles.buttonText}>Create key</Text>
      </TouchableOpacity>
    </ScrollView>
  );
}

/* ---------------- Profile ---------------- */

export function ProfileScreen() {
  const { user, isLoaded } = useUser();
  const email =
    user?.primaryEmailAddress?.emailAddress || user?.emailAddresses?.[0]?.emailAddress || "—";
  return (
    <ScrollView style={styles.screen}>
      <SectionTitle>My Profile</SectionTitle>
      <Text style={[styles.muted, { marginBottom: 10 }]}>
        Review your account details and care activity.
      </Text>
      <View style={styles.card}>
        <Text style={styles.h2}>Account Information</Text>
        {!isLoaded ? (
          <ActivityIndicator color={colors.brand} />
        ) : (
          <>
            <Text style={styles.body}>Name: {user?.fullName || "Not provided"}</Text>
            <Text style={styles.body}>Email: {email}</Text>
          </>
        )}
      </View>
      <Text style={[styles.muted, { marginTop: 8 }]}>{DISCLAIMER_RECORDS}</Text>
    </ScrollView>
  );
}
