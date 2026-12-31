import { useSyncExternalStore } from "react";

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

const lightColors = {
  bg: "#f3f5fa",
  card: "#ffffff",
  ink: "#141c2f",
  muted: "#516079",
  faint: "#8696af",
  brand: "#384fd3",
  brandDark: "#304ac6",
  brandDeep: "#101b3f",
  brandBright: "#9bb2ff",
  brandTint: "#e6ecff",
  brandTint2: "#cfdbff",
  danger: "#a5132c",
  dangerBright: "#dc2626",
  dangerTint: "#ffe6e9",
  dangerLine: "#f3c2cc",
  warnBg: "#fff0d6",
  warnInk: "#834400",
  warnLine: "#f5d48a",
  ok: "#106443",
  okTint: "#daf5e9",
  line: "#dbe1ed",
  track: "#eef1f8",
  white: "#ffffff",
  washLeft: "#acadff",
  washRight: "#75e7e2",
} as const;

/** Live palette: mutated in place by applyMobileColorScheme so every
 *  static import observes the active scheme on re-render. */
export const colors: Record<keyof typeof lightColors, string> = { ...lightColors };

export const darkColors: Record<keyof typeof lightColors, string> = {
  bg: "#10141d",
  card: "#1e2533",
  ink: "#f4f6fc",
  muted: "#bbc5d6",
  faint: "#8696af",
  brand: "#435c99",
  brandDark: "#adbeff",
  brandDeep: "#101b3f",
  brandBright: "#9bb2ff",
  brandTint: "#23345a",
  brandTint2: "#435c99",
  danger: "#dc2626",
  dangerBright: "#ef4444",
  dangerTint: "#2a1414",
  dangerLine: "#5f2020",
  warnBg: "#2b2110",
  warnInk: "#fbbf24",
  warnLine: "#54400f",
  ok: "#4ade80",
  okTint: "#173c33",
  line: "#3a4455",
  track: "#23345a",
  white: "#ffffff",
  washLeft: "#493aaf",
  washRight: "#006b77",
};

/** SecureStore key for the user theme preference (device-local). */
export const MOBILE_THEME_STORAGE_KEY = "mc-theme-mode";

export type MobileColorScheme = "light" | "dark";
export type MobileThemePreference = "light" | "dark" | "system";

let themePreference: MobileThemePreference = "system";
let resolvedScheme: MobileColorScheme = "light";

/** The scheme currently applied to the live palette. */
export function getMobileColorScheme(): MobileColorScheme {
  return resolvedScheme;
}
const schemeListeners = new Set<(scheme: MobileColorScheme) => void>();

export function getMobileThemePreference(): MobileThemePreference {
  return themePreference;
}

export function subscribeMobileColorScheme(fn: (scheme: MobileColorScheme) => void): () => void {
  schemeListeners.add(fn);
  return () => {
    schemeListeners.delete(fn);
  };
}

/**
 * Subscribe a mounted screen to palette flips (wave-1 mobile QA B6):
 * screens read the mutable `colors` palette at render, but an already-
 * mounted screen (Home after a Settings dark toggle) never re-renders on
 * its own and kept the previous scheme's styles. Calling this hook at a
 * screen's top level re-renders it on every flip; the return value is
 * informational (palette reads stay the source of truth).
 */
export function useMobileColorScheme(): MobileColorScheme {
  return useSyncExternalStore(
    subscribeMobileColorScheme,
    getMobileColorScheme,
    getMobileColorScheme,
  );
}

/**
 * Apply a concrete scheme: mutate the live palette, then REPAIR the static
 * style objects. RN freezes style objects that have been passed through
 * components in dev ("object meant to be immutable"), so fields are
 * replaced wholesale per entry (container stays mutable) and each repair
 * is guarded — one frozen entry must never abort the palette flip or
 * the caller's persistence write.
 */
export function applyMobileColorScheme(scheme: MobileColorScheme): void {
  const src = scheme === "dark" ? darkColors : lightColors;
  resolvedScheme = scheme;
  Object.assign(colors, src);
  const repairs: Array<[object, object]> = [
    [styles.screen, { backgroundColor: src.bg }],
    [styles.card, { backgroundColor: src.card, borderColor: src.line }],
    [styles.h1, { color: src.ink }],
    [styles.h2, { color: src.ink }],
    [styles.body, { color: src.ink }],
    [styles.muted, { color: src.muted }],
    [styles.input, { borderColor: src.line, backgroundColor: src.card, color: src.ink }],
    [styles.button, { backgroundColor: src.brand }],
    [styles.buttonGhost, { borderColor: src.brandTint2, backgroundColor: src.card }],
    [styles.buttonGhostText, { color: src.brandDark }],
    [styles.error, { color: src.danger }],
    [styles.warnBox, { backgroundColor: src.warnBg, borderColor: src.warnLine }],
  ];
  for (const [target, patch] of repairs) {
    try {
      Object.assign(target, patch);
    } catch {
      // Frozen by RN style registration: replace the entry wholesale on
      // the (mutable) styles container instead.
      try {
        const key = (Object.keys(styles) as Array<keyof typeof styles>).find(
          (k) => styles[k] === target,
        );
        if (key) (styles as Record<string, unknown>)[key] = { ...target, ...patch };
      } catch {}
    }
  }
  for (const fn of schemeListeners) fn(scheme);
}

/** Set the stored preference and apply its resolution right away. */
export function setMobileThemePreference(
  mode: MobileThemePreference,
  systemIsDark: boolean,
): MobileColorScheme {
  themePreference = mode;
  const scheme: MobileColorScheme =
    mode === "dark" || (mode === "system" && systemIsDark) ? "dark" : "light";
  applyMobileColorScheme(scheme);
  return scheme;
}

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
  shadowColor: "#101b3f",
  shadowOpacity: 0.04,
  shadowRadius: 8,
  shadowOffset: { width: 0, height: 2 },
  elevation: 1,
} as const;

export const shadowPop = {
  shadowColor: "#101b3f",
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
  screen: { flex: 1, backgroundColor: colors.bg, padding: 16 },
  card: {
    backgroundColor: colors.card,
    borderColor: colors.line,
    borderWidth: 1,
    borderRadius: radius.xxl,
    padding: 18,
    marginBottom: 14,
    ...shadowCard,
  },
  h1: {
    fontFamily: fonts.display,
    fontSize: 26,
    letterSpacing: -0.4,
    color: colors.ink,
    marginBottom: 8,
  },
  h2: {
    fontFamily: fonts.displayBold,
    fontSize: 17,
    letterSpacing: -0.2,
    color: colors.ink,
    marginBottom: 6,
  },
  body: { fontFamily: fonts.body, fontSize: 15, color: colors.ink, lineHeight: 22 },
  muted: { fontFamily: fonts.body, fontSize: 13, color: colors.muted, lineHeight: 19 },
  input: {
    fontFamily: fonts.body,
    borderColor: colors.line,
    borderWidth: 1.5,
    borderRadius: 16,
    paddingHorizontal: 16,
    paddingVertical: 14,
    fontSize: 16,
    backgroundColor: colors.card,
    marginBottom: 12,
    color: colors.ink,
  },
  button: {
    backgroundColor: colors.brand,
    borderRadius: radius.pill,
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
  },
  buttonGhost: {
    borderColor: colors.brandTint2,
    borderWidth: 1.5,
    borderRadius: radius.pill,
    paddingVertical: 14,
    paddingHorizontal: 18,
    alignItems: "center" as const,
    justifyContent: "center" as const,
    backgroundColor: colors.card,
    marginBottom: 10,
  },
  buttonGhostText: {
    color: colors.brandDark,
    fontFamily: fonts.displayBold,
    fontSize: 15,
  },
  error: {
    fontFamily: fonts.medium,
    color: colors.danger,
    fontSize: 14,
    lineHeight: 19,
    marginBottom: 10,
  },
  warnBox: {
    backgroundColor: colors.warnBg,
    borderColor: colors.warnLine,
    borderWidth: 1,
    borderRadius: radius.xl,
    padding: 16,
    marginBottom: 14,
  },
};
