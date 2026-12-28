// Shared copy/styles for the mobile app. Disclaimer strings mirror the
// web AiDisclaimer variants verbatim so every patient-facing mobile
// surface carries the same information-only notice (N4).
export const DISCLAIMER_RECORDS =
  "For information only, not medical advice or diagnosis. Check each row against the original report. Ask a qualified clinician.";
export const DISCLAIMER_AI =
  "For information only, not medical advice. A qualified clinician should interpret these results in your full clinical context.";
// Summaries arrive as markdown (web renders them with a markdown
// component). Mobile renders plain text, so strip the few markers the
// generator emits instead of showing raw "##" / "**" to patients.
export function plainTextSummary(markdown: string): string {
  return markdown
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .trim();
}

export const EMERGENCY_SHORT =
  "If you feel unwell now (chest pain, trouble breathing, confusion, fainting), call 112 (India) or your local emergency number.";

export const colors = {
  bg: "#f6f8f7",
  card: "#ffffff",
  ink: "#123332",
  muted: "#5b6b68",
  brand: "#0f766e",
  brandDark: "#115e59",
  danger: "#b91c1c",
  warnBg: "#fffbeb",
  warnInk: "#92400e",
  line: "#dbe5e1",
};

export const styles = {
  screen: { flex: 1, backgroundColor: colors.bg, padding: 16 } as const,
  card: {
    backgroundColor: colors.card,
    borderColor: colors.line,
    borderWidth: 1,
    borderRadius: 12,
    padding: 14,
    marginBottom: 12,
  } as const,
  h1: { fontSize: 22, fontWeight: "700" as const, color: colors.ink, marginBottom: 8 },
  h2: { fontSize: 17, fontWeight: "700" as const, color: colors.ink, marginBottom: 6 },
  body: { fontSize: 15, color: colors.ink, lineHeight: 21 },
  muted: { fontSize: 13, color: colors.muted, lineHeight: 18 },
  input: {
    borderColor: colors.line,
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 16,
    backgroundColor: "#fff",
    marginBottom: 10,
    color: colors.ink,
  } as const,
  button: {
    backgroundColor: colors.brand,
    borderRadius: 10,
    paddingVertical: 12,
    paddingHorizontal: 16,
    alignItems: "center" as const,
    marginBottom: 10,
  },
  buttonText: { color: "#fff", fontSize: 16, fontWeight: "700" as const },
  buttonGhost: {
    borderColor: colors.brand,
    borderWidth: 1,
    borderRadius: 10,
    paddingVertical: 12,
    paddingHorizontal: 16,
    alignItems: "center" as const,
    marginBottom: 10,
  },
  buttonGhostText: { color: colors.brandDark, fontSize: 16, fontWeight: "700" as const },
  error: { color: colors.danger, fontSize: 14, marginBottom: 10 },
  warnBox: {
    backgroundColor: colors.warnBg,
    borderColor: "#f5d48a",
    borderWidth: 1,
    borderRadius: 10,
    padding: 12,
    marginBottom: 12,
  } as const,
};
