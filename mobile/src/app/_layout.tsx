import { useEffect } from "react";
import { ActivityIndicator, Text, View } from "react-native";
import { ClerkProvider, useAuth } from "@clerk/expo";
import { tokenCache } from "@clerk/expo/token-cache";
import { Stack, useRouter, useSegments, type Href } from "expo-router";
import { setTokenProvider } from "../api";
import { colors, styles } from "../theme";

function AuthGate() {
  const { isLoaded, isSignedIn, getToken } = useAuth();
  const router = useRouter();
  const segments = useSegments();

  useEffect(() => {
    setTokenProvider(() => getToken());
    return () => setTokenProvider(null);
  }, [getToken]);

  useEffect(() => {
    if (!isLoaded) return;
    const inAuthGroup = segments[0] === "(auth)";
    if (!isSignedIn && !inAuthGroup) {
      router.replace("/(auth)/sign-in" as Href);
    } else if (isSignedIn && inAuthGroup) {
      router.replace("/(tabs)" as Href);
    }
  }, [isLoaded, isSignedIn, segments, router]);

  if (!isLoaded) {
    return (
      <View style={[styles.screen, { justifyContent: "center", alignItems: "center" }]}>
        <ActivityIndicator color={colors.brand} />
      </View>
    );
  }
  return (
    <Stack screenOptions={{ headerShown: false }}>
      <Stack.Screen name="index" />
      <Stack.Screen name="(auth)/sign-in" />
      <Stack.Screen name="(tabs)" />
      <Stack.Screen name="more/[section]" options={{ headerShown: true, title: "MediClarity" }} />
    </Stack>
  );
}

export default function RootLayout() {
  const publishableKey = process.env.EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY?.trim();
  if (!publishableKey) {
    return (
      <View style={[styles.screen, { justifyContent: "center" }]}>
        <Text style={styles.h1}>MediClarity</Text>
        <Text style={styles.error}>
          Missing EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY. Copy the publishable key from the web app .env
          (NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY) into mobile/.env and restart Metro.
        </Text>
      </View>
    );
  }
  return (
    <ClerkProvider publishableKey={publishableKey} tokenCache={tokenCache}>
      <AuthGate />
    </ClerkProvider>
  );
}
