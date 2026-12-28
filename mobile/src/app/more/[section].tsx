import { Text, View } from "react-native";
import { useLocalSearchParams } from "expo-router";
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
import { styles } from "../../theme";

export default function MoreSectionRoute() {
  const { section } = useLocalSearchParams<{ section: string }>();
  switch (section) {
    case "triage":
      return <TriageScreen />;
    case "meds":
      return <MedsScreen />;
    case "learn":
      return <LearnScreen />;
    case "trends":
      return <TrendsScreen />;
    case "reminders":
      return <RemindersScreen />;
    case "appointments":
      return <AppointmentsScreen />;
    case "voice":
      return <VoiceScreen />;
    case "apikeys":
      return <ApiKeysScreen />;
    case "profile":
      return <ProfileScreen />;
    case "settings":
      return <SettingsScreen />;
    default:
      return (
        <View style={styles.screen}>
          <Text style={styles.h1}>Not found</Text>
          <Text style={styles.body}>This section does not exist.</Text>
        </View>
      );
  }
}
