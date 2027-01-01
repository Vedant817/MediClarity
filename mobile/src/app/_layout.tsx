import { useEffect, useReducer, useState } from "react";
import { ActivityIndicator, Text, useColorScheme, View } from "react-native";
import * as SecureStore from "expo-secure-store";
import { ClerkProvider, useAuth } from "@clerk/expo";
import { tokenCache } from "@clerk/expo/token-cache";
import { useFonts } from "expo-font";
import { StatusBar } from "expo-status-bar";
import HeartPulse from "lucide-react-native/icons/heart-pulse";
import { Stack, useRouter, useSegments, type Href } from "expo-router";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { SafeAreaProvider } from "react-native-safe-area-context";
// Deep per-weight imports (10WH): the barrel index re-exports every
// weight/style, so Metro bundled all 51 font files (~6.9MB assets)
// while the app loads 7. Deep imports ship only the used weights.
import { Inter_400Regular } from "@expo-google-fonts/inter/400Regular";
import { Inter_500Medium } from "@expo-google-fonts/inter/500Medium";
import { Inter_600SemiBold } from "@expo-google-fonts/inter/600SemiBold";
import { Inter_700Bold } from "@expo-google-fonts/inter/700Bold";
import { Manrope_600SemiBold } from "@expo-google-fonts/manrope/600SemiBold";
import { Manrope_700Bold } from "@expo-google-fonts/manrope/700Bold";
import { Manrope_800ExtraBold } from "@expo-google-fonts/manrope/800ExtraBold";
import { setTokenProvider } from "../api";
import { TextSizeProvider, useTextSize } from "../text-size";
import {
  MOBILE_THEME_STORAGE_KEY,
  colors,
  fonts,
  getMobileThemePreference,
  setMobileThemePreference,
  subscribeMobileColorScheme,
  getMobileColorScheme,
  type MobileThemePreference,
} from "../theme";

function BrandSplash() {
  return (
    <View
      style={{
        flex: 1,
        backgroundColor: colors.brandDeep,
        alignItems: "center",
        justifyContent: "center",
        gap: 16,
      }}
    >
      <StatusBar style="light" />
      <View
        style={{
          width: 76,
          height: 76,
          borderRadius: 24,
          backgroundColor: "rgba(255,255,255,0.12)",
          borderWidth: 1,
          borderColor: "rgba(255,255,255,0.28)",
          alignItems: "center",
          justifyContent: "center",
        }}
      >
        <HeartPulse size={38} color="#fff" />
      </View>
      <Text style={{ fontFamily: fonts.display, fontSize: 26, color: "#fff", letterSpacing: -0.4 }}>
        MediClarity
      </Text>
      <ActivityIndicator color="#fff" />
    </View>
  );
}

function AuthGate() {
  const { isLoaded, isSignedIn, userId, getToken } = useAuth();
  const { resetTextSize } = useTextSize();
  const router = useRouter();
  const segments = useSegments();

  useEffect(() => {
    setTokenProvider((opts) => getToken(opts?.skipCache ? { skipCache: true } : undefined));
    return () => setTokenProvider(null);
  }, [getToken]);

  useEffect(() => {
    if (isLoaded && !isSignedIn) {
      resetTextSize();
    }
  }, [isLoaded, isSignedIn, userId, resetTextSize]);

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
    return <BrandSplash />;
  }

  return (
    <>
      {/* Status-bar strip color follows the Android window theme (RN no
          longer exposes backgroundColor); barStyle follows the scheme so
          icons stay legible on either strip treatment. */}
      <StatusBar
        style={segments[0] === "(auth)" || getMobileColorScheme() === "dark" ? "light" : "dark"}
      />
      <Stack
        screenOptions={{
          headerShown: false,
          animation: "slide_from_right",
          contentStyle: { backgroundColor: colors.bg },
        }}
      >
        <Stack.Screen name="index" />
        <Stack.Screen name="(auth)/sign-in" options={{ animation: "fade" }} />
        <Stack.Screen name="(tabs)" />
        <Stack.Screen
          name="more/[section]"
          options={{
            headerShown: true,
            title: "MediClarity",
            headerStyle: { backgroundColor: colors.bg },
            headerTintColor: colors.brandDark,
            headerTitleStyle: { fontFamily: fonts.displayBold, fontSize: 17, color: colors.ink },
            headerShadowVisible: false,
          }}
        />
      </Stack>
    </>
  );
}

export default function RootLayout() {
  const systemScheme = useColorScheme();
  const [, forceThemeRender] = useReducer((x: number) => x + 1, 0);
  const [storedThemeLoaded, setStoredThemeLoaded] = useState(false);

  // Rerender the tree whenever the palette flips (screens read the live
  // `colors` object at render time).
  useEffect(() => subscribeMobileColorScheme(() => forceThemeRender()), []);

  // Load the persisted device-local preference once, then resolve it.
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      let stored: MobileThemePreference = "system";
      try {
        const raw = await SecureStore.getItemAsync(MOBILE_THEME_STORAGE_KEY);
        if (raw === "light" || raw === "dark" || raw === "system") stored = raw;
      } catch {}
      if (cancelled) return;
      setMobileThemePreference(stored, systemScheme === "dark");
      setStoredThemeLoaded(true);
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Follow OS changes while in system mode (after the stored load).
  useEffect(() => {
    if (!storedThemeLoaded) return;
    if (getMobileThemePreference() === "system") {
      setMobileThemePreference("system", systemScheme === "dark");
    }
  }, [systemScheme, storedThemeLoaded]);

  const [fontsLoaded, fontError] = useFonts({
    Manrope_600SemiBold,
    Manrope_700Bold,
    Manrope_800ExtraBold,
    Inter_400Regular,
    Inter_500Medium,
    Inter_600SemiBold,
    Inter_700Bold,
  });
  const publishableKey = process.env.EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY?.trim();

  if (!fontsLoaded && !fontError) {
    return (
      <SafeAreaProvider>
        <BrandSplash />
      </SafeAreaProvider>
    );
  }

  if (!publishableKey) {
    return (
      <SafeAreaProvider>
        <StatusBar style="dark" />
        <View
          style={{
            flex: 1,
            backgroundColor: colors.bg,
            padding: 24,
            justifyContent: "center",
          }}
        >
          <Text
            style={{ fontFamily: fonts.display, fontSize: 26, color: colors.ink, marginBottom: 10 }}
          >
            MediClarity
          </Text>
          <Text
            style={{ fontFamily: fonts.body, fontSize: 15, color: colors.danger, lineHeight: 22 }}
          >
            This build is missing its authentication key (EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY).
            Rebuild the app with the publishable key configured.
          </Text>
        </View>
      </SafeAreaProvider>
    );
  }

  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <SafeAreaProvider>
        <TextSizeProvider>
          <ClerkProvider publishableKey={publishableKey} tokenCache={tokenCache}>
            <AuthGate />
          </ClerkProvider>
        </TextSizeProvider>
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}
