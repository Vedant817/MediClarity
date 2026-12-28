import { useState } from "react";
import {
  ActivityIndicator,
  Image,
  ScrollView,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from "react-native";
import * as DocumentPicker from "expo-document-picker";
import * as ImagePicker from "expo-image-picker";
import { useRouter, type Href } from "expo-router";
import { uploadReportFile } from "../api";
import { DISCLAIMER_RECORDS, colors, plainTextSummary, styles } from "../theme";

type Picked = { uri: string; name: string; type: string };

function msg(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export default function UploadScreen() {
  const router = useRouter();
  const [picked, setPicked] = useState<Picked | null>(null);
  const [sourceLab, setSourceLab] = useState("");
  const [reportDate, setReportDate] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");

  async function pickDocument() {
    setError("");
    const result = await DocumentPicker.getDocumentAsync({
      type: ["application/pdf", "image/*"],
      copyToCacheDirectory: true,
      multiple: false,
    });
    if (result.canceled || !result.assets?.[0]) return;
    const asset = result.assets[0];
    setPicked({
      uri: asset.uri,
      name: asset.name || "report.pdf",
      type: asset.mimeType || "application/pdf",
    });
    setSuccess("");
  }

  async function takePhoto() {
    setError("");
    const permission = await ImagePicker.requestCameraPermissionsAsync();
    if (!permission.granted) {
      setError("Camera permission is needed to photograph a report. You can pick a file instead.");
      return;
    }
    const result = await ImagePicker.launchCameraAsync({
      mediaTypes: ["images"],
      quality: 0.85,
    });
    if (result.canceled || !result.assets?.[0]) return;
    const asset = result.assets[0];
    setPicked({
      uri: asset.uri,
      name: asset.fileName || "photo.jpg",
      type: asset.mimeType || "image/jpeg",
    });
    setSuccess("");
  }

  async function pickFromGallery() {
    setError("");
    const permission = await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (!permission.granted) {
      setError(
        "Photo library permission is needed to choose an image. You can pick a file instead.",
      );
      return;
    }
    const result = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ["images"],
      quality: 0.85,
    });
    if (result.canceled || !result.assets?.[0]) return;
    const asset = result.assets[0];
    setPicked({
      uri: asset.uri,
      name: asset.fileName || "photo.jpg",
      type: asset.mimeType || "image/jpeg",
    });
    setSuccess("");
  }

  async function upload() {
    if (!picked) return;
    setBusy(true);
    setError("");
    setSuccess("");
    try {
      const data = await uploadReportFile<{ summary?: string; report?: { summary?: string } }>(
        picked,
        {
          sourceLab,
          reportDate: /^\d{4}-\d{2}-\d{2}$/.test(reportDate.trim()) ? reportDate.trim() : undefined,
        },
      );
      const summary = data?.report?.summary || data?.summary || "";
      setSuccess(
        summary ? `Upload successful! ${plainTextSummary(summary)}` : "Upload successful!",
      );
      setPicked(null);
    } catch (err) {
      setError(msg(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <ScrollView style={styles.screen} keyboardShouldPersistTaps="handled">
      <Text style={styles.h1}>Upload Medical Reports</Text>
      <Text style={[styles.muted, { marginBottom: 10 }]}>
        PDF, JPEG, PNG, WebP, or HEIC — up to 15 MB. Lay the page flat, use bright even light, and
        keep the whole page visible including the header.
      </Text>

      <TouchableOpacity style={styles.button} onPress={pickDocument} disabled={busy}>
        <Text style={styles.buttonText}>Pick a PDF or photo file</Text>
      </TouchableOpacity>
      <TouchableOpacity style={styles.buttonGhost} onPress={takePhoto} disabled={busy}>
        <Text style={styles.buttonGhostText}>Photograph the report</Text>
      </TouchableOpacity>
      <TouchableOpacity style={styles.buttonGhost} onPress={pickFromGallery} disabled={busy}>
        <Text style={styles.buttonGhostText}>Choose a photo from gallery</Text>
      </TouchableOpacity>

      {picked && (
        <View style={styles.card}>
          <Text style={styles.body}>{picked.name}</Text>
          {picked.type.startsWith("image/") && (
            <>
              {/* eslint-disable-next-line jsx-a11y/alt-text -- RN Image uses accessibilityLabel, not alt */}
              <Image
                accessibilityLabel="Selected report preview"
                source={{ uri: picked.uri }}
                style={{ width: "100%", height: 180, borderRadius: 8, marginTop: 8 }}
                resizeMode="contain"
              />
            </>
          )}
        </View>
      )}

      <TextInput
        style={styles.input}
        value={sourceLab}
        onChangeText={setSourceLab}
        placeholder="Source lab (optional)"
        autoCapitalize="words"
      />
      <TextInput
        style={styles.input}
        value={reportDate}
        onChangeText={setReportDate}
        placeholder="Report date YYYY-MM-DD (optional)"
        keyboardType="numbers-and-punctuation"
        autoCapitalize="none"
      />

      {!!error && <Text style={styles.error}>{error}</Text>}
      {!!success && (
        <View>
          <Text style={[styles.body, { color: colors.brandDark, marginBottom: 10 }]}>
            {success}
          </Text>
          <TouchableOpacity style={styles.button} onPress={() => router.push("/reports" as Href)}>
            <Text style={styles.buttonText}>View reports</Text>
          </TouchableOpacity>
        </View>
      )}

      <TouchableOpacity
        style={[styles.button, !picked || busy ? { opacity: 0.5 } : null]}
        onPress={upload}
        disabled={!picked || busy}
      >
        {busy ? (
          <ActivityIndicator color="#fff" />
        ) : (
          <Text style={styles.buttonText}>Upload Report</Text>
        )}
      </TouchableOpacity>
      <Text style={[styles.muted, { marginTop: 8 }]}>{DISCLAIMER_RECORDS}</Text>
    </ScrollView>
  );
}
