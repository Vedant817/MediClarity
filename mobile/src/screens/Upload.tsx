import { useRef, useState } from "react";
import {
  Image,
  KeyboardAvoidingView,
  Linking,
  Platform,
  ScrollView,
  Text,
  View,
} from "react-native";
import * as DocumentPicker from "expo-document-picker";
import * as ImagePicker from "expo-image-picker";
import { useRouter, type Href } from "expo-router";
import { markDashboardStale } from "../dashboard-cache";
import Building2 from "lucide-react-native/icons/building-2";
import CalendarDays from "lucide-react-native/icons/calendar-days";
import Camera from "lucide-react-native/icons/camera";
import Check from "lucide-react-native/icons/check";
import CloudUpload from "lucide-react-native/icons/cloud-upload";
import FileText from "lucide-react-native/icons/file-text";
import ImageIcon from "lucide-react-native/icons/image";
import X from "lucide-react-native/icons/x";
import {
  ApiError,
  MAX_REPORT_BYTES,
  safeUpgradeUrl,
  uploadReportFile,
  type UploadReportResult,
} from "../api";
import {
  Banner,
  Button,
  Disclaimer,
  Enter,
  Field,
  IconBadge,
  ListRow,
  PressScale,
  ScreenHeader,
  hapticSuccess,
  PageWash,
} from "../components/ui";
import { useTextSize } from "../text-size";
import { assessPhotoQuality } from "../lib/photo-quality";
import {
  DISCLAIMER_RECORDS,
  WEB_APP_URL,
  colors,
  fonts,
  plainTextSummary,
  radius,
  shadowCard,
  useMobileColorScheme,
} from "../theme";

type Picked = {
  uri: string;
  name: string;
  type: string;
  size?: number;
  width?: number | null;
  height?: number | null;
};

const ALLOWED_MIMES = new Set([
  "application/pdf",
  "image/jpeg",
  "image/jpg",
  "image/png",
  "image/webp",
  "image/heic",
  "image/heif",
]);

function inferReportMime(name: string, rawMime?: string | null): string | null {
  const mime = (rawMime ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
  if (ALLOWED_MIMES.has(mime)) return mime === "image/jpg" ? "image/jpeg" : mime;
  const lower = name.toLowerCase();
  if (lower.endsWith(".pdf")) return "application/pdf";
  if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
  if (lower.endsWith(".png")) return "image/png";
  if (lower.endsWith(".webp")) return "image/webp";
  if (lower.endsWith(".heic")) return "image/heic";
  if (lower.endsWith(".heif")) return "image/heif";
  return null;
}

const STEPS = ["Choose file", "Add details", "Upload"] as const;

function isValidIsoDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const d = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(d.valueOf()) && d.toISOString().slice(0, 10) === value;
}

export default function UploadScreen() {
  useMobileColorScheme();
  const router = useRouter();
  const { scale } = useTextSize();
  const [picked, setPicked] = useState<Picked | null>(null);
  const [sourceLab, setSourceLab] = useState("");
  const [reportDate, setReportDate] = useState("");
  const [busy, setBusy] = useState(false);
  const [progressLabel, setProgressLabel] = useState("");
  const [error, setError] = useState("");
  const [errorCode, setErrorCode] = useState<string | undefined>();
  const [errorStatus, setErrorStatus] = useState<number | undefined>();
  const [errorUpgradeUrl, setErrorUpgradeUrl] = useState<string | undefined>();
  const [permSettingsPrompt, setPermSettingsPrompt] = useState(false);
  const [success, setSuccess] = useState("");
  const [savedReportId, setSavedReportId] = useState<string | null>(null);
  const [isDuplicate, setIsDuplicate] = useState(false);
  const [uncertainUpload, setUncertainUpload] = useState(false);
  const uploadAbortRef = useRef<AbortController | null>(null);

  function resetFeedback() {
    setError("");
    setErrorCode(undefined);
    setErrorStatus(undefined);
    setErrorUpgradeUrl(undefined);
    setPermSettingsPrompt(false);
    setSuccess("");
    setSavedReportId(null);
    setIsDuplicate(false);
    setUncertainUpload(false);
    setProgressLabel("");
  }

  function acceptPicked(candidate: Picked) {
    resetFeedback();
    if (typeof candidate.size === "number") {
      if (candidate.size <= 0) {
        setError("This file is empty. Please choose a valid PDF or photo.");
        return;
      }
      if (candidate.size > MAX_REPORT_BYTES) {
        setError("This file is larger than 15 MB. Please choose a smaller PDF or photo.");
        return;
      }
    }
    setPicked(candidate);
  }

  async function pickDocument() {
    setError("");
    setPermSettingsPrompt(false);
    try {
      const result = await DocumentPicker.getDocumentAsync({
        type: ["application/pdf", "image/*"],
        copyToCacheDirectory: true,
        multiple: false,
      });
      if (result.canceled || !result.assets?.[0]) return;
      const asset = result.assets[0];
      const name = asset.name || "report";
      const mime = inferReportMime(name, asset.mimeType);
      if (!mime) {
        setError("Unsupported file type. Choose a PDF, JPEG, PNG, WebP, or HEIC report.");
        return;
      }
      acceptPicked({
        uri: asset.uri,
        name,
        type: mime,
        size: asset.size,
      });
    } catch {
      setError("Could not open your file picker. Please try again.");
    }
  }

  async function takePhoto() {
    setError("");
    setPermSettingsPrompt(false);
    try {
      const permission = await ImagePicker.requestCameraPermissionsAsync();
      if (!permission.granted) {
        setPermSettingsPrompt(!permission.canAskAgain);
        setError(
          "Camera permission is needed to photograph a report. You can pick a file instead.",
        );
        return;
      }
      const result = await ImagePicker.launchCameraAsync({
        mediaTypes: ["images"],
        quality: 0.85,
        // U02: let the user crop out background/clutter before upload.
        // Skipping the crop keeps the full frame — nothing is uploaded
        // uncropped silently beyond what the user just framed.
        allowsEditing: true,
      });
      if (result.canceled || !result.assets?.[0]) return;
      const asset = result.assets[0];
      const name = asset.fileName || "photo.jpg";
      const mime = inferReportMime(name, asset.mimeType) ?? "image/jpeg";
      acceptPicked({
        uri: asset.uri,
        name,
        type: mime,
        size: asset.fileSize,
        width: asset.width,
        height: asset.height,
      });
    } catch {
      setError("Could not open the camera. You can pick a file instead.");
    }
  }

  async function pickFromGallery() {
    setError("");
    setPermSettingsPrompt(false);
    try {
      const permission = await ImagePicker.requestMediaLibraryPermissionsAsync();
      if (!permission.granted) {
        setPermSettingsPrompt(!permission.canAskAgain);
        setError(
          "Photo library permission is needed to choose an image. You can pick a file instead.",
        );
        return;
      }
      const result = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ["images"],
        quality: 0.85,
        allowsEditing: true,
      });
      if (result.canceled || !result.assets?.[0]) return;
      const asset = result.assets[0];
      const name = asset.fileName || "photo.jpg";
      const mime = inferReportMime(name, asset.mimeType) ?? "image/jpeg";
      acceptPicked({
        uri: asset.uri,
        name,
        type: mime,
        size: asset.fileSize,
        width: asset.width,
        height: asset.height,
      });
    } catch {
      setError("Could not open your photo library. Please try again.");
    }
  }

  async function upload() {
    if (!picked || busy) return;
    const trimmedDate = reportDate.trim();
    if (trimmedDate && !isValidIsoDate(trimmedDate)) {
      setError("Use YYYY-MM-DD for the report date (for example, 2026-12-29), or leave it blank.");
      return;
    }

    const controller = new AbortController();
    uploadAbortRef.current = controller;
    setBusy(true);
    resetFeedback();
    setProgressLabel("Preparing file…");
    try {
      const data = await uploadReportFile<UploadReportResult>(
        picked,
        {
          sourceLab,
          reportDate: trimmedDate || undefined,
        },
        (label) => setProgressLabel(label),
        controller.signal,
      );
      hapticSuccess();
      setPicked(null);
      setSourceLab("");
      setReportDate("");
      if (data?.duplicate) {
        const id = data.id || data.reportId || null;
        setSavedReportId(id);
        setIsDuplicate(true);
        setSuccess(
          "This exact report is already in your account — no duplicate was added and your upload count was not used.",
        );
        return;
      }
      const summary = data?.report?.summary || data?.summary || "";
      markDashboardStale();
      setSavedReportId(data?.report?.id || data?.id || null);
      // Dedupe: server summaries already open with a "Your results" heading
      // followed by "<n> results were read…", so prepending "Upload successful!"
      // to the raw text repeated the results wording. Strip that heading (and
      // any repeated success prefix) before adding ours.
      const plainSummary = plainTextSummary(summary)
        .replace(/^upload successful!?\s*/i, "")
        .replace(/^your results\s*\n+/i, "")
        .trim();
      setSuccess(
        plainSummary
          ? `Upload successful! ${plainSummary}`
          : "Upload successful! Your report is ready.",
      );
    } catch (err) {
      if (err instanceof ApiError) {
        setError(err.message);
        setErrorCode(err.code);
        setErrorStatus(err.status);
        setErrorUpgradeUrl(err.upgradeUrl);
      } else {
        setError("Upload could not finish. Check your connection and try again.");
      }
      // A network-level failure (no HTTP response) leaves the outcome
      // unknown: the server may have ingested the report while the client
      // lost the reply (wave-1 mobile QA B13). Say so and point at Reports
      // instead of asserting failure; retry dedupes safely either way.
      if (!(err instanceof ApiError) || err.status === 0) {
        setUncertainUpload(true);
      }
    } finally {
      uploadAbortRef.current = null;
      setBusy(false);
      setProgressLabel("");
    }
  }

  const stepIndex = busy ? 2 : picked ? 1 : 0;

  return (
    <KeyboardAvoidingView
      style={{ flex: 1, backgroundColor: colors.bg }}
      behavior={Platform.OS === "ios" ? "padding" : undefined}
    >
      <PageWash />
      <ScrollView
        contentContainerStyle={{ padding: 18, paddingBottom: 40 }}
        keyboardShouldPersistTaps="handled"
      >
        <Enter index={0}>
          <ScreenHeader
            title="Upload Medical Reports"
            subtitle="PDF, JPEG, PNG, WebP, or HEIC — up to 15 MB."
          />
        </Enter>

        <Enter index={1}>
          <View style={{ flexDirection: "row", alignItems: "center", marginBottom: 20 }}>
            {STEPS.map((s, i) => (
              <View
                key={s}
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  flex: i === STEPS.length - 1 ? 0 : 1,
                }}
              >
                <View
                  style={{
                    width: 26,
                    height: 26,
                    borderRadius: 13,
                    backgroundColor: i <= stepIndex ? colors.brand : colors.track,
                    alignItems: "center",
                    justifyContent: "center",
                  }}
                >
                  {i < stepIndex ? (
                    <Check size={14} color="#fff" strokeWidth={3} />
                  ) : (
                    <Text
                      style={{
                        fontFamily: fonts.bold,
                        fontSize: 12,
                        color: i === stepIndex ? "#fff" : colors.muted,
                      }}
                    >
                      {i + 1}
                    </Text>
                  )}
                </View>
                <Text
                  style={{
                    fontFamily: fonts.semiBody,
                    fontSize: 12.5,
                    color: i <= stepIndex ? colors.brandDark : colors.muted,
                    marginLeft: 6,
                    marginRight: 8,
                  }}
                >
                  {s}
                </Text>
                {i < STEPS.length - 1 && (
                  <View
                    style={{
                      flex: 1,
                      height: 2,
                      borderRadius: 1,
                      backgroundColor: i < stepIndex ? colors.brand : colors.track,
                      marginRight: 8,
                    }}
                  />
                )}
              </View>
            ))}
          </View>
        </Enter>

        <Enter index={2}>
          <PressScale
            onPress={pickDocument}
            disabled={busy}
            accessibilityLabel="Pick a PDF or photo file"
          >
            <View
              style={{
                borderWidth: 2,
                borderStyle: "dashed",
                borderColor: picked ? colors.brand : colors.brandTint2,
                backgroundColor: picked ? colors.brandTint : colors.card,
                borderRadius: radius.xxl,
                paddingVertical: 28,
                paddingHorizontal: 20,
                alignItems: "center",
                marginBottom: 16,
              }}
            >
              <IconBadge icon={CloudUpload} size={60} tint={colors.brandTint} ink={colors.brand} />
              <Text
                style={{
                  fontFamily: fonts.displayBold,
                  fontSize: 17,
                  color: colors.ink,
                  marginTop: 14,
                }}
              >
                {picked ? "File ready to upload" : "Add your report"}
              </Text>
              <Text
                style={{
                  fontFamily: fonts.body,
                  fontSize: 13.5,
                  color: colors.muted,
                  lineHeight: 20,
                  marginTop: 5,
                  textAlign: "center",
                }}
              >
                Tap to choose a PDF or photo. Lay the page flat, use bright even light, and keep the
                whole page visible including the header.
              </Text>
            </View>
          </PressScale>
        </Enter>

        <Enter index={3}>
          <View
            style={{
              backgroundColor: colors.card,
              borderWidth: 1,
              borderColor: colors.line,
              borderRadius: radius.xl,
              marginBottom: 18,
              overflow: "hidden",
              ...shadowCard,
            }}
          >
            <ListRow
              icon={FileText}
              title="Pick a PDF or photo file"
              subtitle="From Files on this device"
              onPress={busy ? undefined : pickDocument}
            />
            <ListRow
              icon={Camera}
              title="Photograph the report"
              subtitle="Use your camera"
              onPress={busy ? undefined : takePhoto}
            />
            <ListRow
              icon={ImageIcon}
              title="Choose from gallery"
              subtitle="Photos already on this device"
              onPress={busy ? undefined : pickFromGallery}
              last
            />
          </View>
        </Enter>

        {!!error && (
          <View style={{ marginBottom: 14 }}>
            <Banner tone="danger">{error}</Banner>
            {uncertainUpload && (
              <>
                <Banner tone="warn">
                  We couldn&apos;t confirm whether this upload finished — the report may already be
                  in your account. Check Reports before uploading again; duplicates are rejected
                  safely.
                </Banner>
                <Button
                  label="Check Reports"
                  variant="ghost"
                  onPress={() => router.push("/reports" as Href)}
                  style={{ marginBottom: 8 }}
                />
              </>
            )}
            {permSettingsPrompt && (
              <Button
                label="Open App Settings"
                variant="ghost"
                onPress={() => void Linking.openSettings().catch(() => undefined)}
                style={{ marginBottom: 8 }}
              />
            )}
            {errorStatus === 402 && (
              <Button
                label="Compare plans on web"
                variant="ghost"
                onPress={() =>
                  void Linking.openURL(safeUpgradeUrl(WEB_APP_URL, errorUpgradeUrl)).catch(
                    () => undefined,
                  )
                }
                style={{ marginBottom: 0 }}
              />
            )}
            {errorCode === "AI_CONSENT_WITHDRAWN" && (
              <Button
                label="Open Privacy Settings"
                variant="ghost"
                onPress={() => router.push("/more/settings" as Href)}
                style={{ marginBottom: 0 }}
              />
            )}
          </View>
        )}

        {!!success && (
          <View style={{ marginBottom: 14 }}>
            <Banner
              tone="ok"
              icon={<Check size={19} color={colors.brandDark} style={{ marginTop: 1 }} />}
            >
              <Text
                style={{
                  fontFamily: fonts.medium,
                  fontSize: Math.round(14 * scale),
                  color: colors.brandDark,
                  lineHeight: Math.round(20 * scale),
                }}
              >
                {success}
              </Text>
            </Banner>
            <Button
              label={isDuplicate ? "Open existing report" : "View report"}
              onPress={() =>
                router.push((savedReportId ? `/reports/${savedReportId}` : "/reports") as Href)
              }
              style={{ marginBottom: 0 }}
            />
          </View>
        )}

        {picked && (
          <Enter index={4}>
            <View
              style={{
                backgroundColor: colors.card,
                borderWidth: 1,
                borderColor: colors.line,
                borderRadius: radius.xl,
                padding: 16,
                marginBottom: 18,
                ...shadowCard,
              }}
            >
              <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
                <IconBadge icon={FileText} size={40} />
                <View style={{ flex: 1 }}>
                  <Text
                    style={{ fontFamily: fonts.semiBody, fontSize: 14.5, color: colors.ink }}
                    numberOfLines={2}
                  >
                    {picked.name}
                  </Text>
                  {typeof picked.size === "number" && (
                    <Text
                      style={{
                        fontFamily: fonts.body,
                        fontSize: 12,
                        color: colors.muted,
                        marginTop: 2,
                      }}
                    >
                      {(picked.size / (1024 * 1024)).toFixed(2)} MB
                    </Text>
                  )}
                </View>
                <PressScale
                  onPress={() => setPicked(null)}
                  disabled={busy}
                  accessibilityLabel="Remove selected file"
                >
                  <View
                    style={{
                      width: 30,
                      height: 30,
                      borderRadius: 15,
                      backgroundColor: colors.track,
                      alignItems: "center",
                      justifyContent: "center",
                    }}
                  >
                    <X size={16} color={colors.muted} />
                  </View>
                </PressScale>
              </View>
              {picked.type.startsWith("image/") && (
                <>
                  {/* eslint-disable-next-line jsx-a11y/alt-text -- RN Image uses accessibilityLabel, not alt */}
                  <Image
                    accessibilityLabel="Selected report preview"
                    source={{ uri: picked.uri }}
                    style={{
                      width: "100%",
                      height: 190,
                      borderRadius: radius.lg,
                      marginTop: 14,
                      backgroundColor: colors.track,
                    }}
                    resizeMode="contain"
                  />
                  {assessPhotoQuality(picked).map((warning) => (
                    <Banner key={warning} tone="warn">
                      {warning}
                    </Banner>
                  ))}
                </>
              )}
            </View>
          </Enter>
        )}

        <Enter index={5}>
          <Field
            label="Source lab (optional)"
            icon={Building2}
            value={sourceLab}
            onChangeText={setSourceLab}
            maxLength={160}
            placeholder="e.g. City Diagnostics"
            autoCapitalize="words"
            editable={!busy}
          />
          <Field
            label="Report date (optional, YYYY-MM-DD)"
            icon={CalendarDays}
            value={reportDate}
            onChangeText={setReportDate}
            placeholder="2026-12-29"
            keyboardType="numbers-and-punctuation"
            autoCapitalize="none"
            editable={!busy}
          />
        </Enter>

        {busy && !!progressLabel && (
          <Banner tone="ok">
            <Text style={{ fontFamily: fonts.medium, fontSize: 14, color: colors.brandDark }}>
              {progressLabel}
            </Text>
          </Banner>
        )}

        <Button
          label={busy ? progressLabel || "Uploading…" : "Upload Report"}
          loading={busy}
          disabled={!picked}
          onPress={upload}
          style={{ marginBottom: busy ? 8 : 0 }}
        />
        {busy && (
          <Button
            label="Cancel upload"
            variant="ghost"
            onPress={() => uploadAbortRef.current?.abort()}
            style={{ marginBottom: 0 }}
          />
        )}

        <Disclaimer text={DISCLAIMER_RECORDS} />
      </ScrollView>
    </KeyboardAvoidingView>
  );
}
