import { useEffect, useRef, useState } from "react";
import { ActivityIndicator, FlatList, Text, TextInput, TouchableOpacity, View } from "react-native";
import { api, ApiError } from "../api";
import { DISCLAIMER_AI, colors, styles } from "../theme";

type Msg = { role: "user" | "assistant"; text: string };

function randomSessionId(): string {
  return `mobile-${Date.now()}-${Math.floor(Math.random() * 1e9)}`;
}

export default function ChatScreen() {
  const [messages, setMessages] = useState<Msg[]>([
    {
      role: "assistant",
      text: "Ask me anything about your medical reports, test results, or precautions.",
    },
  ]);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const sessionId = useRef(randomSessionId());

  useEffect(() => {
    // Mirror the web flow: bind an (empty-context) session server-side.
    api
      .post("/api/chatbot/initialize-session", {
        sessionId: sessionId.current,
        summary: "",
        ocr: "",
      })
      .catch(() => undefined);
  }, []);

  async function send() {
    const text = input.trim();
    if (!text || busy) return;
    setInput("");
    setError("");
    setMessages((prev) => [...prev, { role: "user", text }]);
    setBusy(true);
    try {
      const data = await api.post<{ reply?: string }>("/api/chatbot/chat", {
        sessionId: sessionId.current,
        userMessage: text,
      });
      setMessages((prev) => [
        ...prev,
        { role: "assistant", text: data.reply || "No reply received. Please try again." },
      ]);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : String(err));
      setMessages((prev) => [
        ...prev,
        { role: "assistant", text: "I could not answer right now. Please try again in a moment." },
      ]);
    } finally {
      setBusy(false);
    }
  }

  return (
    <View style={[styles.screen, { paddingBottom: 8 }]}>
      <Text style={styles.h1}>Record Chat</Text>
      <Text style={[styles.muted, { marginBottom: 8 }]}>
        Ask questions and discuss precautions based on your medical records.
      </Text>
      <FlatList<Msg>
        data={messages}
        keyExtractor={(_, i) => String(i)}
        style={{ flex: 1 }}
        contentContainerStyle={{ paddingBottom: 8 }}
        renderItem={({ item }) => (
          <View
            style={{
              alignSelf: item.role === "user" ? "flex-end" : "flex-start",
              backgroundColor: item.role === "user" ? colors.brand : colors.card,
              borderColor: colors.line,
              borderWidth: item.role === "user" ? 0 : 1,
              borderRadius: 12,
              padding: 10,
              marginBottom: 8,
              maxWidth: "88%",
            }}
          >
            <Text
              style={{
                color: item.role === "user" ? "#fff" : colors.ink,
                fontSize: 15,
                lineHeight: 20,
              }}
            >
              {item.text}
            </Text>
          </View>
        )}
        ListFooterComponent={
          busy ? (
            <View style={{ flexDirection: "row", alignItems: "center", gap: 8, marginBottom: 8 }}>
              <ActivityIndicator color={colors.brand} />
              <Text style={styles.muted}>Thinking…</Text>
            </View>
          ) : undefined
        }
      />
      {!!error && <Text style={styles.error}>{error}</Text>}
      <View style={{ flexDirection: "row", gap: 8, alignItems: "center" }}>
        <TextInput
          style={[styles.input, { flex: 1, marginBottom: 0 }]}
          value={input}
          onChangeText={setInput}
          placeholder="Ask about your reports…"
          onSubmitEditing={send}
          returnKeyType="send"
        />
        <TouchableOpacity
          style={[styles.button, { marginBottom: 0, opacity: busy || !input.trim() ? 0.5 : 1 }]}
          onPress={send}
          disabled={busy || !input.trim()}
        >
          <Text style={styles.buttonText}>Send</Text>
        </TouchableOpacity>
      </View>
      <Text style={[styles.muted, { marginTop: 8 }]}>{DISCLAIMER_AI}</Text>
    </View>
  );
}
