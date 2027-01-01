import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  FlatList,
  Linking,
  RefreshControl,
  ScrollView,
  Share,
  Text,
  TouchableOpacity,
  View,
} from "react-native";
import { useUser } from "@clerk/expo";
import * as Crypto from "expo-crypto";
import Svg, { Defs, LinearGradient, Rect, Stop } from "react-native-svg";
import { useFocusEffect, useRouter, type Href } from "expo-router";
import CalendarDays from "lucide-react-native/icons/calendar-days";
import Camera from "lucide-react-native/icons/camera";
import ChevronLeft from "lucide-react-native/icons/chevron-left";
import ChevronRight from "lucide-react-native/icons/chevron-right";
import FileText from "lucide-react-native/icons/file-text";
import MessageCircle from "lucide-react-native/icons/message-circle";
import Search from "lucide-react-native/icons/search";
import Sparkles from "lucide-react-native/icons/sparkles";
import Upload from "lucide-react-native/icons/upload";
import { api, ApiError, safeUpgradeUrl } from "../api";
import {
  Banner,
  Button,
  Disclaimer,
  EmptyState,
  Enter,
  Field,
  FlagChip,
  IconBadge,
  PressScale,
  ProgressBar,
  ScreenHeader,
  Skeleton,
  hapticSuccess,
  PageWash,
} from "../components/ui";
import { consumeDashboardStale, isFresh, markDashboardStale, markLoaded } from "../dashboard-cache";
import { useTextSize } from "../text-size";
import {
  DISCLAIMER_RECORDS,
  WEB_APP_URL,
  colors,
  flagPalette,
  fonts,
  plainTextSummary,
  radius,
  shadowCard,
  useMobileColorScheme,
} from "../theme";

type Lab = {
  _id: string;
  __v?: number;
  test?: string;
  canonicalName?: string | null;
  value?: number | string;
  unit?: string | null;
  original?: {
    value?: number | string;
    unit?: string | null;
    refMin?: number | null;
    refMax?: number | null;
  } | null;
  flag?: string;
  flagAsPrinted?: string | null;
  flagDiscrepancy?: boolean;
  refMin?: number | null;
  refMax?: number | null;
  refText?: string | null;
  referenceRangeSource?: string | null;
  confidence?: string;
  correctionCount?: number;
  canonicalValue?: number | null;
  ucumUnit?: string | null;
  normalization?: {
    unitConverted?: boolean | null;
    conversionFactor?: number | null;
    conversion?: string | null;
  } | null;
  unitConflict?: boolean;
  valueGrounded?: boolean;
  labMarkedCritical?: boolean | null;
  sourceSpan?: { quote?: string; page?: number } | null;
};
type EducationCard = { _id: string; title?: string; summary?: string };
type CriticalItem = { _id: string | null; directive: string; level?: string };
type ReportSummaryRow = {
  _id: string;
  summaryExcerpt?: string | null;
  summary?: string | null;
  sourceLab?: string | null;
  reportDate?: string | null;
  createdAt?: string;
};
type UserData = {
  recentReports?: ReportSummaryRow[];
  upcomingAppointments?: Array<Record<string, unknown>>;
  metrics?: {
    totalReports?: number;
    monthlyReports?: number;
    abnormalLabs?: number;
    activeAppointments?: number;
    completedAppointments?: number;
  };
  latestAbnormalLabs?: Lab[];
  reportQuota?: { used?: number; limit?: number | null } | null;
  plan?: string | null;
  activeMedicationCount?: number;
};

const SENSITIVITY_LABELS: Record<string, string> = {
  pregnancy_mentioned: "pregnancy",
  pediatric_patient: "children",
  elderly_patient: "older adults",
};

function greetingName(user: ReturnType<typeof useUser>["user"]): string | null {
  return user?.firstName || user?.fullName || null;
}

/** Display rounding for corrected (converted) values: max 2 decimals at
 * >= 1, 2 significant figures below 1 so small results (TSH 0.014) keep
 * their meaningful digits. Presentation only; stored values unchanged. */
function formatCorrectedValue(raw: unknown): string {
  const n = typeof raw === "number" ? raw : Number(raw);
  if (!Number.isFinite(n)) return String(raw ?? "");
  if (n === 0) return "0";
  if (Math.abs(n) < 1) {
    const sig = Number(n.toPrecision(2));
    return String(sig === 0 ? n : sig);
  }
  return String(Number(n.toFixed(2)));
}

/**
 * Inverse-conversion provenance for corrected rows: the entered unit is
 * read from conversion.factor's recorded conversion string, NOT from
 * original.unit (a unit-changing correction's factor belongs to the
 * entered unit). Shared by value display and RangeBar bounds so both
 * stay in the same unit (mirrors web lab-display).
 */
function correctedInverse(lab: Lab): { factor: number; fromUnit: string } | null {
  const factor = lab.normalization?.conversionFactor;
  const fromUnit = lab.normalization?.conversion?.split(" to ")[0]?.trim();
  if (!factor || factor <= 0 || !fromUnit) return null;
  return { factor, fromUnit };
}

function displayedLabValue(lab: Lab): { value: string; unit: string } {
  const corrected = lab.confidence === "corrected" || (lab.correctionCount ?? 0) > 0;
  if (corrected) {
    // Corrections are typed in printed units but stored normalized (SI):
    // inverse-convert via the stored factor so the row shows what was
    // entered ("96 mg/dL", not "5.33 mmol/L") — mirrors web lab-display.
    const inverse = correctedInverse(lab);
    if (inverse && typeof lab.value === "number" && Number.isFinite(lab.value)) {
      return {
        value: formatCorrectedValue(Number((lab.value / inverse.factor).toPrecision(8))),
        unit: inverse.fromUnit,
      };
    }
    return { value: formatCorrectedValue(lab.value), unit: lab.unit ?? "" };
  }
  return {
    value: String(lab.original?.value ?? lab.value ?? ""),
    unit: lab.original?.unit ?? lab.unit ?? "",
  };
}

function LabRow({ lab, last }: { lab: Lab; last: boolean }) {
  const palette = flagPalette(lab.flag);
  const shown = displayedLabValue(lab);
  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 12,
        paddingVertical: 13,
        borderBottomWidth: last ? 0 : 1,
        borderBottomColor: colors.line,
      }}
    >
      <View style={{ flex: 1 }}>
        <Text
          style={{ fontFamily: fonts.semiBody, fontSize: 15, color: colors.ink }}
          numberOfLines={1}
        >
          {lab.canonicalName || lab.test || "Result"}
        </Text>
        <View style={{ marginTop: 5 }}>
          <FlagChip label={palette.label} ink={palette.ink} bg={palette.bg} />
        </View>
      </View>
      <Text style={{ fontFamily: fonts.displayBold, fontSize: 18, color: colors.ink }}>
        {shown.value}
        {!!shown.unit && (
          <Text style={{ fontFamily: fonts.body, fontSize: 13, color: colors.muted }}>
            {" "}
            {shown.unit}
          </Text>
        )}
      </Text>
    </View>
  );
}

export function DashboardScreen() {
  useMobileColorScheme();
  const router = useRouter();
  const { user } = useUser();
  const [data, setData] = useState<UserData | null>(null);
  const [error, setError] = useState("");
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(async () => {
    setError("");
    try {
      setData(await api.get<UserData>("/api/user-data"));
      markLoaded("dashboard");
    } catch (err) {
      setError(
        err instanceof ApiError ? err.message : "Could not load dashboard. Please try again.",
      );
    }
  }, []);

  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    await load();
    setRefreshing(false);
  }, [load]);

  useFocusEffect(
    useCallback(() => {
      // After a successful upload, drop retained numbers so the skeleton
      // shows instead of stale pre-upload counts during the refetch.
      if (consumeDashboardStale()) {
        setData(null);
        void load();
        return;
      }
      // Within the freshness window a focus reuses the last load
      // (pull-to-refresh always refetches). First focus: not fresh.
      if (!isFresh("dashboard")) void load();
    }, [load]),
  );

  const name = greetingName(user);
  const reportsCount = data?.metrics?.totalReports ?? data?.recentReports?.length ?? 0;
  const abnormal = data?.latestAbnormalLabs ?? [];
  const plan = data?.plan ?? "free";
  const quotaUsed = data?.reportQuota?.used ?? 0;
  const quotaLimit = data?.reportQuota?.limit ?? null;
  const quotaPct = quotaLimit && quotaLimit > 0 ? quotaUsed / quotaLimit : 0;

  // District/Kiwi-style quick tiles: each action gets its own soft tint so
  // the row reads as four tappable destinations, not one shared card.
  const quickActions = [
    {
      label: "Upload",
      icon: Upload,
      href: "/upload",
      tint: colors.brandTint2,
      ink: colors.brandDark,
    },
    { label: "Reports", icon: FileText, href: "/reports", tint: "#fdf3e3", ink: "#b45309" },
    { label: "Live", icon: Camera, href: "/more/live", tint: "#efeafd", ink: "#6d28d9" },
    { label: "Ask chat", icon: MessageCircle, href: "/chat", tint: "#e8f0fe", ink: "#2563eb" },
  ] as const;

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }}>
      {/* Kiwi-style light diffusion: a flat mint wash melting diagonally
          into the page background behind the header/hero. Cards and
          controls stay solid above it. */}
      <View
        pointerEvents="none"
        style={{ position: "absolute", top: -80, left: 0, right: 0, height: 560 }}
      >
        <Svg width="100%" height="100%">
          <Defs>
            <LinearGradient id="homeWash" x1="0" y1="0" x2="0" y2="1">
              {/* Vertical wash: the safe-area clip cuts this rect 80/560
                  (14%) from its top, so the bg stop sits exactly there —
                  the clipped edge is seamless at every x. Mint peaks
                  below the header, then melts back into the page bg. */}
              <Stop offset="0" stopColor={colors.bg} stopOpacity={1} />
              <Stop offset="0.14" stopColor={colors.bg} stopOpacity={1} />
              <Stop offset="0.32" stopColor={colors.brandTint2} stopOpacity={0.85} />
              <Stop offset="0.62" stopColor={colors.brandTint} stopOpacity={0.45} />
              <Stop offset="0.85" stopColor={colors.bg} stopOpacity={0} />
            </LinearGradient>
          </Defs>
          <Rect x="0" y="0" width="100%" height="100%" fill="url(#homeWash)" />
        </Svg>
      </View>
      <ScrollView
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
        <Enter index={0}>
          <ScreenHeader
            title={name ? `Hello, ${name.split(" ")[0]}` : "Health Dashboard"}
            subtitle="Your reports and results at a glance."
            right={
              <View
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 6,
                  backgroundColor: colors.brandTint,
                  borderRadius: radius.pill,
                  paddingHorizontal: 12,
                  paddingVertical: 7,
                }}
              >
                <Sparkles size={14} color={colors.brandDark} />
                <Text
                  style={{
                    fontFamily: fonts.semiBody,
                    fontSize: 13,
                    color: colors.brandDark,
                    textTransform: "capitalize",
                  }}
                >
                  {plan} plan
                </Text>
              </View>
            }
          />
          <PressScale
            onPress={() => router.push("/chat" as Href)}
            accessibilityLabel="Ask Medi anything — open chat"
            style={{
              backgroundColor: colors.card,
              borderWidth: 1,
              borderColor: colors.line,
              borderRadius: radius.pill,
              paddingHorizontal: 18,
              paddingVertical: 14,
              marginBottom: 16,
              ...shadowCard,
            }}
          >
            <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
              <Search size={18} color={colors.muted} strokeWidth={2.2} />
              <Text
                style={{ flex: 1, fontFamily: fonts.body, fontSize: 14.5, color: colors.muted }}
                numberOfLines={1}
              >
                Ask Medi anything about your reports…
              </Text>
              <Sparkles size={16} color={colors.brand} />
            </View>
          </PressScale>
        </Enter>

        {!!error && (
          <Enter index={1}>
            <Banner tone="danger">{error}</Banner>
            <Button
              label="Retry"
              variant="ghost"
              onPress={() => void load()}
              style={{ marginBottom: 14 }}
            />
          </Enter>
        )}

        {!data && !error && (
          <View>
            <Skeleton style={{ height: 196, borderRadius: radius.xxl, marginBottom: 16 }} />
            <Skeleton style={{ height: 110, borderRadius: radius.xl, marginBottom: 14 }} />
            <Skeleton style={{ height: 150, borderRadius: radius.xl }} />
          </View>
        )}

        {data && (
          <>
            <Enter index={1}>
              <View
                style={{
                  backgroundColor: colors.brandDeep,
                  borderRadius: radius.xxl,
                  padding: 22,
                  marginBottom: 18,
                }}
              >
                <Text
                  style={{
                    fontFamily: fonts.bold,
                    fontSize: 11,
                    letterSpacing: 1.6,
                    color: "rgba(255,255,255,0.75)",
                  }}
                >
                  YOUR REPORTS
                </Text>
                <Text
                  style={{ fontFamily: fonts.display, fontSize: 42, color: "#fff", marginTop: 6 }}
                >
                  {reportsCount}
                </Text>
                <Text
                  style={{
                    fontFamily: fonts.body,
                    fontSize: 14,
                    color: "rgba(255,255,255,0.85)",
                    marginBottom: 16,
                  }}
                >
                  {abnormal.length > 0
                    ? "Latest out-of-range results from your recent reports"
                    : "No high or low structured results yet."}
                </Text>
                <View
                  style={{
                    flexDirection: "row",
                    borderTopWidth: 1,
                    borderTopColor: "rgba(255,255,255,0.16)",
                    paddingTop: 14,
                    marginBottom: 16,
                  }}
                >
                  <View style={{ flex: 1 }}>
                    <Text
                      style={{
                        fontFamily: fonts.bold,
                        fontSize: 11,
                        letterSpacing: 1.2,
                        color: "rgba(255,255,255,0.65)",
                      }}
                    >
                      THIS MONTH
                    </Text>
                    <Text
                      style={{
                        fontFamily: fonts.displayBold,
                        fontSize: 17,
                        color: "#fff",
                        marginTop: 3,
                      }}
                    >
                      {data.metrics?.monthlyReports ?? quotaUsed} upload
                      {(data.metrics?.monthlyReports ?? quotaUsed) === 1 ? "" : "s"}
                    </Text>
                  </View>
                  <View style={{ flex: 1 }}>
                    <Text
                      style={{
                        fontFamily: fonts.bold,
                        fontSize: 11,
                        letterSpacing: 1.2,
                        color: "rgba(255,255,255,0.65)",
                      }}
                    >
                      OUT OF RANGE
                    </Text>
                    <Text
                      style={{
                        fontFamily: fonts.displayBold,
                        fontSize: 17,
                        color: "#fff",
                        marginTop: 3,
                      }}
                    >
                      {data.metrics?.abnormalLabs ?? abnormal.length} result
                      {(data.metrics?.abnormalLabs ?? abnormal.length) === 1 ? "" : "s"}
                    </Text>
                  </View>
                </View>
                {quotaLimit !== null ? (
                  <>
                    <ProgressBar value={quotaPct} />
                    <Text
                      style={{
                        fontFamily: fonts.medium,
                        fontSize: 12.5,
                        color: "rgba(255,255,255,0.85)",
                        marginTop: 8,
                        marginBottom: 16,
                      }}
                    >
                      {plan === "free" ? "Free uploads used" : "Uploads used"}: {quotaUsed}/
                      {quotaLimit} this month
                    </Text>
                  </>
                ) : (
                  <Text
                    style={{
                      fontFamily: fonts.medium,
                      fontSize: 12.5,
                      color: "rgba(255,255,255,0.85)",
                      marginBottom: 16,
                    }}
                  >
                    {quotaUsed} upload{quotaUsed === 1 ? "" : "s"} this month
                  </Text>
                )}
                <Button
                  label="Open reports"
                  variant="white"
                  onPress={() => router.push("/reports" as Href)}
                />
              </View>
            </Enter>

            <Enter index={2}>
              <View style={{ flexDirection: "row", gap: 10, marginBottom: 6 }}>
                {quickActions.map((a) => (
                  <PressScale
                    key={a.label}
                    onPress={() => router.push(a.href as Href)}
                    style={{ flex: 1 }}
                    accessibilityLabel={a.label}
                  >
                    <View
                      style={{
                        alignItems: "center",
                        gap: 8,
                        backgroundColor: colors.card,
                        borderWidth: 1,
                        borderColor: colors.line,
                        borderRadius: radius.xl,
                        paddingVertical: 16,
                        paddingHorizontal: 6,
                        ...shadowCard,
                      }}
                    >
                      <IconBadge icon={a.icon} tint={a.tint} ink={a.ink} size={48} />
                      <Text
                        style={{ fontFamily: fonts.semiBody, fontSize: 12.5, color: colors.ink }}
                      >
                        {a.label}
                      </Text>
                    </View>
                  </PressScale>
                ))}
              </View>
            </Enter>

            <Enter index={3}>
              <Text
                style={{
                  fontFamily: fonts.displayBold,
                  fontSize: 20,
                  letterSpacing: -0.3,
                  color: colors.ink,
                  marginTop: 22,
                  marginBottom: 12,
                }}
              >
                Latest out-of-range results
              </Text>
              {abnormal.length === 0 ? (
                <View
                  style={{
                    backgroundColor: colors.card,
                    borderWidth: 1,
                    borderColor: colors.line,
                    borderRadius: radius.xl,
                    padding: 18,
                    ...shadowCard,
                  }}
                >
                  <Text
                    style={{
                      fontFamily: fonts.body,
                      fontSize: 15,
                      color: colors.ink,
                      lineHeight: 22,
                    }}
                  >
                    No high or low structured results yet.
                  </Text>
                </View>
              ) : (
                <View
                  style={{
                    backgroundColor: colors.card,
                    borderWidth: 1,
                    borderColor: colors.line,
                    borderRadius: radius.xl,
                    paddingHorizontal: 18,
                    paddingVertical: 4,
                    ...shadowCard,
                  }}
                >
                  {abnormal.map((lab, i) => (
                    <LabRow key={lab._id ?? i} lab={lab} last={i === abnormal.length - 1} />
                  ))}
                </View>
              )}
            </Enter>

            <Enter index={4}>
              <Text
                style={{
                  fontFamily: fonts.displayBold,
                  fontSize: 18,
                  color: colors.ink,
                  marginTop: 22,
                  marginBottom: 12,
                }}
              >
                Upcoming appointments
              </Text>
              <PressScale onPress={() => router.push("/more/appointments" as Href)}>
                <View
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 14,
                    backgroundColor: colors.card,
                    borderWidth: 1,
                    borderColor: colors.line,
                    borderRadius: radius.xl,
                    padding: 18,
                    ...shadowCard,
                  }}
                >
                  <IconBadge icon={CalendarDays} />
                  <View style={{ flex: 1 }}>
                    <Text style={{ fontFamily: fonts.semiBody, fontSize: 15.5, color: colors.ink }}>
                      {(data.upcomingAppointments ?? []).length === 0
                        ? "No upcoming appointments."
                        : `${data.upcomingAppointments?.length} upcoming`}
                    </Text>
                    <Text
                      style={{
                        fontFamily: fonts.body,
                        fontSize: 13,
                        color: colors.muted,
                        marginTop: 2,
                      }}
                    >
                      Tap to schedule or manage visits.
                    </Text>
                  </View>
                  <ChevronRight size={18} color={colors.faint} />
                </View>
              </PressScale>
              {typeof data.activeMedicationCount === "number" && data.activeMedicationCount > 0 && (
                <PressScale
                  onPress={() => router.push("/more/meds" as Href)}
                  style={{ marginTop: 12 }}
                >
                  <Text style={{ fontFamily: fonts.body, fontSize: 13, color: colors.brandDark }}>
                    {data.activeMedicationCount} active medication
                    {data.activeMedicationCount === 1 ? "" : "s"} found in your reports — open
                    Medications →
                  </Text>
                </PressScale>
              )}
            </Enter>
          </>
        )}

        <Disclaimer text={DISCLAIMER_RECORDS} />
      </ScrollView>
    </View>
  );
}

function ReportCard({
  report,
  index,
  onOpen,
}: {
  report: ReportSummaryRow;
  index: number;
  onOpen: () => void;
}) {
  const date =
    report.reportDate || report.createdAt
      ? new Date(report.reportDate ?? (report.createdAt as string))
      : null;
  const valid = date && !Number.isNaN(date.getTime()) ? date : null;
  // Printed report dates are calendar days stored at UTC midnight: read
  // them in UTC so the badge day never shifts west of UTC.
  const fromReportDate = Boolean(report.reportDate);
  return (
    <PressScale
      onPress={onOpen}
      accessibilityLabel={`Report ${index + 1}`}
      style={{ marginBottom: 14 }}
    >
      <View
        style={{
          flexDirection: "row",
          gap: 14,
          alignItems: "center",
          backgroundColor: colors.card,
          borderWidth: 1,
          borderColor: colors.line,
          borderRadius: radius.xxl,
          padding: 18,
          ...shadowCard,
        }}
      >
        {valid ? (
          <View
            style={{
              width: 52,
              height: 56,
              borderRadius: 18,
              backgroundColor: colors.brandTint,
              alignItems: "center",
              justifyContent: "center",
            }}
          >
            <Text
              style={{
                fontFamily: fonts.displayBold,
                fontSize: 19,
                color: colors.brandDark,
                lineHeight: 21,
              }}
            >
              {fromReportDate ? valid.getUTCDate() : valid.getDate()}
            </Text>
            <Text
              style={{
                fontFamily: fonts.bold,
                fontSize: 10,
                letterSpacing: 1,
                color: colors.brand,
                textTransform: "uppercase",
              }}
            >
              {valid.toLocaleDateString(undefined, {
                month: "short",
                ...(fromReportDate ? { timeZone: "UTC" } : {}),
              })}
            </Text>
          </View>
        ) : (
          <IconBadge icon={FileText} size={52} />
        )}
        <View style={{ flex: 1 }}>
          <Text style={{ fontFamily: fonts.displayBold, fontSize: 16, color: colors.ink }}>
            Report {index + 1}
          </Text>
          <Text
            style={{
              fontFamily: fonts.body,
              fontSize: 13.5,
              color: colors.muted,
              lineHeight: 19,
              marginTop: 3,
            }}
            numberOfLines={2}
          >
            {plainTextSummary(report.summaryExcerpt || report.summary || "No summary yet.")}
          </Text>
          {!!valid && (
            <Text
              style={{ fontFamily: fonts.medium, fontSize: 12, color: colors.faint, marginTop: 5 }}
            >
              {valid.toLocaleDateString()}
            </Text>
          )}
        </View>
        <View
          style={{
            width: 32,
            height: 32,
            borderRadius: radius.pill,
            backgroundColor: colors.brandTint,
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          <ChevronRight size={18} color={colors.brandDark} />
        </View>
      </View>
    </PressScale>
  );
}

export function ReportsScreen() {
  useMobileColorScheme();
  const router = useRouter();
  const [reports, setReports] = useState<ReportSummaryRow[] | null>(null);
  const [error, setError] = useState("");
  const [query, setQuery] = useState("");
  const [refreshing, setRefreshing] = useState(false);

  // Bounded paging (F-SU-182): first page 100, onEndReached appends
  // following the keyset cursor; pull-to-refresh/focus restart page 1.
  const reportsCursorRef = useRef<string | null>(null);
  const reportsHasMoreRef = useRef(false);
  const loadingMoreRef = useRef(false);

  const load = useCallback(async () => {
    setError("");
    try {
      const data = await api.post<{
        reports: ReportSummaryRow[];
        nextCursor?: string | null;
        hasMore?: boolean;
      }>("/api/reports/getReports?limit=100", {});
      setReports(data.reports ?? []);
      reportsCursorRef.current = data.nextCursor ?? null;
      reportsHasMoreRef.current = !!data.hasMore;
      markLoaded("reports");
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not load reports. Please try again.");
    }
  }, []);

  const loadMoreReports = useCallback(async () => {
    if (!reportsHasMoreRef.current || !reportsCursorRef.current || loadingMoreRef.current) return;
    loadingMoreRef.current = true;
    try {
      const data = await api.post<{
        reports: ReportSummaryRow[];
        nextCursor?: string | null;
        hasMore?: boolean;
      }>(
        `/api/reports/getReports?limit=100&cursor=${encodeURIComponent(reportsCursorRef.current)}`,
        {},
      );
      const incoming = data.reports ?? [];
      setReports((prev) => {
        const seen = new Set((prev ?? []).map((r) => r._id));
        return [...(prev ?? []), ...incoming.filter((r) => !seen.has(r._id))];
      });
      reportsCursorRef.current = data.nextCursor ?? null;
      reportsHasMoreRef.current = !!data.hasMore;
      markLoaded("reports");
    } catch {
      // Keep loaded pages; onEndReached can retry on next scroll.
    } finally {
      loadingMoreRef.current = false;
    }
  }, []);

  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    await load();
    setRefreshing(false);
  }, [load]);

  useFocusEffect(
    useCallback(() => {
      // Same freshness window as Home: rapid tab switches reuse the
      // last load; uploads/corrections reset it via the stale flag.
      if (!isFresh("reports")) void load();
    }, [load]),
  );

  const indexed = useMemo(() => (reports ?? []).map((report, i) => ({ report, i })), [reports]);
  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return indexed;
    return indexed.filter(({ report }) =>
      `${report.summaryExcerpt ?? ""} ${report.summary ?? ""} ${report.sourceLab ?? ""} ${report.reportDate ?? ""}`
        .toLowerCase()
        .includes(q),
    );
  }, [indexed, query]);

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }}>
      <PageWash />
      <FlatList
        data={visible}
        keyExtractor={(item) => item.report._id}
        contentContainerStyle={{ padding: 18, paddingBottom: 36 }}
        keyboardShouldPersistTaps="handled"
        onEndReached={() => void loadMoreReports()}
        onEndReachedThreshold={0.4}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={onRefresh}
            tintColor={colors.brand}
            colors={[colors.brand]}
          />
        }
        ListHeaderComponent={
          <>
            <Enter index={0}>
              <ScreenHeader
                title="Previous Reports"
                subtitle={
                  reports
                    ? `${reports.length} report${reports.length === 1 ? "" : "s"} saved`
                    : undefined
                }
              />
            </Enter>

            {(reports ?? []).length > 0 && (
              <Enter index={1}>
                <Field
                  icon={Search}
                  value={query}
                  onChangeText={setQuery}
                  placeholder="Search summaries, labs, or dates"
                  autoCapitalize="none"
                  autoCorrect={false}
                  returnKeyType="search"
                  right={
                    query ? (
                      <TouchableOpacity
                        accessibilityRole="button"
                        accessibilityLabel="Clear search"
                        onPress={() => setQuery("")}
                      >
                        <Text
                          style={{
                            fontFamily: fonts.semiBody,
                            fontSize: 13,
                            color: colors.brandDark,
                          }}
                        >
                          Clear
                        </Text>
                      </TouchableOpacity>
                    ) : undefined
                  }
                />
              </Enter>
            )}

            {!!error && (
              <>
                <Banner tone="danger">{error}</Banner>
                <Button
                  label="Retry"
                  variant="ghost"
                  onPress={() => void load()}
                  style={{ marginBottom: 14 }}
                />
              </>
            )}

            {reports === null && !error && (
              <View>
                {[0, 1, 2].map((k) => (
                  <View
                    key={k}
                    style={{
                      flexDirection: "row",
                      gap: 14,
                      backgroundColor: colors.card,
                      borderWidth: 1,
                      borderColor: colors.line,
                      borderRadius: radius.xl,
                      padding: 16,
                      marginBottom: 14,
                    }}
                  >
                    <Skeleton style={{ width: 52, height: 56, borderRadius: 16 }} />
                    <View style={{ flex: 1, gap: 9 }}>
                      <Skeleton style={{ height: 16, width: "45%" }} />
                      <Skeleton style={{ height: 13, width: "90%" }} />
                      <Skeleton style={{ height: 13, width: "65%" }} />
                    </View>
                  </View>
                ))}
              </View>
            )}
          </>
        }
        renderItem={({ item: { report, i } }) => (
          <Enter index={Math.min(i, 6)}>
            <ReportCard
              report={report}
              index={i}
              onOpen={() => router.push(`/reports/${encodeURIComponent(report._id)}` as Href)}
            />
          </Enter>
        )}
        ListEmptyComponent={
          reports !== null && reports.length === 0 ? (
            <Enter index={1}>
              <View
                style={{
                  backgroundColor: colors.card,
                  borderWidth: 1,
                  borderColor: colors.line,
                  borderRadius: radius.xl,
                  ...shadowCard,
                }}
              >
                <EmptyState
                  icon={FileText}
                  title="No reports yet"
                  body="Upload your first report from the Upload tab and its summary will appear here."
                  actionLabel="Upload a report"
                  onAction={() => router.push("/upload" as Href)}
                />
              </View>
            </Enter>
          ) : reports !== null && reports.length > 0 && visible.length === 0 ? (
            <Enter index={1}>
              <View
                style={{
                  backgroundColor: colors.card,
                  borderWidth: 1,
                  borderColor: colors.line,
                  borderRadius: radius.xl,
                  ...shadowCard,
                }}
              >
                <EmptyState
                  icon={Search}
                  title="No matches"
                  body="No report summaries match your search."
                  actionLabel="Clear search"
                  onAction={() => setQuery("")}
                />
              </View>
            </Enter>
          ) : undefined
        }
        ListFooterComponent={<Disclaimer text={DISCLAIMER_RECORDS} />}
      />
    </View>
  );
}

/** Position marker inside the lab's own printed range (never an invented range). */
function RangeBar({ lab }: { lab: Lab }) {
  if (lab.referenceRangeSource === "not_provided") return null;
  const shown = displayedLabValue(lab);
  const value = Number(shown.value);
  const corrected = lab.confidence === "corrected" || (lab.correctionCount ?? 0) > 0;
  // Bounds follow the DISPLAYED unit: when the corrected value was
  // inverse-converted to the entered unit, bounds invert with it
  // (de-noised only) so the pin compares like with like.
  const inverse = corrected ? correctedInverse(lab) : null;
  const invertBound = (n: number | null | undefined) =>
    n == null ? n : inverse ? Number((n / inverse.factor).toPrecision(8)) : n;
  const min = corrected ? invertBound(lab.refMin) : (lab.original?.refMin ?? lab.refMin);
  const max = corrected ? invertBound(lab.refMax) : (lab.original?.refMax ?? lab.refMax);
  if (!Number.isFinite(value) || min == null || max == null || !(max > min)) return null;
  const span = max - min;
  const lo = min - span * 0.22;
  const hi = max + span * 0.22;
  const pct = (n: number) => Math.min(100, Math.max(0, ((n - lo) / (hi - lo)) * 100));
  const palette = flagPalette(lab.flag);
  return (
    <View style={{ marginTop: 12 }}>
      <View
        style={{ height: 8, borderRadius: 99, backgroundColor: colors.track, overflow: "hidden" }}
      >
        <View
          style={{
            position: "absolute",
            left: `${pct(min)}%`,
            right: `${100 - pct(max)}%`,
            top: 0,
            bottom: 0,
            backgroundColor: colors.brandTint2,
            borderRadius: 99,
          }}
        />
      </View>
      <View
        style={{
          position: "absolute",
          left: `${pct(value)}%`,
          top: -3,
          width: 14,
          height: 14,
          marginLeft: -7,
          borderRadius: 7,
          backgroundColor: palette.ink,
          borderWidth: 2.5,
          borderColor: "#fff",
        }}
      />
    </View>
  );
}

export function ReportDetailScreen({ reportId }: { reportId: string }) {
  useMobileColorScheme();
  const router = useRouter();
  const { scale } = useTextSize();
  const [report, setReport] = useState<Record<string, unknown> | null>(null);
  const [error, setError] = useState("");
  const [errorStatus, setErrorStatus] = useState<number | undefined>();
  const [errorUpgradeUrl, setErrorUpgradeUrl] = useState<string | undefined>();
  const [editLabId, setEditLabId] = useState<string | null>(null);
  const [editValue, setEditValue] = useState("");
  const [editUnit, setEditUnit] = useState("");
  // Unit the editor opened with (the DISPLAYED unit). A cleared unit field
  // falls back to this — never to omission, which the server reads as the
  // stored canonical unit and would convert the typed value (Codex P1).
  const [editBaseUnit, setEditBaseUnit] = useState("");
  const [correctionError, setCorrectionError] = useState("");
  const [notice, setNotice] = useState("");
  const [shareUrl, setShareUrl] = useState("");
  const [shareError, setShareError] = useState("");
  const [shareErrorStatus, setShareErrorStatus] = useState<number | undefined>();
  const [shareErrorUpgradeUrl, setShareErrorUpgradeUrl] = useState<string | undefined>();
  const [fhirText, setFhirText] = useState("");
  const [fhirTruncated, setFhirTruncated] = useState(false);
  const [fhirFullText, setFhirFullText] = useState("");
  const [savingCorrection, setSavingCorrection] = useState(false);
  // Generation token for correction saves: Cancel bumps it so a late
  // completion from the abandoned attempt is ignored instead of unlocking
  // (or closing) a newer save the user started (Codex P2 on PR #53).
  const saveTokenRef = useRef(0);
  // C03: one operation key per edit attempt (lab + value/unit
  // fingerprint), reused across this save's internal retry and across
  // a re-tap after a lost response, so the server replays instead of
  // duplicating correction history.
  const correctionOpRef = useRef<{ labId: string; fingerprint: string; key: string } | null>(null);
  const [sharing, setSharing] = useState(false);
  const [loadingFhir, setLoadingFhir] = useState(false);
  const [showPacket, setShowPacket] = useState(false);
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(async () => {
    setError("");
    setErrorStatus(undefined);
    setErrorUpgradeUrl(undefined);
    try {
      const data = await api.get<{ report: Record<string, unknown> }>(
        `/api/reports/${encodeURIComponent(reportId)}`,
      );
      setReport(data.report ?? null);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not load this report.");
      setErrorStatus(err instanceof ApiError ? err.status : undefined);
      setErrorUpgradeUrl(err instanceof ApiError ? err.upgradeUrl : undefined);
    }
  }, [reportId]);

  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    await load();
    setRefreshing(false);
  }, [load]);

  useEffect(() => {
    void load();
  }, [load]);

  async function saveCorrection(lab: Lab) {
    if (savingCorrection) return;
    const saveToken = ++saveTokenRef.current;
    const value = Number(editValue);
    if (!editValue.trim() || !Number.isFinite(value)) {
      setCorrectionError("Enter a numeric value.");
      return;
    }
    setSavingCorrection(true);
    setCorrectionError("");
    setError("");
    // The unit MUST travel with the value (wave-1 mobile QA B5): the
    // server reads a unit-less entry as already-normalized (SI) units, so
    // correcting "95 mg/dL" to 96 without a unit stored 96 mmol/L with a
    // false HIGH flag. Prefilled from the printed form; editable if the
    // correction is in a different unit.
    const unit = editUnit.trim() || editBaseUnit.trim();
    const fingerprint = `${value}|${unit}`;
    if (
      correctionOpRef.current?.labId !== lab._id ||
      correctionOpRef.current?.fingerprint !== fingerprint
    ) {
      correctionOpRef.current = {
        labId: lab._id,
        fingerprint,
        key: `mobile-${Crypto.randomUUID()}`,
      };
    }
    const operationKey = correctionOpRef.current.key;
    // Per-attempt timeouts are explicit (wave-4 retest: offline error took
    // ~90s at the 25s api default ×2 attempts): 15s per attempt means the
    // two-attempt worst case surfaces an error in ~30s + overhead. A slow
    // first attempt (dev compile) simply succeeds on the immediate retry —
    // the PATCH is idempotent (absolute value).
    const patchCorrection = () =>
      api.patch(
        `/api/reports/${encodeURIComponent(reportId)}/labs/${encodeURIComponent(lab._id)}`,
        unit
          ? { value, unit, operationKey, expectedVersion: lab.__v }
          : { value, operationKey, expectedVersion: lab.__v },
        { timeoutMs: 15_000 },
      );
    // Hard cap per attempt (wave-2 mobile retest): a request started as
    // connectivity returns can hang past the api client's own abort timer,
    // leaving Saving… stuck across Cancel/reopen until relaunch. The PATCH
    // is idempotent (absolute value), so abandoning the wait is safe.
    const withSaveTimeout = <T,>(pending: Promise<T>): Promise<T> => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("correction-save-timeout")), 20_000);
      });
      return Promise.race([pending, timeout]).finally(() => {
        if (timer) clearTimeout(timer);
      });
    };
    try {
      try {
        await withSaveTimeout(patchCorrection());
      } catch (firstErr) {
        if (saveToken !== saveTokenRef.current) return;
        // First-save timeout/network failures (ApiError status 0) often succeed
        // on an immediate retry; this PATCH sets an absolute value, so it is idempotent.
        const retryable = !(firstErr instanceof ApiError) || firstErr.status === 0;
        if (!retryable) throw firstErr;
        await withSaveTimeout(patchCorrection());
      }
      if (saveToken !== saveTokenRef.current) return;
      correctionOpRef.current = null;
      setEditLabId(null);
      setNotice("Correction saved. The lab's printed reference range was kept unchanged.");
      hapticSuccess();
      // A correction changes Home's abnormal-labs preview: force the
      // next Home focus to refetch despite the freshness window.
      markDashboardStale();
      await load();
    } catch (err) {
      if (saveToken !== saveTokenRef.current) return;
      // C03 conflict: definitive server answer — the next save is a new
      // attempt, and the reload shows the winning current value.
      if (err instanceof ApiError && err.status === 409) {
        correctionOpRef.current = null;
        void load();
      }
      // Inline in the editor (wave-1 mobile QA B4): a screen-level banner
      // above the fold read as a silent failure with the editor left open.
      setCorrectionError(
        err instanceof ApiError
          ? err.message
          : "Could not save correction. Check your connection and try again.",
      );
    } finally {
      if (saveToken === saveTokenRef.current) setSavingCorrection(false);
    }
  }

  async function share() {
    if (sharing) return;
    setSharing(true);
    setError("");
    setErrorStatus(undefined);
    setErrorUpgradeUrl(undefined);
    setNotice("");
    setShareError("");
    setShareErrorStatus(undefined);
    setShareErrorUpgradeUrl(undefined);
    setShareUrl("");
    try {
      const data = await api.post<{ url?: string }>("/api/share", {
        reportId,
        email: "",
        expiresInDays: 7,
      });
      if (data.url) {
        setShareUrl(data.url);
        setNotice("Share link created (expires in 7 days).");
        hapticSuccess();
        // The inline link under the Share button is the visible fallback if
        // the system sheet is unavailable or dismissed.
        await Share.share({
          message: `MediClarity report link (expires in 7 days): ${data.url}`,
        }).catch(() => undefined);
      } else {
        setShareError("Share link created, but no link was returned. Please try again.");
      }
    } catch (err) {
      // Inline under the Share button only — also setting the report-level
      // error here would duplicate the same message in the top banner.
      const message = err instanceof ApiError ? err.message : "Could not create share link.";
      setShareError(message);
      setShareErrorStatus(err instanceof ApiError ? err.status : undefined);
      setShareErrorUpgradeUrl(err instanceof ApiError ? err.upgradeUrl : undefined);
    } finally {
      setSharing(false);
    }
  }

  async function loadFhir() {
    if (loadingFhir) return;
    setLoadingFhir(true);
    setError("");
    try {
      const bundle = await api.get<unknown>(`/api/reports/${encodeURIComponent(reportId)}/fhir`);
      const full = JSON.stringify(bundle, null, 2);
      setFhirFullText(full);
      setFhirTruncated(full.length > 6000);
      setFhirText(full.slice(0, 6000));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not load FHIR export.");
    } finally {
      setLoadingFhir(false);
    }
  }

  const labs = ((report?.labs as Lab[] | undefined) ?? []) as Lab[];
  const education = ((report?.education as EducationCard[] | undefined) ?? []) as EducationCard[];
  const criticalItems = ((report?.criticalLabs as CriticalItem[] | undefined) ??
    []) as CriticalItem[];
  const sensitivityFlags = ((report?.sensitivityFlags as string[] | undefined) ?? []) as string[];
  const patientMismatch = Boolean(report?.patientMismatch);
  const summaryDegraded = Boolean(report?.summaryDegraded);
  const summaryStale = report?.summaryStale === true;
  const hasCorrectedLabs = labs.some(
    (lab) => lab.confidence === "corrected" || (lab.correctionCount ?? 0) > 0,
  );
  const hasCritical =
    criticalItems.length > 0 || labs.some((l) => l.labMarkedCritical || l.flag === "critical");
  const createdAt = typeof report?.createdAt === "string" ? report.createdAt : undefined;
  const reportDate = typeof report?.reportDate === "string" ? report.reportDate : undefined;
  const bodySize = Math.round(15 * scale);
  const bodyLine = Math.round(23 * scale);

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }}>
      <PageWash />
      <ScrollView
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
        <PressScale
          onPress={() => {
            // The label promises the list: navigate pops to the existing
            // reports screen when present (tabs keep per-tab state), while
            // a plain back() can land on the previous TAB (Home).
            router.navigate("/reports" as Href);
          }}
          accessibilityLabel="Back to reports"
          style={{ alignSelf: "flex-start", marginBottom: 14 }}
        >
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              gap: 4,
              backgroundColor: colors.card,
              borderWidth: 1,
              borderColor: colors.line,
              borderRadius: radius.pill,
              paddingLeft: 8,
              paddingRight: 14,
              paddingVertical: 8,
              ...shadowCard,
            }}
          >
            <ChevronLeft size={17} color={colors.brandDark} />
            <Text style={{ fontFamily: fonts.semiBody, fontSize: 14, color: colors.brandDark }}>
              Reports
            </Text>
          </View>
        </PressScale>

        <ScreenHeader
          title="Report Details"
          subtitle={
            reportDate
              ? // Calendar day (printed report date): pin UTC to avoid TZ shift.
                new Date(reportDate).toLocaleDateString(undefined, {
                  day: "numeric",
                  month: "long",
                  year: "numeric",
                  timeZone: "UTC",
                })
              : createdAt
                ? new Date(createdAt).toLocaleDateString(undefined, {
                    day: "numeric",
                    month: "long",
                    year: "numeric",
                  })
                : undefined
          }
        />

        {!!error && (
          <View style={{ marginBottom: 12 }}>
            <Banner tone="danger">{error}</Banner>
            {errorStatus === 402 && (
              <Button
                label="Compare plans on web"
                variant="ghost"
                onPress={() =>
                  void Linking.openURL(safeUpgradeUrl(WEB_APP_URL, errorUpgradeUrl)).catch(
                    () => undefined,
                  )
                }
              />
            )}
            {!report && <Button label="Retry" variant="ghost" onPress={() => void load()} />}
          </View>
        )}
        {!!notice && (
          <Banner tone="ok">
            <Text
              style={{
                fontFamily: fonts.medium,
                fontSize: 14,
                color: colors.brandDark,
                lineHeight: 20,
              }}
            >
              {notice}
            </Text>
          </Banner>
        )}
        {!report && !error && (
          <View>
            <Skeleton style={{ height: 130, borderRadius: radius.xl, marginBottom: 14 }} />
            <Skeleton style={{ height: 120, borderRadius: radius.xl, marginBottom: 14 }} />
            <Skeleton style={{ height: 120, borderRadius: radius.xl }} />
          </View>
        )}

        {hasCritical && (
          <View
            style={{
              backgroundColor: colors.danger,
              borderRadius: radius.xl,
              padding: 18,
              marginBottom: 16,
            }}
          >
            <Text
              style={{
                fontFamily: fonts.displayBold,
                fontSize: 16,
                color: "#fff",
                marginBottom: 6,
              }}
            >
              A result needs prompt attention
            </Text>
            {criticalItems.length > 0 ? (
              criticalItems.map((item, idx) => (
                <Text
                  key={item._id ?? idx}
                  style={{
                    fontFamily: fonts.body,
                    fontSize: 14,
                    color: "rgba(255,255,255,0.95)",
                    lineHeight: 21,
                    marginBottom: 4,
                  }}
                >
                  • {item.directive}
                </Text>
              ))
            ) : (
              <Text
                style={{
                  fontFamily: fonts.body,
                  fontSize: 14,
                  color: "rgba(255,255,255,0.95)",
                  lineHeight: 21,
                }}
              >
                A result on this report is marked critical by the lab. Please contact your doctor
                promptly. If you feel unwell, call 112 (India) or your local emergency number.
              </Text>
            )}
          </View>
        )}

        {patientMismatch && (
          <Banner tone="warn">
            This report appears to be for a different person — the printed name doesn&apos;t match
            your profile name. Please verify it before sharing.
          </Banner>
        )}

        {sensitivityFlags.length > 0 && (
          <Banner tone="ok">
            <Text
              style={{
                fontFamily: fonts.body,
                fontSize: 13.5,
                color: colors.brandDark,
                lineHeight: 20,
              }}
            >
              Reference ranges can differ for{" "}
              {sensitivityFlags.map((f) => SENSITIVITY_LABELS[f] ?? f).join(", ")}. Ranges shown are
              exactly as printed on your report — discuss them with your doctor.
            </Text>
          </Banner>
        )}

        {summaryDegraded && (
          <Banner tone="warn">
            Simplified summary: wording was generated automatically from your results because the
            summary service was unavailable. Please discuss the results with your doctor.
          </Banner>
        )}

        {summaryStale && (
          <Banner tone="warn">
            This summary was written before the latest correction. The values below are current.
          </Banner>
        )}

        {typeof report?.summary === "string" && (
          <Enter index={1}>
            <View
              style={{
                backgroundColor: colors.card,
                borderWidth: 1,
                borderColor: colors.line,
                borderRadius: radius.xl,
                padding: 18,
                marginBottom: 20,
                ...shadowCard,
              }}
            >
              <Text
                style={{
                  fontFamily: fonts.bold,
                  fontSize: 11,
                  letterSpacing: 1.4,
                  color: colors.brand,
                  marginBottom: 8,
                }}
              >
                SUMMARY
              </Text>
              {hasCorrectedLabs && (
                <Text
                  style={{
                    fontFamily: fonts.body,
                    fontSize: Math.round(12.5 * scale),
                    color: colors.muted,
                    lineHeight: Math.round(18 * scale),
                    marginBottom: 8,
                  }}
                >
                  {"Summary reflects the original report text. Corrected values are marked below."}
                </Text>
              )}
              <Text
                style={{
                  fontFamily: fonts.body,
                  fontSize: bodySize,
                  color: colors.ink,
                  lineHeight: bodyLine,
                }}
              >
                {plainTextSummary(report.summary)}
              </Text>
            </View>
          </Enter>
        )}

        {report && (
          <Text
            style={{
              fontFamily: fonts.displayBold,
              fontSize: 18,
              color: colors.ink,
              marginBottom: 12,
            }}
          >
            Results
            <Text style={{ fontFamily: fonts.medium, fontSize: 14, color: colors.muted }}>
              {" "}
              · {labs.length}
            </Text>
          </Text>
        )}

        {labs.map((lab, labIndex) => {
          const palette = flagPalette(lab.flag);
          const corrected = lab.confidence === "corrected" || (lab.correctionCount ?? 0) > 0;
          const shown = displayedLabValue(lab);
          const rangeMin = corrected ? lab.refMin : (lab.original?.refMin ?? lab.refMin);
          const rangeMax = corrected ? lab.refMax : (lab.original?.refMax ?? lab.refMax);
          const rangeUnit = corrected ? lab.unit : (lab.original?.unit ?? lab.unit);
          const hasRange =
            lab.referenceRangeSource !== "not_provided" &&
            (Boolean(lab.refText) || rangeMin != null || rangeMax != null);

          return (
            <Enter key={lab._id} index={Math.min(labIndex, 5)}>
              <View
                style={{
                  backgroundColor: colors.card,
                  borderWidth: 1,
                  borderColor: colors.line,
                  borderRadius: radius.xl,
                  padding: 18,
                  marginBottom: 14,
                  ...shadowCard,
                }}
              >
                <View
                  style={{
                    flexDirection: "row",
                    alignItems: "flex-start",
                    justifyContent: "space-between",
                    gap: 10,
                  }}
                >
                  <Text
                    style={{
                      flex: 1,
                      fontFamily: fonts.semiBody,
                      fontSize: 16,
                      color: colors.ink,
                      lineHeight: 21,
                    }}
                  >
                    {lab.canonicalName || lab.test || "Result"}
                  </Text>
                  <FlagChip label={palette.label} ink={palette.ink} bg={palette.bg} />
                </View>

                <Text
                  style={{
                    fontFamily: fonts.display,
                    fontSize: 30,
                    color: colors.ink,
                    marginTop: 10,
                  }}
                >
                  {shown.value}
                  {!!shown.unit && (
                    <Text style={{ fontFamily: fonts.body, fontSize: 15, color: colors.muted }}>
                      {" "}
                      {shown.unit}
                    </Text>
                  )}
                </Text>

                <RangeBar lab={lab} />

                <Text
                  style={{
                    fontFamily: fonts.body,
                    fontSize: 13,
                    color: colors.muted,
                    lineHeight: 19,
                    marginTop: 10,
                  }}
                >
                  {hasRange
                    ? lab.refText
                      ? `Lab range: ${lab.refText}`
                      : `Lab range: ${rangeMin ?? "…"}–${rangeMax ?? "…"} ${rangeUnit ?? ""}`.trim()
                    : "Reference range not provided by the lab."}
                  {lab.confidence === "text"
                    ? " · From PDF text"
                    : corrected
                      ? " · Corrected by you"
                      : lab.confidence === "ocr"
                        ? " · Read from photo/scan — verify"
                        : ""}
                </Text>

                {lab.flagDiscrepancy && !!lab.flagAsPrinted && (
                  <Text
                    style={{
                      fontFamily: fonts.body,
                      fontSize: 12,
                      color: colors.warnInk,
                      marginTop: 4,
                    }}
                  >
                    Lab printed status: {lab.flagAsPrinted}
                  </Text>
                )}

                {lab.unitConflict && (
                  <Text
                    style={{
                      fontFamily: fonts.body,
                      fontSize: 12,
                      color: colors.warnInk,
                      marginTop: 4,
                    }}
                  >
                    Units differ in this report — converted for trends.
                  </Text>
                )}

                {lab.valueGrounded === false && (
                  <Text
                    style={{
                      fontFamily: fonts.body,
                      fontSize: 12,
                      color: colors.warnInk,
                      marginTop: 4,
                    }}
                  >
                    Needs review: this value could not be verified against the printed report.
                  </Text>
                )}

                {!!lab.sourceSpan?.quote && (
                  <View
                    style={{
                      backgroundColor: colors.brandTint,
                      borderRadius: radius.md,
                      padding: 12,
                      marginTop: 10,
                    }}
                  >
                    <Text
                      style={{
                        fontFamily: fonts.body,
                        fontSize: 13,
                        fontStyle: "italic",
                        color: colors.brandDark,
                        lineHeight: 19,
                      }}
                    >
                      Source{lab.sourceSpan.page ? ` (p. ${lab.sourceSpan.page})` : ""}: “
                      {lab.sourceSpan.quote}”
                    </Text>
                  </View>
                )}

                {editLabId === lab._id ? (
                  <View style={{ marginTop: 14 }}>
                    <Field
                      value={editValue}
                      onChangeText={setEditValue}
                      placeholder="Corrected value"
                      keyboardType="numeric"
                      autoFocus
                    />
                    <Field
                      value={editUnit}
                      onChangeText={setEditUnit}
                      placeholder="Unit (as printed, e.g. mg/dL)"
                      autoCapitalize="none"
                      autoCorrect={false}
                    />
                    {!!correctionError && (
                      <Text
                        accessibilityRole="alert"
                        style={{
                          fontFamily: fonts.medium,
                          fontSize: 13,
                          color: colors.danger,
                          marginBottom: 10,
                        }}
                      >
                        {correctionError}
                      </Text>
                    )}
                    <Button
                      label={savingCorrection ? "Saving…" : "Save correction"}
                      loading={savingCorrection}
                      onPress={() => void saveCorrection(lab)}
                    />
                    <Button
                      label="Cancel"
                      variant="ghost"
                      onPress={() => {
                        saveTokenRef.current += 1;
                        setEditLabId(null);
                        setSavingCorrection(false);
                        setCorrectionError("");
                        setError("");
                      }}
                      style={{ marginBottom: 0 }}
                    />
                  </View>
                ) : (
                  <TouchableOpacity
                    accessibilityRole="button"
                    accessibilityLabel={`Edit value for ${lab.canonicalName || lab.test || "result"}`}
                    style={{ marginTop: 12, alignSelf: "flex-start" }}
                    onPress={() => {
                      setEditLabId(lab._id);
                      setEditValue(shown.value);
                      setEditUnit(shown.unit);
                      setEditBaseUnit(shown.unit);
                      setCorrectionError("");
                    }}
                  >
                    <Text
                      style={{
                        fontFamily: fonts.semiBody,
                        fontSize: 14.5,
                        color: colors.brandDark,
                      }}
                    >
                      Edit value
                    </Text>
                  </TouchableOpacity>
                )}
              </View>
            </Enter>
          );
        })}

        {education.length > 0 && (
          <View style={{ marginTop: 6, marginBottom: 14 }}>
            <Text
              style={{
                fontFamily: fonts.displayBold,
                fontSize: 18,
                color: colors.ink,
                marginBottom: 10,
              }}
            >
              Topics to understand
            </Text>
            {education.map((card) => (
              <View
                key={card._id}
                style={{
                  backgroundColor: colors.card,
                  borderWidth: 1,
                  borderColor: colors.line,
                  borderRadius: radius.xl,
                  padding: 16,
                  marginBottom: 10,
                }}
              >
                <Text
                  style={{
                    fontFamily: fonts.displayBold,
                    fontSize: 15.5,
                    color: colors.ink,
                    marginBottom: 4,
                  }}
                >
                  {card.title}
                </Text>
                <Text
                  style={{
                    fontFamily: fonts.body,
                    fontSize: 14,
                    color: colors.muted,
                    lineHeight: 20,
                  }}
                >
                  {card.summary}
                </Text>
              </View>
            ))}
          </View>
        )}

        {report && (
          <View style={{ marginTop: 8 }}>
            <Button
              label={sharing ? "Creating share link…" : "Share 7 days"}
              loading={sharing}
              onPress={() => void share()}
            />
            {!!shareError && (
              <View style={{ marginBottom: 12 }}>
                <Banner tone="danger">{shareError}</Banner>
                {shareErrorStatus === 402 && (
                  <Button
                    label="Compare plans on web"
                    variant="ghost"
                    onPress={() =>
                      void Linking.openURL(safeUpgradeUrl(WEB_APP_URL, shareErrorUpgradeUrl)).catch(
                        () => undefined,
                      )
                    }
                    style={{ marginBottom: 0 }}
                  />
                )}
              </View>
            )}
            {!!shareUrl && (
              <View style={{ marginBottom: 12 }}>
                <Text
                  style={{
                    fontFamily: fonts.medium,
                    fontSize: 13.5,
                    color: colors.brandDark,
                    marginBottom: 6,
                  }}
                >
                  Share link created (expires in 7 days):
                </Text>
                <Text
                  selectable
                  style={{
                    fontFamily: fonts.body,
                    fontSize: 12.5,
                    color: colors.brandDark,
                    marginBottom: 8,
                  }}
                >
                  {shareUrl}
                </Text>
                <Button
                  label="Share link again"
                  variant="ghost"
                  onPress={() =>
                    void Share.share({
                      message: `MediClarity report link (expires in 7 days): ${shareUrl}`,
                    }).catch(() => undefined)
                  }
                  style={{ marginBottom: 0 }}
                />
              </View>
            )}
            <Button
              label={showPacket ? "Hide doctor visit summary" : "Doctor visit summary"}
              variant="ghost"
              onPress={() => setShowPacket((v) => !v)}
            />
            <Button
              label={loadingFhir ? "Loading FHIR…" : "View FHIR export"}
              variant="ghost"
              loading={loadingFhir}
              onPress={loadFhir}
            />
            <Button
              label="Open full report & 3D Explain on web"
              variant="ghost"
              onPress={() =>
                void Linking.openURL(`${WEB_APP_URL}/dashboard/reports`).catch(() => undefined)
              }
              style={{ marginBottom: 0 }}
            />
          </View>
        )}

        {showPacket && report && (
          <View
            style={{
              backgroundColor: colors.card,
              borderWidth: 1.5,
              borderColor: colors.brand,
              borderRadius: radius.xl,
              padding: 18,
              marginTop: 14,
            }}
          >
            <Text
              style={{
                fontFamily: fonts.bold,
                fontSize: 11,
                letterSpacing: 1.4,
                color: colors.brand,
                marginBottom: 6,
              }}
            >
              DOCTOR VISIT PACKET
            </Text>
            <Text
              style={{
                fontFamily: fonts.body,
                fontSize: Math.round(13.5 * scale),
                color: colors.muted,
                marginBottom: 12,
              }}
            >
              Bring this screen (or download the printable PDF on web) to your appointment.
            </Text>
            {patientMismatch && (
              <Text
                style={{
                  fontFamily: fonts.semiBody,
                  fontSize: Math.round(13 * scale),
                  color: colors.warnInk,
                  marginBottom: 10,
                }}
              >
                ⚠ Printed patient name does not match your profile name — verify this report belongs
                to the patient.
              </Text>
            )}
            {labs.map((lab) => {
              const shown = displayedLabValue(lab);
              const corrected = lab.confidence === "corrected" || (lab.correctionCount ?? 0) > 0;
              const min = corrected ? lab.refMin : (lab.original?.refMin ?? lab.refMin);
              const max = corrected ? lab.refMax : (lab.original?.refMax ?? lab.refMax);
              const hasRange =
                lab.referenceRangeSource !== "not_provided" &&
                (Boolean(lab.refText) || min != null || max != null);
              const rangeStr = hasRange
                ? lab.refText || `ref ${min ?? "…"}–${max ?? "…"}`
                : "range not provided";
              const srcStr =
                lab.confidence === "text"
                  ? "PDF text"
                  : corrected
                    ? "corrected"
                    : lab.confidence === "ocr"
                      ? "OCR — verify"
                      : "";
              return (
                <Text
                  key={`pkt-${lab._id}`}
                  style={{
                    fontFamily: fonts.body,
                    fontSize: Math.round(14 * scale),
                    color: colors.ink,
                    marginBottom: 6,
                    lineHeight: Math.round(20 * scale),
                  }}
                >
                  • {lab.canonicalName || lab.test}: {shown.value} {shown.unit} (
                  {lab.flag ?? "unknown"}; {rangeStr}
                  {srcStr ? `; ${srcStr}` : ""})
                </Text>
              );
            })}
            <Text
              style={{
                fontFamily: fonts.body,
                fontSize: Math.round(12 * scale),
                color: colors.muted,
                marginTop: 10,
              }}
            >
              For information only, not medical advice or diagnosis. Verify all rows against the
              source report.
            </Text>
          </View>
        )}

        {!!fhirText && (
          <View
            style={{
              backgroundColor: colors.ink,
              borderRadius: radius.xl,
              padding: 16,
              marginTop: 14,
            }}
          >
            {fhirTruncated && (
              <Text
                style={{
                  fontFamily: fonts.medium,
                  fontSize: 12,
                  color: "#fde68a",
                  marginBottom: 8,
                }}
              >
                Preview truncated to 6,000 characters. Use Share below for the full FHIR bundle.
              </Text>
            )}
            <Text
              selectable
              style={{ fontFamily: "monospace", fontSize: 11.5, lineHeight: 17, color: "#a7f3ea" }}
            >
              {fhirText}
            </Text>
            <Button
              label="Share full FHIR JSON"
              variant="white"
              onPress={() =>
                void Share.share({ message: fhirFullText || fhirText }).catch(() => undefined)
              }
              style={{ marginTop: 12, marginBottom: 0 }}
            />
          </View>
        )}
        <Disclaimer text={DISCLAIMER_RECORDS} />
      </ScrollView>
    </View>
  );
}
