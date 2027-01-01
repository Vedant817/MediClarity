import { useEffect, useRef, useState } from "react";
import {
  BackHandler,
  KeyboardAvoidingView,
  Linking,
  Platform,
  ScrollView,
  Text,
  TouchableOpacity,
  View,
} from "react-native";
import { useSignIn, useSignUp } from "@clerk/expo";
import { StatusBar } from "expo-status-bar";
import { useRouter, type Href } from "expo-router";
import Eye from "lucide-react-native/icons/eye";
import EyeOff from "lucide-react-native/icons/eye-off";
import Hash from "lucide-react-native/icons/hash";
import HeartPulse from "lucide-react-native/icons/heart-pulse";
import Lock from "lucide-react-native/icons/lock";
import Mail from "lucide-react-native/icons/mail";
import ShieldCheck from "lucide-react-native/icons/shield-check";
import User from "lucide-react-native/icons/user";
import { Banner, Button, Disclaimer, Enter, Field, hapticLight, PageWash } from "../components/ui";
import {
  DISCLAIMER_RECORDS,
  WEB_APP_URL,
  colors,
  fonts,
  radius,
  shadowPop,
  useMobileColorScheme,
} from "../theme";
import { validateUsername } from "../validation";

type ClerkErr = { code?: string; message?: string; longMessage?: string } | null | undefined;

function errText(err: ClerkErr | unknown): string {
  const e = err as ClerkErr;
  const raw = e?.longMessage || e?.message || e?.code || String(err).slice(0, 300);
  if (/network request failed|failed to fetch|connectexception|unknownhost/i.test(raw)) {
    return "Could not reach MediClarity sign-in. Check your internet connection and try again.";
  }
  return raw;
}

export default function AuthScreen() {
  useMobileColorScheme();
  const { signIn } = useSignIn();
  const { signUp } = useSignUp();
  const router = useRouter();
  const [mode, setMode] = useState<"in" | "up">("in");
  const [step, setStep] = useState<"form" | "verify" | "forgot" | "reset">("form");
  const [username, setUsername] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [code, setCode] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [resendCooldown, setResendCooldown] = useState(0);
  const busyRef = useRef(false);

  useEffect(() => {
    if (resendCooldown <= 0) return;
    const timer = setTimeout(() => setResendCooldown((c) => Math.max(0, c - 1)), 1000);
    return () => clearTimeout(timer);
  }, [resendCooldown]);

  useEffect(() => {
    if (step === "form") return;
    const sub = BackHandler.addEventListener("hardwareBackPress", () => {
      if (busyRef.current) return true;
      setStep("form");
      setError("");
      setNotice("");
      return true;
    });
    return () => sub.remove();
  }, [step]);

  async function submitSignIn() {
    if (busyRef.current) return;
    busyRef.current = true;
    setError("");
    setNotice("");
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
        let taskBlocked = false;
        const { error: finalizeError } = await signIn.finalize({
          navigate: ({ session, decorateUrl }) => {
            if (session?.currentTask) {
              taskBlocked = true;
              return;
            }
            router.replace(decorateUrl("/(tabs)") as Href);
          },
        });
        if (finalizeError) {
          setError(errText(finalizeError));
        } else if (taskBlocked) {
          setError(
            "Your account needs an extra setup step before signing in. Please finish signing in on the web app.",
          );
        }
      } else {
        setError("Sign-in needs another verification step. Use the web app to finish signing in.");
      }
    } catch (err) {
      setError(errText(err));
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  async function submitSignUp() {
    if (busyRef.current) return;
    setError("");
    setNotice("");
    const handle = username.trim();
    const usernameErr = validateUsername(handle);
    if (usernameErr) {
      setError(usernameErr);
      return;
    }
    if (!email.trim()) {
      setError("Enter your email address.");
      return;
    }
    if (password.length < 8) {
      setError("Use a password with at least 8 characters.");
      return;
    }
    busyRef.current = true;
    setBusy(true);
    try {
      const { error } = await signUp.password({
        emailAddress: email.trim(),
        password,
        username: handle,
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
      setCode("");
      setStep("verify");
      setResendCooldown(30);
      setNotice(`We sent a 6-digit code to ${email.trim()}.`);
    } catch (err) {
      setError(errText(err));
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  async function resendSignUpCode() {
    if (busyRef.current || resendCooldown > 0) return;
    busyRef.current = true;
    setError("");
    setNotice("");
    setBusy(true);
    try {
      const { error } = await signUp.verifications.sendEmailCode();
      if (error) {
        setError(errText(error));
        return;
      }
      setResendCooldown(30);
      setNotice(`Sent a new code to ${email.trim()}.`);
    } catch (err) {
      setError(errText(err));
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  async function resendResetCode() {
    if (busyRef.current || resendCooldown > 0) return;
    busyRef.current = true;
    setError("");
    setNotice("");
    setBusy(true);
    try {
      const { error } = await signIn.resetPasswordEmailCode.sendCode();
      if (error) {
        setError(errText(error));
        return;
      }
      setResendCooldown(30);
      setNotice(`Sent a new reset code to ${email.trim()}.`);
    } catch (err) {
      setError(errText(err));
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  async function submitVerify() {
    if (busyRef.current) return;
    setError("");
    setNotice("");
    if (!code.trim()) {
      setError("Enter the 6-digit code from your email.");
      return;
    }
    busyRef.current = true;
    setBusy(true);
    try {
      const { error } = await signUp.verifications.verifyEmailCode({ code: code.trim() });
      if (error) {
        setError(errText(error));
        return;
      }
      if (signUp.status !== "complete") {
        const missing =
          Array.isArray(signUp.missingFields) && signUp.missingFields.length > 0
            ? ` Missing: ${signUp.missingFields.join(", ")}.`
            : "";
        setError(
          `Account verification is not complete yet.${missing} Please check your details and try again.`,
        );
        return;
      }
      let taskBlocked = false;
      const { error: finalizeError } = await signUp.finalize({
        navigate: ({ session, decorateUrl }) => {
          if (session?.currentTask) {
            taskBlocked = true;
            return;
          }
          router.replace(decorateUrl("/(tabs)") as Href);
        },
      });
      if (finalizeError) {
        setError(errText(finalizeError));
      } else if (taskBlocked) {
        setError(
          "Your account needs an extra setup step before continuing. Please finish signing in on the web app.",
        );
      }
    } catch (err) {
      setError(errText(err));
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  async function submitForgotStart() {
    if (busyRef.current) return;
    setError("");
    setNotice("");
    const addr = email.trim();
    if (!addr) {
      setError("Enter the email address on your account.");
      return;
    }
    busyRef.current = true;
    setBusy(true);
    try {
      const { error: createErr } = await signIn.create({ identifier: addr });
      if (createErr) {
        setError(errText(createErr));
        return;
      }
      const { error: sendErr } = await signIn.resetPasswordEmailCode.sendCode();
      if (sendErr) {
        setError(errText(sendErr));
        return;
      }
      setCode("");
      setNewPassword("");
      setStep("reset");
      setResendCooldown(30);
      setNotice(`If an account exists for ${addr}, a reset code has been sent.`);
    } catch (err) {
      setError(errText(err));
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  async function submitForgotConfirm() {
    if (busyRef.current) return;
    setError("");
    setNotice("");
    if (!code.trim()) {
      setError("Enter the reset code from your email.");
      return;
    }
    if (newPassword.length < 8) {
      setError("Choose a new password with at least 8 characters.");
      return;
    }
    busyRef.current = true;
    setBusy(true);
    try {
      const { error: verifyErr } = await signIn.resetPasswordEmailCode.verifyCode({
        code: code.trim(),
      });
      if (verifyErr) {
        setError(errText(verifyErr));
        return;
      }
      const { error: submitErr } = await signIn.resetPasswordEmailCode.submitPassword({
        password: newPassword,
      });
      if (submitErr) {
        setError(errText(submitErr));
        return;
      }
      if (signIn.status === "complete") {
        let taskBlocked = false;
        const { error: finalizeError } = await signIn.finalize({
          navigate: ({ session, decorateUrl }) => {
            if (session?.currentTask) {
              taskBlocked = true;
              return;
            }
            router.replace(decorateUrl("/(tabs)") as Href);
          },
        });
        if (finalizeError) {
          setError(errText(finalizeError));
        } else if (taskBlocked) {
          setError(
            "Your password was updated, but your account needs one more setup step on the web app.",
          );
        }
      } else {
        setStep("form");
        setMode("in");
        setNotice("Password updated. Sign in with your new password.");
      }
    } catch (err) {
      setError(errText(err));
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  const eyeToggle = (
    <TouchableOpacity
      accessibilityRole="button"
      accessibilityLabel={showPassword ? "Hide password" : "Show password"}
      onPress={() => setShowPassword((v) => !v)}
      hitSlop={10}
    >
      {showPassword ? (
        <EyeOff size={19} color={colors.faint} />
      ) : (
        <Eye size={19} color={colors.faint} />
      )}
    </TouchableOpacity>
  );

  return (
    <KeyboardAvoidingView
      style={{ flex: 1, backgroundColor: colors.bg }}
      behavior={Platform.OS === "ios" ? "padding" : undefined}
    >
      <StatusBar style="light" />
      <PageWash />
      <ScrollView contentContainerStyle={{ paddingBottom: 40 }} keyboardShouldPersistTaps="handled">
        <View
          style={{
            backgroundColor: colors.brandDeep,
            paddingTop: 58,
            paddingHorizontal: 24,
            paddingBottom: 84,
          }}
        >
          <Enter index={0}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 14 }}>
              <View
                style={{
                  width: 58,
                  height: 58,
                  borderRadius: 14,
                  backgroundColor: "rgba(255,255,255,0.08)",
                  borderWidth: 1,
                  borderColor: "rgba(255,255,255,0.18)",
                  alignItems: "center",
                  justifyContent: "center",
                }}
              >
                <HeartPulse size={30} color="#fff" />
              </View>
              <Text
                style={{
                  fontFamily: fonts.display,
                  fontSize: 27,
                  color: "#fff",
                  letterSpacing: -0.5,
                }}
              >
                MediClarity
              </Text>
            </View>
            <Text
              style={{
                fontFamily: fonts.body,
                fontSize: 16,
                color: "rgba(255,255,255,0.92)",
                lineHeight: 24,
                marginTop: 18,
                maxWidth: 320,
              }}
            >
              Understand your lab report. Track it over time.
            </Text>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 7, marginTop: 14 }}>
              <ShieldCheck size={15} color="rgba(255,255,255,0.8)" />
              <Text
                style={{ fontFamily: fonts.medium, fontSize: 13, color: "rgba(255,255,255,0.85)" }}
              >
                For information only — your reports, explained clearly.
              </Text>
            </View>
          </Enter>
        </View>

        <View style={{ paddingHorizontal: 18, marginTop: -54 }}>
          <Enter index={1}>
            <View
              style={{
                backgroundColor: colors.card,
                borderWidth: 1,
                borderColor: colors.line,
                borderRadius: radius.xxl,
                padding: 22,
                ...shadowPop,
              }}
            >
              {step === "verify" ? (
                <View>
                  <Text
                    style={{
                      fontFamily: fonts.displayBold,
                      fontSize: 21,
                      color: colors.ink,
                      marginBottom: 6,
                    }}
                  >
                    Verify your email
                  </Text>
                  <Text
                    style={{
                      fontFamily: fonts.body,
                      fontSize: 14,
                      color: colors.muted,
                      lineHeight: 20,
                      marginBottom: 16,
                    }}
                  >
                    Enter the 6-digit code sent to {email.trim()}.
                  </Text>
                  <Field
                    label="Verification code"
                    icon={Hash}
                    value={code}
                    onChangeText={setCode}
                    placeholder="6-digit code"
                    keyboardType="number-pad"
                    autoCapitalize="none"
                    autoComplete="one-time-code"
                    textContentType="oneTimeCode"
                    autoFocus
                  />
                  <View nativeID="clerk-captcha" />
                  {!!notice && <Banner tone="ok">{notice}</Banner>}
                  {!!error && <Banner tone="danger">{error}</Banner>}
                  <Button label="Verify and sign in" loading={busy} onPress={submitVerify} />
                  <Button
                    label={resendCooldown > 0 ? `Resend code (${resendCooldown}s)` : "Resend code"}
                    variant="ghost"
                    disabled={busy || resendCooldown > 0}
                    onPress={resendSignUpCode}
                  />
                  <TouchableOpacity
                    accessibilityRole="button"
                    onPress={() => {
                      setStep("form");
                      setError("");
                      setNotice("");
                      setCode("");
                    }}
                    style={{ marginTop: 4, paddingVertical: 6 }}
                  >
                    <Text
                      style={{
                        fontFamily: fonts.semiBody,
                        fontSize: 14,
                        color: colors.muted,
                        textAlign: "center",
                      }}
                    >
                      Use a different email
                    </Text>
                  </TouchableOpacity>
                </View>
              ) : step === "forgot" ? (
                <View>
                  <Text
                    style={{
                      fontFamily: fonts.displayBold,
                      fontSize: 21,
                      color: colors.ink,
                      marginBottom: 6,
                    }}
                  >
                    Reset your password
                  </Text>
                  <Text
                    style={{
                      fontFamily: fonts.body,
                      fontSize: 14,
                      color: colors.muted,
                      lineHeight: 20,
                      marginBottom: 16,
                    }}
                  >
                    We&apos;ll email a 6-digit verification code so you can choose a new password.
                  </Text>
                  <Field
                    label="Email address"
                    icon={Mail}
                    value={email}
                    onChangeText={setEmail}
                    placeholder="you@example.com"
                    autoCapitalize="none"
                    autoCorrect={false}
                    keyboardType="email-address"
                    autoComplete="email"
                    textContentType="emailAddress"
                    autoFocus
                  />
                  {!!error && <Banner tone="danger">{error}</Banner>}
                  <Button label="Send reset code" loading={busy} onPress={submitForgotStart} />
                  <Button
                    label="Back to sign in"
                    variant="ghost"
                    disabled={busy}
                    onPress={() => {
                      setStep("form");
                      setMode("in");
                      setError("");
                      setNotice("");
                    }}
                    style={{ marginBottom: 0 }}
                  />
                </View>
              ) : step === "reset" ? (
                <View>
                  <Text
                    style={{
                      fontFamily: fonts.displayBold,
                      fontSize: 21,
                      color: colors.ink,
                      marginBottom: 6,
                    }}
                  >
                    Enter reset code
                  </Text>
                  <Text
                    style={{
                      fontFamily: fonts.body,
                      fontSize: 14,
                      color: colors.muted,
                      lineHeight: 20,
                      marginBottom: 16,
                    }}
                  >
                    Check {email.trim()} for your code and set a new password.
                  </Text>
                  <Field
                    label="Reset code"
                    icon={Hash}
                    value={code}
                    onChangeText={setCode}
                    placeholder="6-digit code"
                    keyboardType="number-pad"
                    autoCapitalize="none"
                    autoComplete="one-time-code"
                  />
                  <Field
                    label="New password"
                    icon={Lock}
                    right={eyeToggle}
                    value={newPassword}
                    onChangeText={setNewPassword}
                    placeholder="At least 8 characters"
                    secureTextEntry={!showPassword}
                    autoCapitalize="none"
                    autoComplete="new-password"
                    textContentType="newPassword"
                  />
                  {!!notice && <Banner tone="ok">{notice}</Banner>}
                  {!!error && <Banner tone="danger">{error}</Banner>}
                  <Button label="Set new password" loading={busy} onPress={submitForgotConfirm} />
                  <Button
                    label={resendCooldown > 0 ? `Resend code (${resendCooldown}s)` : "Resend code"}
                    variant="ghost"
                    disabled={busy || resendCooldown > 0}
                    onPress={resendResetCode}
                  />
                  <TouchableOpacity
                    accessibilityRole="button"
                    onPress={() => {
                      setStep("form");
                      setMode("in");
                      setError("");
                      setNotice("");
                    }}
                    style={{ marginTop: 4, paddingVertical: 6 }}
                  >
                    <Text
                      style={{
                        fontFamily: fonts.semiBody,
                        fontSize: 14,
                        color: colors.muted,
                        textAlign: "center",
                      }}
                    >
                      Back to sign in
                    </Text>
                  </TouchableOpacity>
                </View>
              ) : (
                <View>
                  <View
                    style={{
                      flexDirection: "row",
                      backgroundColor: colors.track,
                      borderRadius: radius.pill,
                      padding: 4,
                      marginBottom: 20,
                    }}
                  >
                    {(["in", "up"] as const).map((m) => {
                      const active = mode === m;
                      return (
                        <TouchableOpacity
                          key={m}
                          accessibilityRole="tab"
                          accessibilityState={{ selected: active }}
                          style={{ flex: 1 }}
                          onPress={() => {
                            hapticLight();
                            setMode(m);
                            setError("");
                            setNotice("");
                          }}
                        >
                          <View
                            style={{
                              borderRadius: radius.pill,
                              paddingVertical: 10,
                              alignItems: "center",
                              backgroundColor: active ? colors.card : "transparent",
                              borderWidth: 1,
                              borderColor: active ? colors.line : "transparent",
                            }}
                          >
                            <Text
                              style={{
                                fontFamily: fonts.semiBody,
                                fontSize: 14.5,
                                color: active ? colors.brandDark : colors.muted,
                              }}
                            >
                              {m === "in" ? "Sign in" : "Create account"}
                            </Text>
                          </View>
                        </TouchableOpacity>
                      );
                    })}
                  </View>

                  <Text
                    style={{
                      fontFamily: fonts.displayBold,
                      fontSize: 21,
                      color: colors.ink,
                      marginBottom: 4,
                    }}
                  >
                    {mode === "in" ? "Welcome back" : "Create your account"}
                  </Text>
                  <Text
                    style={{
                      fontFamily: fonts.body,
                      fontSize: 14,
                      color: colors.muted,
                      lineHeight: 20,
                      marginBottom: 18,
                    }}
                  >
                    {mode === "in"
                      ? "Sign in to see your reports and trends."
                      : "Your reports stay private to your account."}
                  </Text>

                  {mode === "up" && (
                    <View>
                      <Field
                        label="Username"
                        icon={User}
                        value={username}
                        onChangeText={setUsername}
                        placeholder="e.g. ananya_k"
                        autoCapitalize="none"
                        autoCorrect={false}
                        autoComplete="username"
                      />
                      <Text
                        style={{
                          fontFamily: fonts.body,
                          fontSize: 12,
                          color: colors.muted,
                          marginTop: -9,
                          marginBottom: 12,
                          marginLeft: 2,
                        }}
                      >
                        4+ characters: letters, numbers, _ or - (not numbers only).
                      </Text>
                    </View>
                  )}
                  <Field
                    label="Email address"
                    icon={Mail}
                    value={email}
                    onChangeText={setEmail}
                    placeholder="you@example.com"
                    autoCapitalize="none"
                    autoCorrect={false}
                    keyboardType="email-address"
                    autoComplete="email"
                    textContentType="emailAddress"
                  />
                  <Field
                    label="Password"
                    icon={Lock}
                    right={eyeToggle}
                    value={password}
                    onChangeText={setPassword}
                    placeholder={mode === "up" ? "At least 8 characters" : "Password"}
                    secureTextEntry={!showPassword}
                    autoCapitalize="none"
                    autoComplete={mode === "in" ? "password" : "new-password"}
                    textContentType={mode === "in" ? "password" : "newPassword"}
                  />
                  {mode === "in" && (
                    <TouchableOpacity
                      accessibilityRole="button"
                      onPress={() => {
                        setStep("forgot");
                        setError("");
                        setNotice("");
                      }}
                      style={{
                        alignSelf: "flex-end",
                        marginTop: -6,
                        marginBottom: 12,
                        paddingVertical: 4,
                      }}
                    >
                      <Text
                        style={{
                          fontFamily: fonts.semiBody,
                          fontSize: 13.5,
                          color: colors.brandDark,
                        }}
                      >
                        Forgot password?
                      </Text>
                    </TouchableOpacity>
                  )}
                  <View nativeID="clerk-captcha" />
                  {!!notice && <Banner tone="ok">{notice}</Banner>}
                  {!!error && <Banner tone="danger">{error}</Banner>}
                  <Button
                    label={mode === "in" ? "Sign in" : "Create account"}
                    loading={busy}
                    disabled={
                      !email.trim() ||
                      !password ||
                      (mode === "up" && validateUsername(username.trim()) !== null)
                    }
                    onPress={mode === "in" ? submitSignIn : submitSignUp}
                  />
                  <TouchableOpacity
                    accessibilityRole="button"
                    onPress={() => {
                      hapticLight();
                      setMode(mode === "in" ? "up" : "in");
                      setError("");
                      setNotice("");
                    }}
                    style={{ marginTop: 8, paddingVertical: 6 }}
                  >
                    <Text
                      style={{
                        fontFamily: fonts.semiBody,
                        fontSize: 14.5,
                        color: colors.brandDark,
                        textAlign: "center",
                      }}
                    >
                      {mode === "in"
                        ? "New here? Create an account"
                        : "Already have an account? Sign in"}
                    </Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    accessibilityRole="button"
                    onPress={() =>
                      void Linking.openURL(`${WEB_APP_URL}/privacy`).catch(() => undefined)
                    }
                    style={{ marginTop: 2, paddingVertical: 4 }}
                  >
                    <Text
                      style={{
                        fontFamily: fonts.body,
                        fontSize: 12.5,
                        color: colors.muted,
                        textAlign: "center",
                      }}
                    >
                      Privacy notice &amp; terms
                    </Text>
                  </TouchableOpacity>
                </View>
              )}
            </View>
          </Enter>

          <Disclaimer text={DISCLAIMER_RECORDS} />
        </View>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}
