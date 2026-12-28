import { useCallback, useEffect, useState } from "react";
import {
  ActivityIndicator,
  ScrollView,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from "react-native";
import { useRouter, type Href } from "expo-router";
import { api, ApiError } from "../api";
import { DISCLAIMER_RECORDS, colors, plainTextSummary, styles } from "../theme";

type Lab = {
  _id: string;
  test?: string;
  canonicalName?: string | null;
  value?: number | string;
  unit?: string | null;
  flag?: string;
  refMin?: number | null;
  refMax?: number | null;
  refText?: string | null;
  confidence?: string;
  correctionCount?: number;
  labMarkedCritical?: boolean | null;
  sourceSpan?: { quote?: string; page?: number } | null;
};
type ReportSummaryRow = {
  _id: string;
  summaryExcerpt?: string | null;
  summary?: string | null;
  createdAt?: string;
};
type UserData = {
  recentReports?: ReportSummaryRow[];
  upcomingAppointments?: Array<Record<string, unknown>>;
  latestAbnormalLabs?: Lab[];
  reportQuota?: { used?: number; limit?: number } | null;
  plan?: string | null;
  activeMedicationCount?: number;
};

function flagColor(flag?: string): string {
  if (flag === "low" || flag === "high") return colors.danger;
  if (flag === "normal") return colors.brandDark;
  return colors.muted;
}

export function DashboardScreen() {
  const router = useRouter();
  const [data, setData] = useState<UserData | null>(null);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    setError("");
    try {
      setData(await api.get<UserData>("/api/user-data"));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : String(err));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  if (!data && !error) {
    return (
      <View style={[styles.screen, { justifyContent: "center", alignItems: "center" }]}>
        <ActivityIndicator color={colors.brand} />
      </View>
    );
  }

  return (
    <ScrollView style={styles.screen}>
      <Text style={styles.h1}>Health Dashboard</Text>
      {!!error && (
        <View style={styles.card}>
          <Text style={styles.error}>{error}</Text>
          <TouchableOpacity style={styles.buttonGhost} onPress={load}>
            <Text style={styles.buttonGhostText}>Retry</Text>
          </TouchableOpacity>
        </View>
      )}
      {data && (
        <>
          <View style={styles.card}>
            <Text style={styles.body}>
              Reports: {data.recentReports?.length ?? 0}
              {"\n"}Plan: {data.plan ?? "free"}
              {data.reportQuota
                ? `\nFree uploads used: ${data.reportQuota.used ?? 0}/${data.reportQuota.limit ?? 3} this month`
                : ""}
            </Text>
            <TouchableOpacity
              style={[styles.button, { marginTop: 10 }]}
              onPress={() => router.push("/reports" as Href)}
            >
              <Text style={styles.buttonText}>Open reports</Text>
            </TouchableOpacity>
          </View>

          <Text style={styles.h2}>Latest out-of-range results</Text>
          {(data.latestAbnormalLabs ?? []).length === 0 ? (
            <View style={styles.card}>
              <Text style={styles.body}>No high or low structured results yet.</Text>
            </View>
          ) : (
            (data.latestAbnormalLabs ?? []).map((lab, i) => (
              <View key={lab._id ?? i} style={styles.card}>
                <Text style={styles.body}>
                  {lab.canonicalName || lab.test || "Result"}: {String(lab.value ?? "")}{" "}
                  {lab.unit ?? ""}{" "}
                  <Text style={{ color: flagColor(lab.flag), fontWeight: "700" }}>
                    {lab.flag ?? ""}
                  </Text>
                </Text>
              </View>
            ))
          )}

          <Text style={styles.h2}>Upcoming appointments</Text>
          <View style={styles.card}>
            <Text style={styles.body}>
              {(data.upcomingAppointments ?? []).length === 0
                ? "No upcoming appointments."
                : `${data.upcomingAppointments?.length} upcoming — open Appointments in More to manage.`}
            </Text>
          </View>
        </>
      )}
      <Text style={[styles.muted, { marginTop: 8 }]}>{DISCLAIMER_RECORDS}</Text>
    </ScrollView>
  );
}

export function ReportsScreen() {
  const router = useRouter();
  const [reports, setReports] = useState<ReportSummaryRow[] | null>(null);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    setError("");
    try {
      const data = await api.post<{ reports: ReportSummaryRow[] }>("/api/reports/getReports", {});
      setReports(data.reports ?? []);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : String(err));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <ScrollView style={styles.screen}>
      <Text style={styles.h1}>Previous Reports</Text>
      {!!error && <Text style={styles.error}>{error}</Text>}
      {reports === null && !error && <ActivityIndicator color={colors.brand} />}
      {(reports ?? []).map((report, i) => (
        <TouchableOpacity
          key={report._id}
          style={styles.card}
          onPress={() => router.push(`/reports/${report._id}` as Href)}
          accessibilityLabel={`Report ${i + 1}`}
        >
          <Text style={styles.h2}>Report {i + 1}</Text>
          <Text style={styles.body} numberOfLines={4}>
            {report.summaryExcerpt || report.summary || "No summary yet."}
          </Text>
          {!!report.createdAt && (
            <Text style={styles.muted}>{new Date(report.createdAt).toLocaleDateString()}</Text>
          )}
        </TouchableOpacity>
      ))}
      {reports !== null && reports.length === 0 && (
        <View style={styles.card}>
          <Text style={styles.body}>
            No reports yet. Upload your first report from the Upload tab.
          </Text>
        </View>
      )}
      <Text style={[styles.muted, { marginTop: 8 }]}>{DISCLAIMER_RECORDS}</Text>
    </ScrollView>
  );
}

export function ReportDetailScreen({ reportId }: { reportId: string }) {
  const router = useRouter();
  const [report, setReport] = useState<Record<string, unknown> | null>(null);
  const [error, setError] = useState("");
  const [editLabId, setEditLabId] = useState<string | null>(null);
  const [editValue, setEditValue] = useState("");
  const [notice, setNotice] = useState("");
  const [fhirText, setFhirText] = useState("");

  const load = useCallback(async () => {
    setError("");
    try {
      const data = await api.get<{ report: Record<string, unknown> }>(`/api/reports/${reportId}`);
      setReport(data.report ?? null);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : String(err));
    }
  }, [reportId]);

  useEffect(() => {
    void load();
  }, [load]);

  async function saveCorrection(lab: Lab) {
    const value = Number(editValue);
    if (!Number.isFinite(value)) {
      setError("Enter a numeric value.");
      return;
    }
    setError("");
    try {
      await api.patch(`/api/reports/${reportId}/labs/${lab._id}`, { value });
      setEditLabId(null);
      setNotice("Correction saved.");
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : String(err));
    }
  }

  async function share() {
    setError("");
    setNotice("");
    try {
      const data = await api.post<{ url?: string }>("/api/share", {
        reportId,
        email: "",
        expiresInDays: 7,
      });
      setNotice(data.url ? `Share link created: ${data.url}` : "Share link created.");
    } catch (err) {
      setError(err instanceof ApiError ? err.message : String(err));
    }
  }

  async function loadFhir() {
    setError("");
    try {
      const bundle = await api.get<unknown>(`/api/reports/${reportId}/fhir`);
      setFhirText(JSON.stringify(bundle, null, 2).slice(0, 6000));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : String(err));
    }
  }

  const labs = ((report?.labs as Lab[] | undefined) ?? []) as Lab[];
  const hasCritical = labs.some((l) => l.labMarkedCritical || l.flag === "critical");

  return (
    <ScrollView style={styles.screen}>
      <TouchableOpacity onPress={() => router.back()}>
        <Text style={{ color: colors.brandDark, fontSize: 16, marginBottom: 10 }}>‹ Reports</Text>
      </TouchableOpacity>
      <Text style={styles.h1}>Report Details</Text>
      {!!error && <Text style={styles.error}>{error}</Text>}
      {!!notice && (
        <Text style={[styles.body, { color: colors.brandDark, marginBottom: 8 }]}>{notice}</Text>
      )}
      {!report && !error && <ActivityIndicator color={colors.brand} />}

      {hasCritical && (
        <View style={styles.warnBox}>
          <Text style={[styles.body, { color: colors.warnInk, fontWeight: "700" }]}>
            A result on this report is marked critical by the lab. Please contact your doctor
            promptly. If you feel unwell, call 112 (India) or your local emergency number.
          </Text>
        </View>
      )}

      {typeof report?.summary === "string" && (
        <View style={styles.card}>
          <Text style={styles.body}>{plainTextSummary(report.summary)}</Text>
        </View>
      )}

      <Text style={styles.h2}>Results</Text>
      {labs.map((lab) => (
        <View key={lab._id} style={styles.card}>
          <Text style={styles.body}>
            {lab.canonicalName || lab.test || "Result"}: {String(lab.value ?? "")} {lab.unit ?? ""}{" "}
            <Text style={{ color: flagColor(lab.flag), fontWeight: "700" }}>{lab.flag ?? ""}</Text>
          </Text>
          <Text style={styles.muted}>
            {lab.refText
              ? `Lab range: ${lab.refText}`
              : lab.refMin != null || lab.refMax != null
                ? `Lab range: ${lab.refMin ?? "…"}–${lab.refMax ?? "…"} ${lab.unit ?? ""}`
                : "Reference range not provided by the lab."}
            {lab.confidence === "corrected" || (lab.correctionCount ?? 0) > 0
              ? " · Corrected by you"
              : ""}
          </Text>
          {!!lab.sourceSpan?.quote && (
            <Text style={[styles.muted, { fontStyle: "italic" }]}>
              Source: “{lab.sourceSpan.quote}”
            </Text>
          )}
          {editLabId === lab._id ? (
            <View style={{ marginTop: 8 }}>
              <TextInput
                style={styles.input}
                value={editValue}
                onChangeText={setEditValue}
                placeholder="Corrected value"
                keyboardType="decimal-pad"
              />
              <TouchableOpacity style={styles.button} onPress={() => void saveCorrection(lab)}>
                <Text style={styles.buttonText}>Save correction</Text>
              </TouchableOpacity>
              <TouchableOpacity style={styles.buttonGhost} onPress={() => setEditLabId(null)}>
                <Text style={styles.buttonGhostText}>Cancel</Text>
              </TouchableOpacity>
            </View>
          ) : (
            <TouchableOpacity
              style={{ marginTop: 6 }}
              onPress={() => {
                setEditLabId(lab._id);
                setEditValue(String(lab.value ?? ""));
              }}
            >
              <Text style={{ color: colors.brandDark, fontSize: 15 }}>Edit value</Text>
            </TouchableOpacity>
          )}
        </View>
      ))}

      <TouchableOpacity style={styles.button} onPress={share}>
        <Text style={styles.buttonText}>Share 7 days</Text>
      </TouchableOpacity>
      <TouchableOpacity style={styles.buttonGhost} onPress={loadFhir}>
        <Text style={styles.buttonGhostText}>View FHIR export</Text>
      </TouchableOpacity>
      {!!fhirText && (
        <View style={styles.card}>
          <Text style={{ fontFamily: "monospace", fontSize: 12, color: colors.ink }}>
            {fhirText}
          </Text>
        </View>
      )}
      <Text style={[styles.muted, { marginTop: 8 }]}>{DISCLAIMER_RECORDS}</Text>
    </ScrollView>
  );
}
