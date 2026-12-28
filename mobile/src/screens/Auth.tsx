import { useState } from "react";
import {
  ActivityIndicator,
  ScrollView,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from "react-native";
import { useSignIn, useSignUp } from "@clerk/expo";
import { useRouter, type Href } from "expo-router";
import { DISCLAIMER_RECORDS, colors, styles } from "../theme";

type ClerkErr = { code?: string; message?: string; longMessage?: string } | null | undefined;

function errText(err: ClerkErr | unknown): string {
  const e = err as ClerkErr;
  return e?.longMessage || e?.message || e?.code || String(err).slice(0, 300);
}

export default function AuthScreen() {
  const { signIn } = useSignIn();
  const { signUp } = useSignUp();
  const router = useRouter();
  const [mode, setMode] = useState<"in" | "up">("in");
  const [step, setStep] = useState<"form" | "verify">("form");
  const [username, setUsername] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function submitSignIn() {
    setError("");
    setBusy(true);
    try {
      const { error } = await signIn.password({
        emailAddress: email.trim(),
        password,
      });
      if (error) {
        setError(errText(error));
        return;
      }
      if (signIn.status === "complete") {
        await signIn.finalize({
          navigate: ({ session, decorateUrl }) => {
            if (session?.currentTask) return;
            router.replace(decorateUrl("/(tabs)") as Href);
          },
        });
      } else {
        setError("Sign-in needs another step in this version. Try the web app to finish sign-in.");
      }
    } catch (err) {
      setError(errText(err));
    } finally {
      setBusy(false);
    }
  }

  async function submitSignUp() {
    setError("");
    setBusy(true);
    try {
      const { error } = await signUp.password({
        emailAddress: email.trim(),
        password,
        username: username.trim() || undefined,
      });
      if (error) {
        setError(errText(error));
        return;
      }
      const { error: sendError } = await signUp.verifications.sendEmailCode();
      if (sendError) {
        setError(errText(sendError));
        return;
      }
      setStep("verify");
    } catch (err) {
      setError(errText(err));
    } finally {
      setBusy(false);
    }
  }

  async function submitVerify() {
    setError("");
    setBusy(true);
    try {
      const { error } = await signUp.verifications.verifyEmailCode({ code: code.trim() });
      if (error) {
        setError(errText(error));
        return;
      }
      await signUp.finalize();
      router.replace("/(tabs)" as Href);
    } catch (err) {
      setError(errText(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <ScrollView style={styles.screen} keyboardShouldPersistTaps="handled">
      <Text style={styles.h1}>MediClarity</Text>
      <Text style={[styles.body, { marginBottom: 16 }]}>
        Understand your lab report. Track it over time.
      </Text>

      {step === "verify" ? (
        <View>
          <Text style={styles.h2}>Verify your email</Text>
          <Text style={[styles.muted, { marginBottom: 10 }]}>
            Enter the 6-digit code sent to {email.trim()}.
          </Text>
          <TextInput
            style={styles.input}
            value={code}
            onChangeText={setCode}
            placeholder="Verification code"
            keyboardType="number-pad"
            autoCapitalize="none"
          />
          <View nativeID="clerk-captcha" />
          {!!error && <Text style={styles.error}>{error}</Text>}
          <TouchableOpacity style={styles.button} onPress={submitVerify} disabled={busy}>
            {busy ? (
              <ActivityIndicator color="#fff" />
            ) : (
              <Text style={styles.buttonText}>Verify and sign in</Text>
            )}
          </TouchableOpacity>
        </View>
      ) : (
        <View>
          <Text style={styles.h2}>{mode === "in" ? "Welcome back" : "Create your account"}</Text>
          {mode === "up" && (
            <TextInput
              style={styles.input}
              value={username}
              onChangeText={setUsername}
              placeholder="Username"
              autoCapitalize="none"
              autoCorrect={false}
            />
          )}
          <TextInput
            style={styles.input}
            value={email}
            onChangeText={setEmail}
            placeholder="Email address"
            autoCapitalize="none"
            autoCorrect={false}
            keyboardType="email-address"
          />
          <TextInput
            style={styles.input}
            value={password}
            onChangeText={setPassword}
            placeholder="Password"
            secureTextEntry
            autoCapitalize="none"
          />
          <View nativeID="clerk-captcha" />
          {!!error && <Text style={styles.error}>{error}</Text>}
          <TouchableOpacity
            style={styles.button}
            onPress={mode === "in" ? submitSignIn : submitSignUp}
            disabled={busy || !email.trim() || !password}
          >
            {busy ? (
              <ActivityIndicator color="#fff" />
            ) : (
              <Text style={styles.buttonText}>{mode === "in" ? "Sign in" : "Create account"}</Text>
            )}
          </TouchableOpacity>
          <TouchableOpacity
            onPress={() => {
              setMode(mode === "in" ? "up" : "in");
              setError("");
            }}
          >
            <Text style={{ color: colors.brandDark, fontSize: 15, textAlign: "center" }}>
              {mode === "in" ? "New here? Create an account" : "Already have an account? Sign in"}
            </Text>
          </TouchableOpacity>
        </View>
      )}

      <Text style={[styles.muted, { marginTop: 24 }]}>{DISCLAIMER_RECORDS}</Text>
    </ScrollView>
  );
}
