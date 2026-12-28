import { ScrollView, Text, TouchableOpacity } from "react-native";
import { useRouter, type Href } from "expo-router";
import { styles } from "../../theme";

const ITEMS = [
  { id: "triage", label: "Care direction" },
  { id: "meds", label: "Medications" },
  { id: "learn", label: "Learn" },
  { id: "trends", label: "Lab trends" },
  { id: "reminders", label: "Retest reminders" },
  { id: "appointments", label: "Appointments" },
  { id: "voice", label: "Voice assistant" },
  { id: "apikeys", label: "Lab API" },
  { id: "profile", label: "Profile" },
  { id: "settings", label: "Settings" },
] as const;

export default function MoreScreen() {
  const router = useRouter();
  return (
    <ScrollView style={styles.screen}>
      <Text style={styles.h1}>More</Text>
      {ITEMS.map((item) => (
        <TouchableOpacity
          key={item.id}
          style={styles.card}
          onPress={() => router.push(`/more/${item.id}` as Href)}
        >
          <Text style={styles.body}>{item.label}</Text>
        </TouchableOpacity>
      ))}
    </ScrollView>
  );
}
