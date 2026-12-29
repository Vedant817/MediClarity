import { Text, View } from "react-native";
import { Stack, useLocalSearchParams } from "expo-router";
import {
  ApiKeysScreen,
  AppointmentsScreen,
  LearnScreen,
  MedsScreen,
  ProfileScreen,
  RemindersScreen,
  TrendsScreen,
  TriageScreen,
  VoiceScreen,
} from "../../screens/Care";
import SettingsScreen from "../../screens/Settings";
import LiveCameraScreen from "../../screens/LiveCamera";
import { styles } from "../../theme";

const SECTION_TITLES: Record<string, string> = {
  triage: "Care direction",
  meds: "Medications",
  learn: "Learn",
  trends: "Lab trends",
  reminders: "Retest reminders",
  appointments: "Appointments",
  voice: "Voice assistant",
  live: "Live Camera + Voice",
  apikeys: "Lab API",
  profile: "Profile",
  settings: "Settings",
};

export default function MoreSectionRoute() {
  const { section } = useLocalSearchParams<{ section: string }>();
  const title = (section && SECTION_TITLES[section]) || "MediClarity";

  let content;
  switch (section) {
    case "triage":
      content = <TriageScreen />;
      break;
    case "meds":
      content = <MedsScreen />;
      break;
    case "learn":
      content = <LearnScreen />;
      break;
    case "trends":
      content = <TrendsScreen />;
      break;
    case "reminders":
      content = <RemindersScreen />;
      break;
    case "appointments":
      content = <AppointmentsScreen />;
      break;
    case "voice":
      content = <VoiceScreen />;
      break;
    case "live":
      content = <LiveCameraScreen />;
      break;
    case "apikeys":
      content = <ApiKeysScreen />;
      break;
    case "profile":
      content = <ProfileScreen />;
      break;
    case "settings":
      content = <SettingsScreen />;
      break;
    default:
      content = (
        <View style={styles.screen}>
          <Text style={styles.h1}>Not found</Text>
          <Text style={styles.body}>This section does not exist.</Text>
        </View>
      );
      break;
  }

  return (
    <>
      <Stack.Screen options={{ title }} />
      {content}
    </>
  );
}
