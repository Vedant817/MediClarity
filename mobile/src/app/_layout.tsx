import { useEffect } from "react";
import { ActivityIndicator, Text, View } from "react-native";
import { ClerkProvider, useAuth } from "@clerk/expo";
import { tokenCache } from "@clerk/expo/token-cache";
import { useFonts } from "expo-font";
import { StatusBar } from "expo-status-bar";
import { HeartPulse } from "lucide-react-native";
import { Stack, useRouter, useSegments, type Href } from "expo-router";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { SafeAreaProvider } from "react-native-safe-area-context";
import {
  Inter_400Regular,
  Inter_500Medium,
  Inter_600SemiBold,
  Inter_700Bold,
} from "@expo-google-fonts/inter";
import {
  Manrope_600SemiBold,
  Manrope_700Bold,
  Manrope_800ExtraBold,
} from "@expo-google-fonts/manrope";
import { setTokenProvider } from "../api";
import { TextSizeProvider, useTextSize } from "../text-size";
import { colors, fonts } from "../theme";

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
      <StatusBar style={segments[0] === "(auth)" ? "light" : "dark"} />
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
