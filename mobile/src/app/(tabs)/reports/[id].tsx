import { useLocalSearchParams } from "expo-router";
import { ReportDetailScreen } from "../../../screens/Home";

export default function ReportDetailRoute() {
  const { id } = useLocalSearchParams<{ id: string }>();
  return <ReportDetailScreen reportId={String(id ?? "")} />;
}
