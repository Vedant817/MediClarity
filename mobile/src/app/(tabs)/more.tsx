import { ScrollView, Text, View } from "react-native";

import { useUser } from "@clerk/expo";
import { useRouter, type Href } from "expo-router";
import BellRing from "lucide-react-native/icons/bell-ring";
import BookOpen from "lucide-react-native/icons/book-open";
import CalendarDays from "lucide-react-native/icons/calendar-days";
import Camera from "lucide-react-native/icons/camera";
import KeyRound from "lucide-react-native/icons/key-round";
import Mic from "lucide-react-native/icons/mic";
import Pill from "lucide-react-native/icons/pill";
import Settings from "lucide-react-native/icons/settings";
import Stethoscope from "lucide-react-native/icons/stethoscope";
import TrendingUp from "lucide-react-native/icons/trending-up";
import User from "lucide-react-native/icons/user";
import type { LucideIcon } from "lucide-react-native";
import {
  Enter,
  ListRow,
  PressScale,
  ScreenHeader,
  initialsOf,
  PageWash,
} from "../../components/ui";
import { colors, fonts, radius, shadowCard, useMobileColorScheme } from "../../theme";

type Item = {
  id: string;
  label: string;
  subtitle: string;
  icon: LucideIcon;
  tint: string;
  ink: string;
};

const CARE: Item[] = [
  {
    id: "triage",
    label: "Care direction",
    subtitle: "Where to take these findings",
    icon: Stethoscope,
    tint: "#e7f4f1",
    ink: "#115e59",
  },
  {
    id: "appointments",
    label: "Appointments",
    subtitle: "Schedule and manage visits",
    icon: CalendarDays,
    tint: "#e0f2fe",
    ink: "#0369a1",
  },
  {
    id: "reminders",
    label: "Retest reminders",
    subtitle: "How often to retest",
    icon: BellRing,
    tint: "#fef3c7",
    ink: "#92400e",
  },
];

const RECORDS: Item[] = [
  {
    id: "meds",
    label: "Medications",
    subtitle: "Medicines found in reports",
    icon: Pill,
    tint: "#ede9fe",
    ink: "#6d28d9",
  },
  {
    id: "trends",
    label: "Lab trends",
    subtitle: "Values over time",
    icon: TrendingUp,
    tint: "#dcfce7",
    ink: "#15803d",
  },
  {
    id: "learn",
    label: "Learn",
    subtitle: "Understand before your visit",
    icon: BookOpen,
    tint: "#ffe4e6",
    ink: "#9f1239",
  },
  {
    id: "live",
    label: "Live Camera + Voice",
    subtitle: "Show a report, label or meter & ask",
    icon: Camera,
    tint: "#d7ece7",
    ink: "#0b3d3a",
  },
  {
    id: "voice",
    label: "Voice assistant",
    subtitle: "Talk through your record",
    icon: Mic,
    tint: "#e7f4f1",
    ink: "#115e59",
  },
];

const ACCOUNT: Item[] = [
  {
    id: "profile",
    label: "Profile",
    subtitle: "Your account details",
    icon: User,
    tint: "#e7f4f1",
    ink: "#115e59",
  },
  {
    id: "settings",
    label: "Settings",
    subtitle: "Privacy, consent and data",
    icon: Settings,
    tint: "#e2e8f0",
    ink: "#334155",
  },
  {
    id: "apikeys",
    label: "Lab API",
    subtitle: "Developer API keys",
    icon: KeyRound,
    tint: "#fef3c7",
    ink: "#92400e",
  },
];

function Group({
  title,
  items,
  onOpen,
  offset,
}: {
  title: string;
  items: Item[];
  onOpen: (id: string) => void;
  offset: number;
}) {
  return (
    <Enter index={offset}>
      <Text
        style={{
          fontFamily: fonts.displayBold,
          fontSize: 17,
          color: colors.ink,
          marginTop: 24,
          marginBottom: 12,
        }}
      >
        {title}
      </Text>
      <View
        style={{
          backgroundColor: colors.card,
          borderWidth: 1,
          borderColor: colors.line,
          borderRadius: radius.xl,
          overflow: "hidden",
          ...shadowCard,
        }}
      >
        {items.map((item, i) => (
          <ListRow
            key={item.id}
            icon={item.icon}
            tint={item.tint}
            ink={item.ink}
            title={item.label}
            subtitle={item.subtitle}
            last={i === items.length - 1}
            onPress={() => onOpen(item.id)}
          />
        ))}
      </View>
    </Enter>
  );
}

export default function MoreScreen() {
  useMobileColorScheme();
  const router = useRouter();
  const { user, isLoaded } = useUser();
  const email = user?.primaryEmailAddress?.emailAddress || user?.emailAddresses?.[0]?.emailAddress;
  const name = user?.fullName || user?.firstName || null;

  const open = (id: string) => router.push(`/more/${id}` as Href);

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }}>
      <PageWash />
      <ScrollView contentContainerStyle={{ padding: 18, paddingBottom: 36 }}>
        <Enter index={0}>
          <ScreenHeader title="More" subtitle="Care, records and account." />
        </Enter>

        <Enter index={1}>
          <PressScale onPress={() => open("profile")} accessibilityLabel="Open profile">
            <View
              style={{
                backgroundColor: colors.brandDeep,
                borderRadius: radius.xl,
                padding: 20,
                flexDirection: "row",
                alignItems: "center",
                gap: 16,
              }}
            >
              <View
                style={{
                  width: 56,
                  height: 56,
                  borderRadius: 28,
                  backgroundColor: "rgba(255,255,255,0.12)",
                  borderWidth: 1,
                  borderColor: "rgba(255,255,255,0.25)",
                  alignItems: "center",
                  justifyContent: "center",
                }}
              >
                <Text style={{ fontFamily: fonts.displayBold, fontSize: 20, color: "#fff" }}>
                  {initialsOf(name, email)}
                </Text>
              </View>
              <View style={{ flex: 1 }}>
                <Text
                  style={{ fontFamily: fonts.displayBold, fontSize: 18, color: "#fff" }}
                  numberOfLines={1}
                >
                  {isLoaded ? name || "Your account" : "Loading…"}
                </Text>
                {!!email && (
                  <Text
                    style={{
                      fontFamily: fonts.body,
                      fontSize: 13.5,
                      color: "rgba(255,255,255,0.88)",
                      marginTop: 2,
                    }}
                    numberOfLines={1}
                  >
                    {email}
                  </Text>
                )}
              </View>
            </View>
          </PressScale>
        </Enter>

        <Group title="Care" items={CARE} onOpen={open} offset={2} />
        <Group title="Your records" items={RECORDS} onOpen={open} offset={3} />
        <Group title="Account" items={ACCOUNT} onOpen={open} offset={4} />
      </ScrollView>
    </View>
  );
}
