// Shared copy/styles for the mobile app. Disclaimer strings mirror the
// web AiDisclaimer variants verbatim so every patient-facing mobile
// surface carries the same information-only notice (N4).
export const DISCLAIMER_RECORDS =
  "For information only, not medical advice or diagnosis. Check each row against the original report. Ask a qualified clinician.";
export const DISCLAIMER_AI =
  "For information only, not medical advice. A qualified clinician should interpret these results in your full clinical context.";
export const DISCLAIMER_TRENDS =
  "For information only, not medical advice. Discuss results and reference ranges with a qualified clinician.";
export const DISCLAIMER_MEDS =
  "For information only, not medical advice. This is not a prescription or a complete interaction checker.";
export const DISCLAIMER_LEARN =
  "For information only, not medical advice. These cards do not diagnose a condition.";
export const DISCLAIMER_TRIAGE = "For information only, not medical advice or a diagnosis.";

export const WEB_APP_URL = "https://my-mediclarity.vercel.app";

// Summaries and chat replies arrive as markdown (web renders them with a
// markdown component). Mobile renders plain text, so strip markdown tokens
// instead of showing raw "##" / "**" / "`" markers to patients.
export function plainTextSummary(markdown: string): string {
  return markdown
    .replace(/<[^>]+>/g, " ")
    .replace(/^\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)+\|?$/gm, "")
    .replace(/^\s*\|(.+)\|\s*$/gm, (_, row: string) =>
      row
        .split("|")
        .map((cell) => cell.trim())
        .filter(Boolean)
        .join(" · "),
    )
    .replace(/^\s*>\s?/gm, "")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/__([^_]+)__/g, "$1")
    .replace(/(^|\s)\*([^*\n]+)\*(?=\s|[.,;:!?)]|$)/g, "$1$2")
    .replace(/(^|\s)_([^_\n]+)_(?=\s|[.,;:!?)]|$)/g, "$1$2")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/^\s*[-*]\s+/gm, "• ")
    .replace(/\[([^\]]+)\]\((https?:\/\/[^)]+)\)/g, "$1 ($2)")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export const EMERGENCY_SHORT =
  "If you feel unwell now (chest pain, trouble breathing, confusion, fainting), call 112 (India) or your local emergency number.";

/** Today or tomorrow's YYYY-MM-DD date in Asia/Kolkata (clinic timezone). */
export function istDateIso(offsetDays = 0): string {
  const shifted = new Date(Date.now() + offsetDays * 86_400_000);
  try {
    const parts = new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Kolkata",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).formatToParts(shifted);
    const y = parts.find((p) => p.type === "year")?.value;
    const m = parts.find((p) => p.type === "month")?.value;
    const d = parts.find((p) => p.type === "day")?.value;
    if (y && m && d) return `${y}-${m}-${d}`;
  } catch {
    /* Fall through to UTC offset math if Intl timezone data is absent. */
  }
  const ist = new Date(shifted.getTime() + 5.5 * 3_600_000);
  return ist.toISOString().slice(0, 10);
}

export const colors = {
  bg: "#f5f8f7",
  card: "#ffffff",
  ink: "#0c2b2a",
  muted: "#647873",
  faint: "#93a5a0",
  brand: "#0f766e",
  brandDark: "#115e59",
  brandDeep: "#0b3d3a",
  brandBright: "#14b8a6",
  brandTint: "#e7f4f1",
  brandTint2: "#d7ece7",
  danger: "#b91c1c",
  dangerBright: "#dc2626",
  dangerTint: "#fef2f2",
  dangerLine: "#fecaca",
  warnBg: "#fffbeb",
  warnInk: "#92400e",
  warnLine: "#f5d48a",
  ok: "#15803d",
  okTint: "#f0fdf4",
  line: "#dfe9e5",
  track: "#e6eeeb",
  white: "#ffffff",
} as const;

export const radius = { sm: 10, md: 16, lg: 20, xl: 24, xxl: 28, pill: 999 } as const;

export const spacing = { xs: 4, sm: 8, md: 12, lg: 16, xl: 20, xxl: 24 } as const;

/** Bundled font families loaded in the root layout. */
export const fonts = {
  display: "Manrope_800ExtraBold",
  displayBold: "Manrope_700Bold",
  semi: "Manrope_600SemiBold",
  body: "Inter_400Regular",
  medium: "Inter_500Medium",
  semiBody: "Inter_600SemiBold",
  bold: "Inter_700Bold",
} as const;

// Matte elevation: cards read through their border, not a heavy drop shadow.
export const shadowCard = {
  shadowColor: "#0c2b2a",
  shadowOpacity: 0.04,
  shadowRadius: 8,
  shadowOffset: { width: 0, height: 2 },
  elevation: 1,
} as const;

export const shadowPop = {
  shadowColor: "#0c2b2a",
  shadowOpacity: 0.08,
  shadowRadius: 12,
  shadowOffset: { width: 0, height: 4 },
  elevation: 2,
} as const;

/** Flag → tinted chip palette. Presentation only; the flag itself comes from the server. */
export function flagPalette(flag?: string): { ink: string; bg: string; label: string } {
  switch (flag) {
    case "high":
    case "low":
    case "critical":
      return { ink: colors.danger, bg: colors.dangerTint, label: flag };
    case "normal":
      return { ink: colors.brandDark, bg: colors.brandTint, label: flag };
    default:
      return { ink: colors.muted, bg: colors.track, label: flag ?? "unknown" };
  }
}

export const styles = {
  screen: { flex: 1, backgroundColor: colors.bg, padding: 16 } as const,
  card: {
    backgroundColor: colors.card,
    borderColor: colors.line,
    borderWidth: 1,
    borderRadius: radius.xl,
    padding: 18,
    marginBottom: 14,
    ...shadowCard,
  } as const,
  h1: {
    fontFamily: fonts.display,
    fontSize: 26,
    letterSpacing: -0.4,
    color: colors.ink,
    marginBottom: 8,
  } as const,
  h2: {
    fontFamily: fonts.displayBold,
    fontSize: 17,
    letterSpacing: -0.2,
    color: colors.ink,
    marginBottom: 6,
  } as const,
  body: { fontFamily: fonts.body, fontSize: 15, color: colors.ink, lineHeight: 22 } as const,
  muted: { fontFamily: fonts.body, fontSize: 13, color: colors.muted, lineHeight: 19 } as const,
  input: {
    fontFamily: fonts.body,
    borderColor: colors.line,
    borderWidth: 1.5,
    borderRadius: 16,
    paddingHorizontal: 16,
    paddingVertical: 14,
    fontSize: 16,
    backgroundColor: "#fff",
    marginBottom: 12,
    color: colors.ink,
  } as const,
  button: {
    backgroundColor: colors.brand,
    borderRadius: 18,
    paddingVertical: 15,
    paddingHorizontal: 18,
    alignItems: "center" as const,
    justifyContent: "center" as const,
    marginBottom: 10,
    ...shadowCard,
  },
  buttonText: {
    color: "#fff",
    fontFamily: fonts.displayBold,
    fontSize: 16,
    letterSpacing: 0.1,
  } as const,
  buttonGhost: {
    borderColor: colors.brandTint2,
    borderWidth: 1.5,
    borderRadius: 18,
    paddingVertical: 14,
    paddingHorizontal: 18,
    alignItems: "center" as const,
    justifyContent: "center" as const,
    backgroundColor: "#fff",
    marginBottom: 10,
  },
  buttonGhostText: {
    color: colors.brandDark,
    fontFamily: fonts.displayBold,
    fontSize: 15,
  } as const,
  error: {
    fontFamily: fonts.medium,
    color: colors.danger,
    fontSize: 14,
    lineHeight: 19,
    marginBottom: 10,
  } as const,
  warnBox: {
    backgroundColor: colors.warnBg,
    borderColor: colors.warnLine,
    borderWidth: 1,
    borderRadius: radius.xl,
    padding: 16,
    marginBottom: 14,
  } as const,
};
