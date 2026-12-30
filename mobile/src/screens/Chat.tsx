import { useCallback, useEffect, useRef, useState } from "react";
import {
  FlatList,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  Text,
  TextInput,
  View,
} from "react-native";
import { useRouter, type Href } from "expo-router";
import { Bot, PlusCircle, Send } from "lucide-react-native";
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  withDelay,
  withRepeat,
  withTiming,
} from "react-native-reanimated";
import * as Crypto from "expo-crypto";
import { api, ApiError } from "../api";
import { Button, Enter, hapticLight } from "../components/ui";
import { useTextSize } from "../text-size";
import { DISCLAIMER_AI, EMERGENCY_SHORT, colors, fonts, plainTextSummary, radius } from "../theme";

type Source = { type?: string; label?: string; date?: string | null };
type Msg = {
  id: string;
  role: "user" | "assistant";
  text: string;
  sources?: Source[];
  failedQuestion?: string;
  errorStatus?: number;
  errorCode?: string;
};

let msgSeq = 0;
function nextMsgId(prefix: string): string {
  msgSeq += 1;
  return `${prefix}-${Date.now()}-${msgSeq}`;
}

function randomSessionId(): string {
  return `mobile-${Crypto.randomUUID()}`;
}

const WELCOME_MSG: Msg = {
  id: "welcome",
  role: "assistant",
  text: "Ask me anything about your medical reports, test results, or precautions.",
};

const SUGGESTIONS = [
  "Summarize my latest report",
  "Explain a term from my report",
  "List the medicines in my reports",
] as const;

function TypingDot({ delay }: { delay: number }) {
  const opacity = useSharedValue(0.3);
  const lift = useSharedValue(0);
  useEffect(() => {
    opacity.value = withDelay(delay, withRepeat(withTiming(1, { duration: 420 }), -1, true));
    lift.value = withDelay(delay, withRepeat(withTiming(-3.5, { duration: 420 }), -1, true));
  }, [delay, lift, opacity]);
  const anim = useAnimatedStyle(() => ({
    opacity: opacity.value,
    transform: [{ translateY: lift.value }],
  }));
  return (
    <Animated.View
      style={[{ width: 7, height: 7, borderRadius: 4, backgroundColor: colors.brand }, anim]}
    />
  );
}

function TypingBubble() {
  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "flex-end",
        gap: 8,
        marginBottom: 10,
        marginLeft: 2,
      }}
    >
      <View
        style={{
          width: 28,
          height: 28,
          borderRadius: 14,
          backgroundColor: colors.brandTint,
          alignItems: "center",
          justifyContent: "center",
        }}
      >
        <Bot size={15} color={colors.brandDark} />
      </View>
      <View
        style={{
          flexDirection: "row",
          gap: 5,
          backgroundColor: colors.card,
          borderWidth: 1,
          borderColor: colors.line,
          borderRadius: 18,
          borderBottomLeftRadius: 6,
          paddingHorizontal: 14,
          paddingVertical: 12,
        }}
      >
        <TypingDot delay={0} />
        <TypingDot delay={160} />
        <TypingDot delay={320} />
      </View>
    </View>
  );
}

export default function ChatScreen() {
  const router = useRouter();
  const { scale } = useTextSize();
  const [messages, setMessages] = useState<Msg[]>([WELCOME_MSG]);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const sessionId = useRef(randomSessionId());
  const sessionReady = useRef(false);
  const busyRef = useRef(false);
  const listRef = useRef<FlatList<Msg>>(null);

  const ensureSession = useCallback(async (force = false): Promise<boolean> => {
    if (sessionReady.current && !force) return true;
    try {
      await api.post("/api/chatbot/initialize-session", {
        sessionId: sessionId.current,
        summary: "",
        ocr: "",
      });
      sessionReady.current = true;
      return true;
    } catch {
      sessionReady.current = false;
      return false;
    }
  }, []);

  useEffect(() => {
    void ensureSession();
  }, [ensureSession]);

  useEffect(() => {
    const t = setTimeout(() => listRef.current?.scrollToEnd({ animated: true }), 60);
    return () => clearTimeout(t);
  }, [messages, busy]);

  function startNewChat() {
    if (busyRef.current) return;
    hapticLight();
    sessionId.current = randomSessionId();
    sessionReady.current = false;
    setMessages([WELCOME_MSG]);
    void ensureSession(true);
  }

  async function sendMessage(raw: string, opts?: { skipUserBubble?: boolean }) {
    const text = raw.trim();
    if (!text || busyRef.current) return;
    busyRef.current = true;
    if (!opts?.skipUserBubble) {
      setInput("");
      setMessages((prev) => [...prev, { id: nextMsgId("u"), role: "user", text }]);
    }
    setBusy(true);
    hapticLight();
    try {
      const ready = await ensureSession();
      if (!ready) {
        throw new ApiError(
          0,
          "Could not start chat right now. Check your internet connection and try again.",
        );
      }
      let data: { reply?: string; sources?: Source[] };
      try {
        data = await api.post<{ reply?: string; sources?: Source[] }>("/api/chatbot/chat", {
          sessionId: sessionId.current,
          userMessage: text,
        });
      } catch (firstErr) {
        // Recover cleanly if the server session was missing/expired (404).
        if (firstErr instanceof ApiError && firstErr.status === 404) {
          const reinit = await ensureSession(true);
          if (!reinit) throw firstErr;
          data = await api.post<{ reply?: string; sources?: Source[] }>("/api/chatbot/chat", {
            sessionId: sessionId.current,
            userMessage: text,
          });
        } else {
          throw firstErr;
        }
      }
      setMessages((prev) => [
        ...prev,
        {
          id: nextMsgId("a"),
          role: "assistant",
          text: plainTextSummary(data.reply || "No reply received. Please try again."),
          sources: Array.isArray(data.sources) ? data.sources : [],
        },
      ]);
    } catch (err) {
      const status = err instanceof ApiError ? err.status : 0;
      const code = err instanceof ApiError ? err.code : undefined;
      const msg =
        err instanceof ApiError
          ? err.message
          : "I could not answer right now. Please try again in a moment.";
      setMessages((prev) => [
        ...prev,
        {
          id: nextMsgId("e"),
          role: "assistant",
          text: msg,
          failedQuestion: text,
          errorStatus: status,
          errorCode: code,
        },
      ]);
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  const showSuggestions = messages.length === 1 && !busy;
  const bubbleFont = Math.round(15 * scale);
  const bubbleLine = Math.round(21 * scale);

  return (
    <KeyboardAvoidingView
      style={{ flex: 1, backgroundColor: colors.bg }}
      behavior={Platform.OS === "ios" ? "padding" : undefined}
    >
      <View style={{ paddingHorizontal: 18, paddingTop: 16 }}>
        <Enter index={0}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 12, marginBottom: 14 }}>
            <View
              style={{
                width: 46,
                height: 46,
                borderRadius: 12,
                backgroundColor: colors.brandTint,
                alignItems: "center",
                justifyContent: "center",
              }}
            >
              <Bot size={23} color={colors.brandDark} />
            </View>
            <View style={{ flex: 1 }}>
              <Text style={{ fontFamily: fonts.displayBold, fontSize: 20, color: colors.ink }}>
                Record Chat
              </Text>
              <Text
                style={{ fontFamily: fonts.body, fontSize: 13, color: colors.muted, marginTop: 1 }}
              >
                Ask questions based on your medical records.
              </Text>
            </View>
            {messages.length > 1 && (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Start a new chat"
                disabled={busy}
                onPress={startNewChat}
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 5,
                  borderRadius: radius.pill,
                  borderWidth: 1,
                  borderColor: colors.line,
                  backgroundColor: colors.card,
                  paddingHorizontal: 11,
                  paddingVertical: 7,
                }}
              >
                <PlusCircle size={15} color={colors.brandDark} />
                <Text
                  style={{ fontFamily: fonts.semiBody, fontSize: 12.5, color: colors.brandDark }}
                >
                  New
                </Text>
              </Pressable>
            )}
          </View>
        </Enter>
      </View>

      <FlatList<Msg>
        ref={listRef}
        data={messages}
        keyExtractor={(item) => item.id}
        style={{ flex: 1 }}
        contentContainerStyle={{ paddingHorizontal: 18, paddingBottom: 10 }}
        keyboardShouldPersistTaps="handled"
        renderItem={({ item }) =>
          item.role === "user" ? (
            <Enter index={0}>
              <View style={{ alignItems: "flex-end", marginBottom: 10 }}>
                <View
                  style={{
                    backgroundColor: colors.brand,
                    borderRadius: 18,
                    borderBottomRightRadius: 6,
                    paddingHorizontal: 14,
                    paddingVertical: 11,
                    maxWidth: "86%",
                  }}
                >
                  <Text
                    style={{
                      color: "#fff",
                      fontFamily: fonts.body,
                      fontSize: bubbleFont,
                      lineHeight: bubbleLine,
                    }}
                  >
                    {item.text}
                  </Text>
                </View>
              </View>
            </Enter>
          ) : (
            <Enter index={0}>
              <View
                style={{
                  flexDirection: "row",
                  // Error bubbles are taller (Retry actions below the text); pinning
                  // the avatar to the bottom (flex-end) left it detached from the
                  // message, so align both to the top for failed turns.
                  alignItems: item.failedQuestion ? "flex-start" : "flex-end",
                  gap: 8,
                  marginBottom: 10,
                }}
              >
                <View
                  style={{
                    width: 28,
                    height: 28,
                    flexShrink: 0,
                    marginTop: item.failedQuestion ? 4 : 0,
                    borderRadius: 14,
                    backgroundColor: item.failedQuestion ? colors.dangerTint : colors.brandTint,
                    alignItems: "center",
                    justifyContent: "center",
                  }}
                >
                  <Bot size={15} color={item.failedQuestion ? colors.danger : colors.brandDark} />
                </View>
                <View
                  style={{
                    flexShrink: 1,
                    backgroundColor: item.failedQuestion ? colors.dangerTint : colors.card,
                    borderWidth: 1,
                    borderColor: item.failedQuestion ? colors.dangerLine : colors.line,
                    borderRadius: 18,
                    borderBottomLeftRadius: 6,
                    paddingHorizontal: 14,
                    paddingVertical: 11,
                    maxWidth: "82%",
                  }}
                >
                  <Text
                    style={{
                      color: item.failedQuestion ? colors.danger : colors.ink,
                      fontFamily: fonts.body,
                      fontSize: bubbleFont,
                      lineHeight: bubbleLine,
                    }}
                  >
                    {item.text}
                  </Text>
                  {!!item.failedQuestion && (
                    <View style={{ marginTop: 8, gap: 6 }}>
                      <Button
                        label="Retry"
                        variant="ghost"
                        disabled={busy}
                        onPress={() => {
                          const retryText = item.failedQuestion!;
                          setMessages((prev) => prev.filter((m) => m.id !== item.id));
                          void sendMessage(retryText, { skipUserBubble: true });
                        }}
                        style={{ marginBottom: 0 }}
                      />
                      {(item.errorStatus === 403 || item.errorCode === "AI_CONSENT_WITHDRAWN") && (
                        <Button
                          label="Open Privacy Settings"
                          variant="ghost"
                          onPress={() => router.push("/more/settings" as Href)}
                          style={{ marginBottom: 0 }}
                        />
                      )}
                    </View>
                  )}
                  {(item.sources?.length ?? 0) > 0 && (
                    <Text
                      style={{
                        fontFamily: fonts.body,
                        fontSize: 11.5,
                        color: colors.muted,
                        marginTop: 8,
                        paddingTop: 6,
                        borderTopWidth: 1,
                        borderTopColor: colors.line,
                      }}
                    >
                      From your record:{" "}
                      {(item.sources ?? [])
                        .map((s) =>
                          s.date ? `${s.label ?? "Report"} (${s.date})` : (s.label ?? "Report"),
                        )
                        .join(" · ")}
                    </Text>
                  )}
                </View>
              </View>
            </Enter>
          )
        }
        ListFooterComponent={
          busy ? (
            <TypingBubble />
          ) : showSuggestions ? (
            <View style={{ gap: 8, marginTop: 6, marginLeft: 36 }}>
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
                {SUGGESTIONS.map((s) => (
                  <Pressable
                    key={s}
                    accessibilityRole="button"
                    accessibilityLabel={`Ask: ${s}`}
                    onPress={() => void sendMessage(s)}
                    style={{
                      borderWidth: 1.5,
                      borderColor: colors.brandTint2,
                      backgroundColor: "#fff",
                      borderRadius: radius.pill,
                      paddingHorizontal: 14,
                      paddingVertical: 9,
                    }}
                  >
                    <Text
                      style={{
                        fontFamily: fonts.semiBody,
                        fontSize: 13.5,
                        color: colors.brandDark,
                      }}
                    >
                      {s}
                    </Text>
                  </Pressable>
                ))}
              </View>
              <Text
                style={{
                  fontFamily: fonts.body,
                  fontSize: 11.5,
                  color: colors.faint,
                  lineHeight: 16,
                }}
              >
                {EMERGENCY_SHORT}
              </Text>
            </View>
          ) : undefined
        }
      />

      <View style={{ paddingHorizontal: 18, paddingBottom: 10 }}>
        <View style={{ flexDirection: "row", alignItems: "flex-end", gap: 10 }}>
          <View
            style={{
              flex: 1,
              backgroundColor: "#fff",
              borderWidth: 1.5,
              borderColor: colors.line,
              borderRadius: 24,
              paddingHorizontal: 16,
            }}
          >
            <TextInput
              value={input}
              onChangeText={setInput}
              placeholder="Ask about your reports…"
              placeholderTextColor={colors.faint}
              maxLength={2000}
              multiline
              style={{
                fontFamily: fonts.body,
                fontSize: 15.5,
                color: colors.ink,
                paddingVertical: 11,
                maxHeight: 110,
              }}
            />
          </View>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Send message"
            disabled={busy || !input.trim()}
            onPress={() => void sendMessage(input)}
            style={{ opacity: busy || !input.trim() ? 0.45 : 1 }}
          >
            <View
              style={{
                width: 48,
                height: 48,
                borderRadius: 24,
                backgroundColor: colors.brand,
                alignItems: "center",
                justifyContent: "center",
              }}
            >
              <Send size={19} color="#fff" />
            </View>
          </Pressable>
        </View>
        <Text
          style={{
            fontFamily: fonts.body,
            fontSize: 11.5,
            color: colors.faint,
            lineHeight: 16,
            paddingHorizontal: 4,
            marginTop: 8,
          }}
        >
          {DISCLAIMER_AI}
        </Text>
      </View>
    </KeyboardAvoidingView>
  );
}
