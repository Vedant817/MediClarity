import { useEffect, useState } from "react";
import { Keyboard, Pressable, Text, View } from "react-native";
import FileText from "lucide-react-native/icons/file-text";
import House from "lucide-react-native/icons/house";
import LayoutGrid from "lucide-react-native/icons/layout-grid";
import MessageCircle from "lucide-react-native/icons/message-circle";
import Plus from "lucide-react-native/icons/plus";
import type { LucideIcon } from "lucide-react-native";
import { Tabs } from "expo-router";
import Animated, { useAnimatedStyle, useSharedValue, withSpring } from "react-native-reanimated";
import { SafeAreaView, useSafeAreaInsets } from "react-native-safe-area-context";
import { colors, fonts, radius, shadowPop } from "../../theme";
import { hapticLight } from "../../components/ui";

// Floating pill tab bar in the District/Kiwi manner: white rounded bar
// hovering over the screen background, real SVG icons (the previous
// label-only bar existed because stock emoji/icon-font glyphs rendered
// as tofu on Android emulators — Lucide SVGs do not), and a raised
// solid matte Upload action (colors.brand) in the centre slot. Route names, order and
// hidden detail route are unchanged from the label-only bar.
const TABS: Array<{ name: string; label: string; icon: LucideIcon }> = [
  { name: "index", label: "Home", icon: House },
  { name: "reports", label: "Reports", icon: FileText },
  { name: "upload", label: "Upload", icon: Plus },
  { name: "chat", label: "Chat", icon: MessageCircle },
  { name: "more", label: "More", icon: LayoutGrid },
];

function TabItem({
  label,
  icon: Icon,
  focused,
  center,
  onPress,
}: {
  label: string;
  icon: LucideIcon;
  focused: boolean;
  center?: boolean;
  onPress: () => void;
}) {
  const scale = useSharedValue(1);
  useEffect(() => {
    scale.value = withSpring(focused ? 1.12 : 1, { damping: 12, stiffness: 260 });
  }, [focused, scale]);
  const anim = useAnimatedStyle(() => ({ transform: [{ scale: scale.value }] }));

  if (center) {
    return (
      <Pressable
        accessibilityRole="tab"
        accessibilityLabel={label}
        accessibilityState={{ selected: focused }}
        onPress={() => {
          hapticLight();
          onPress();
        }}
        style={{ flex: 1, alignItems: "center", justifyContent: "flex-end", paddingBottom: 8 }}
      >
        <View
          style={{
            width: 54,
            height: 54,
            borderRadius: 27,
            marginTop: -34,
            backgroundColor: colors.brand,
            alignItems: "center",
            justifyContent: "center",
            borderWidth: 3,
            borderColor: colors.card,
            ...shadowPop,
          }}
        >
          <Icon size={26} color="#fff" strokeWidth={2.4} />
        </View>
        <Text
          style={{
            fontFamily: focused ? fonts.semiBody : fonts.medium,
            fontSize: 11,
            color: focused ? colors.brandDark : colors.muted,
            marginTop: 3,
          }}
        >
          {label}
        </Text>
      </Pressable>
    );
  }

  return (
    <Pressable
      accessibilityRole="tab"
      accessibilityLabel={label}
      accessibilityState={{ selected: focused }}
      onPress={() => {
        hapticLight();
        onPress();
      }}
      style={{ flex: 1, alignItems: "center", justifyContent: "center", paddingVertical: 6 }}
    >
      {focused && (
        <View
          style={{
            position: "absolute",
            top: 5,
            bottom: 5,
            left: 10,
            right: 10,
            borderRadius: radius.pill,
            backgroundColor: colors.brandTint,
          }}
        />
      )}
      <Animated.View style={anim}>
        <Icon
          size={22}
          color={focused ? colors.brandDark : colors.faint}
          strokeWidth={focused ? 2.4 : 2}
        />
      </Animated.View>
      <Text
        style={{
          fontFamily: focused ? fonts.semiBody : fonts.medium,
          fontSize: 11,
          color: focused ? colors.brandDark : colors.muted,
          marginTop: 2,
        }}
      >
        {label}
      </Text>
    </Pressable>
  );
}

type TabRoute = { name: string; key: string };
type FloatingTabBarProps = {
  state: { index: number; routes: TabRoute[] };
  // expo-router's bottom-tabs fork exposes navigateToTab(routeKey)
  // instead of React Navigation's navigation.navigate(route).
  navigateToTab: (routeKey: string) => void;
};

function FloatingTabBar({ state, navigateToTab }: FloatingTabBarProps) {
  const insets = useSafeAreaInsets();
  const [keyboardOpen, setKeyboardOpen] = useState(false);

  useEffect(() => {
    const show = Keyboard.addListener("keyboardDidShow", () => setKeyboardOpen(true));
    const hide = Keyboard.addListener("keyboardDidHide", () => setKeyboardOpen(false));
    return () => {
      show.remove();
      hide.remove();
    };
  }, []);

  if (keyboardOpen) return null;

  return (
    <View
      style={{
        backgroundColor: colors.bg,
        paddingHorizontal: 16,
        paddingTop: 26,
        paddingBottom: insets.bottom + 10,
      }}
    >
      <View
        style={{
          flexDirection: "row",
          backgroundColor: colors.card,
          borderRadius: 28,
          borderWidth: 1,
          borderColor: colors.line,
          height: 64,
          alignItems: "stretch",
          ...shadowPop,
        }}
      >
        {TABS.map((tab) => {
          const route = state.routes.find((r) => r.name === tab.name);
          if (!route) return null;
          const focused = state.routes[state.index]?.name === tab.name;
          const isNestedReports =
            tab.name === "reports" && state.routes[state.index]?.name === "reports/[id]";
          return (
            <TabItem
              key={tab.name}
              label={tab.label}
              icon={tab.icon}
              focused={Boolean(focused || isNestedReports)}
              center={tab.name === "upload"}
              onPress={() => navigateToTab(route.key)}
            />
          );
        })}
      </View>
    </View>
  );
}

export default function TabsLayout() {
  return (
    // Tab screens use edge-to-edge content (headers start at the top of
    // the ScrollView), so the navigator owns the top safe-area inset —
    // without this the title/plan chip render under the status bar.
    <SafeAreaView edges={["top"]} style={{ flex: 1, backgroundColor: colors.bg }}>
      <Tabs
        screenOptions={{ headerShown: false }}
        tabBar={(props) => (
          <FloatingTabBar
            state={props.state as unknown as FloatingTabBarProps["state"]}
            navigateToTab={props.navigateToTab}
          />
        )}
      >
        <Tabs.Screen name="index" options={{ title: "Home" }} />
        <Tabs.Screen name="reports" options={{ title: "Reports" }} />
        <Tabs.Screen name="reports/[id]" options={{ href: null }} />
        <Tabs.Screen name="upload" options={{ title: "Upload" }} />
        <Tabs.Screen name="chat" options={{ title: "Chat" }} />
        <Tabs.Screen name="more" options={{ title: "More" }} />
      </Tabs>
    </SafeAreaView>
  );
}
