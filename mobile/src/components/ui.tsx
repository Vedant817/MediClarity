// Design-system primitives for the polish pass: spring-press buttons
// with haptics, elevated cards, labelled fields, chips, banners,
// skeletons and entrance motion. Presentation only — screens keep all
// API logic, copy and disclaimers exactly as before.
import { type ReactNode, useEffect, useState } from "react";
import {
  ActivityIndicator,
  Pressable,
  Text,
  TextInput,
  View,
  type StyleProp,
  type TextInputProps,
  type ViewStyle,
} from "react-native";
import * as Haptics from "expo-haptics";
import CheckCircle2 from "lucide-react-native/icons/check-circle-2";
import ChevronRight from "lucide-react-native/icons/chevron-right";
import ShieldCheck from "lucide-react-native/icons/shield-check";
import TriangleAlert from "lucide-react-native/icons/triangle-alert";
import type { LucideIcon } from "lucide-react-native";
import Animated, {
  FadeInDown,
  cancelAnimation,
  useAnimatedStyle,
  useSharedValue,
  withRepeat,
  withSpring,
  withTiming,
} from "react-native-reanimated";
import { SafeAreaView } from "react-native-safe-area-context";
import Svg, { Defs, LinearGradient, Rect, Stop } from "react-native-svg";
import { useTextSize } from "../text-size";
import { colors, fonts, radius, shadowCard, spacing } from "../theme";

export function hapticLight(): void {
  Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => undefined);
}
export function hapticSuccess(): void {
  Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => undefined);
}

/* ---------------- Entrance motion ---------------- */

export function Enter({
  index = 0,
  children,
  style,
}: {
  index?: number;
  children: ReactNode;
  style?: StyleProp<ViewStyle>;
}) {
  return (
    <Animated.View
      entering={FadeInDown.duration(420)
        .delay(index * 60)
        .springify()
        .damping(18)}
      style={style}
    >
      {children}
    </Animated.View>
  );
}

/** Kiwi-style page-field diffusion (top-anchored, melts to transparent):
 *  the same wash as web `.wash-field`, as an absolute layer behind screen
 *  content. Cards/controls stay flat solid above it in both schemes. */
export function PageWash() {
  return (
    <View
      pointerEvents="none"
      style={{ position: "absolute", top: -80, left: 0, right: 0, height: 560 }}
    >
      <Svg width="100%" height="100%">
        <Defs>
          <LinearGradient id="pageWash" x1="0" y1="0" x2="1" y2="1">
            <Stop offset="0" stopColor={colors.washRight} stopOpacity={0.5} />
            <Stop offset="0.45" stopColor={colors.washLeft} stopOpacity={0.32} />
            <Stop offset="1" stopColor={colors.bg} stopOpacity={0} />
          </LinearGradient>
        </Defs>
        <Rect x="0" y="0" width="100%" height="100%" fill="url(#pageWash)" />
      </Svg>
    </View>
  );
}

/* ---------------- Pressable with spring scale + haptic ---------------- */

export function PressScale({
  children,
  onPress,
  disabled,
  style,
  accessibilityLabel,
  accessibilityState,
}: {
  children: ReactNode;
  onPress?: () => void;
  disabled?: boolean;
  style?: StyleProp<ViewStyle>;
  accessibilityLabel?: string;
  accessibilityState?: {
    disabled?: boolean;
    selected?: boolean;
    busy?: boolean;
    checked?: boolean | "mixed";
  };
}) {
  const scale = useSharedValue(1);
  const anim = useAnimatedStyle(() => ({ transform: [{ scale: scale.value }] }));
  return (
    <Animated.View style={[anim, style]}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={accessibilityLabel}
        accessibilityState={accessibilityState}
        disabled={disabled}
        onPress={() => {
          hapticLight();
          onPress?.();
        }}
        onPressIn={() => {
          scale.value = withSpring(0.97, { damping: 20, stiffness: 400 });
        }}
        onPressOut={() => {
          scale.value = withSpring(1, { damping: 14, stiffness: 320 });
        }}
      >
        {children}
      </Pressable>
    </Animated.View>
  );
}

/* ---------------- Buttons ---------------- */

export function Button({
  label,
  onPress,
  variant = "primary",
  loading,
  disabled,
  icon,
  style,
}: {
  label: string;
  onPress?: () => void;
  variant?: "primary" | "ghost" | "danger" | "white";
  loading?: boolean;
  disabled?: boolean;
  icon?: ReactNode;
  style?: StyleProp<ViewStyle>;
}) {
  const { scale } = useTextSize();
  const off = disabled || loading;
  if (variant === "primary" || variant === "white") {
    const white = variant === "white";
    return (
      <PressScale onPress={onPress} disabled={off} style={style}>
        <View
          style={{
            backgroundColor: white ? "#fff" : colors.brand,
            borderRadius: radius.pill,
            paddingVertical: 15,
            paddingHorizontal: 18,
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "center",
            gap: 8,
            opacity: off ? 0.55 : 1,
          }}
        >
          {loading ? (
            <ActivityIndicator color={white ? "#101b3f" : "#fff"} />
          ) : (
            <>
              {icon}
              <Text
                style={{
                  color: white ? "#101b3f" : "#fff",
                  fontFamily: fonts.displayBold,
                  fontSize: Math.round(16 * scale),
                }}
              >
                {label}
              </Text>
            </>
          )}
        </View>
      </PressScale>
    );
  }
  const danger = variant === "danger";
  return (
    <PressScale onPress={onPress} disabled={off} style={style}>
      <View
        style={{
          borderRadius: radius.pill,
          paddingVertical: 14,
          paddingHorizontal: 18,
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "center",
          gap: 8,
          backgroundColor: danger ? colors.danger : colors.card,
          borderWidth: danger ? 0 : 1.5,
          borderColor: colors.brandTint2,
          opacity: off ? 0.55 : 1,
        }}
      >
        {loading ? (
          <ActivityIndicator color={danger ? "#fff" : colors.brand} />
        ) : (
          <>
            {icon}
            <Text
              style={{
                color: danger ? "#fff" : colors.brandDark,
                fontFamily: fonts.displayBold,
                fontSize: Math.round(15 * scale),
              }}
            >
              {label}
            </Text>
          </>
        )}
      </View>
    </PressScale>
  );
}

/* ---------------- Cards & layout ---------------- */

export function Card({
  children,
  style,
  onPress,
}: {
  children: ReactNode;
  style?: StyleProp<ViewStyle>;
  onPress?: () => void;
}) {
  const body = (
    <View
      style={[
        {
          backgroundColor: colors.card,
          borderColor: colors.line,
          borderWidth: 1,
          borderRadius: radius.xxl,
          padding: 18,
          ...shadowCard,
        },
        style,
      ]}
    >
      {children}
    </View>
  );
  if (!onPress) return <View style={{ marginBottom: 14 }}>{body}</View>;
  return (
    <PressScale onPress={onPress} style={{ marginBottom: 14 }}>
      {body}
    </PressScale>
  );
}

export function Screen({ children }: { children: ReactNode }) {
  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: colors.bg }} edges={["top", "left", "right"]}>
      <PageWash />
      {children}
    </SafeAreaView>
  );
}

export function ScreenHeader({
  title,
  subtitle,
  right,
}: {
  title: string;
  subtitle?: string;
  right?: ReactNode;
}) {
  const { scale } = useTextSize();
  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "flex-start",
        justifyContent: "space-between",
        gap: spacing.md,
        marginBottom: spacing.lg,
      }}
    >
      <View style={{ flex: 1 }}>
        <Text
          style={{
            fontFamily: fonts.display,
            fontSize: Math.round(27 * scale),
            letterSpacing: -0.5,
            color: colors.ink,
          }}
        >
          {title}
        </Text>
        {!!subtitle && (
          <Text
            style={{
              fontFamily: fonts.body,
              fontSize: Math.round(14 * scale),
              color: colors.muted,
              marginTop: 3,
              lineHeight: Math.round(20 * scale),
            }}
          >
            {subtitle}
          </Text>
        )}
      </View>
      {right}
    </View>
  );
}

export function SectionHeader({
  title,
  actionLabel,
  onAction,
}: {
  title: string;
  actionLabel?: string;
  onAction?: () => void;
}) {
  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "space-between",
        marginTop: spacing.xl,
        marginBottom: spacing.md,
      }}
    >
      <Text style={{ fontFamily: fonts.displayBold, fontSize: 18, color: colors.ink }}>
        {title}
      </Text>
      {!!actionLabel && (
        <PressScale onPress={onAction}>
          <Text style={{ fontFamily: fonts.semiBody, fontSize: 14, color: colors.brandDark }}>
            {actionLabel}
          </Text>
        </PressScale>
      )}
    </View>
  );
}

/* ---------------- Icon badge / list rows ---------------- */

export function IconBadge({
  icon: Icon,
  tint = colors.brandTint,
  ink = colors.brandDark,
  size = 44,
}: {
  icon: LucideIcon;
  tint?: string;
  ink?: string;
  size?: number;
}) {
  return (
    <View
      style={{
        width: size,
        height: size,
        borderRadius: size * 0.34,
        backgroundColor: tint,
        alignItems: "center",
        justifyContent: "center",
      }}
    >
      <Icon size={size * 0.48} color={ink} strokeWidth={2.1} />
    </View>
  );
}

export function ListRow({
  icon,
  tint,
  ink,
  title,
  subtitle,
  onPress,
  showChevron = true,
  last = false,
}: {
  icon: LucideIcon;
  tint?: string;
  ink?: string;
  title: string;
  subtitle?: string;
  onPress?: () => void;
  showChevron?: boolean;
  last?: boolean;
}) {
  const { scale } = useTextSize();
  const body = (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 14,
        paddingVertical: 13,
        paddingHorizontal: 16,
        borderBottomWidth: last ? 0 : 1,
        borderBottomColor: colors.line,
      }}
    >
      <IconBadge icon={icon} tint={tint} ink={ink} />
      <View style={{ flex: 1 }}>
        <Text
          style={{
            fontFamily: fonts.semiBody,
            fontSize: Math.round(15.5 * scale),
            color: colors.ink,
          }}
        >
          {title}
        </Text>
        {!!subtitle && (
          <Text
            style={{
              fontFamily: fonts.body,
              fontSize: Math.round(13 * scale),
              color: colors.muted,
              marginTop: 1,
            }}
            numberOfLines={2}
          >
            {subtitle}
          </Text>
        )}
      </View>
      {showChevron && <ChevronRight size={18} color={colors.faint} />}
    </View>
  );
  return onPress ? <PressScale onPress={onPress}>{body}</PressScale> : body;
}

/* ---------------- Fields ---------------- */

export function Field({
  label,
  icon: Icon,
  right,
  ...input
}: {
  label?: string;
  icon?: LucideIcon;
  right?: ReactNode;
} & TextInputProps) {
  const [focused, setFocused] = useState(false);
  const { scale } = useTextSize();
  return (
    <View style={{ marginBottom: 14 }}>
      {!!label && (
        <Text
          style={{
            fontFamily: fonts.semiBody,
            fontSize: Math.round(13.5 * scale),
            color: colors.ink,
            marginBottom: 7,
            marginLeft: 2,
          }}
        >
          {label}
        </Text>
      )}
      <View
        style={{
          flexDirection: "row",
          alignItems: input.multiline ? "flex-start" : "center",
          gap: 10,
          borderWidth: 1.5,
          borderColor: focused ? colors.brand : colors.line,
          borderRadius: radius.xl,
          backgroundColor: focused ? colors.brandTint : colors.card,
          paddingHorizontal: 14,
        }}
      >
        {!!Icon && (
          <Icon
            size={19}
            color={focused ? colors.brand : colors.faint}
            style={input.multiline ? { marginTop: 14 } : undefined}
          />
        )}
        <TextInput
          {...input}
          placeholderTextColor={colors.faint}
          textAlignVertical={input.multiline ? "top" : input.textAlignVertical}
          onFocus={(e) => {
            setFocused(true);
            input.onFocus?.(e);
          }}
          onBlur={(e) => {
            setFocused(false);
            input.onBlur?.(e);
          }}
          style={[
            {
              flex: 1,
              fontFamily: fonts.body,
              fontSize: Math.round(16 * scale),
              color: colors.ink,
              paddingVertical: 14,
              minHeight: input.multiline ? 84 : undefined,
            },
            input.style,
          ]}
        />
        {right}
      </View>
    </View>
  );
}

/* ---------------- Chips ---------------- */

export function selectableChipStyle(active: boolean) {
  return {
    borderRadius: radius.pill,
    paddingVertical: 10,
    paddingHorizontal: 16,
    backgroundColor: active ? colors.brand : colors.card,
    borderWidth: 1.5,
    borderColor: active ? colors.brand : colors.brandTint2,
  } as const;
}

export function SelectChip({
  label,
  active,
  onPress,
}: {
  label: string;
  active: boolean;
  onPress: () => void;
}) {
  return (
    <PressScale
      onPress={onPress}
      accessibilityLabel={label}
      accessibilityState={{ selected: active }}
    >
      <View style={selectableChipStyle(active)}>
        <Text
          style={{
            fontFamily: fonts.semiBody,
            fontSize: 14,
            color: active ? "#fff" : colors.brandDark,
          }}
        >
          {label}
        </Text>
      </View>
    </PressScale>
  );
}

export function FlagChip({ label, ink, bg }: { label: string; ink: string; bg: string }) {
  return (
    <View
      style={{
        backgroundColor: bg,
        borderRadius: radius.pill,
        paddingHorizontal: 10,
        paddingVertical: 4,
        alignSelf: "flex-start",
      }}
    >
      <Text
        style={{
          fontFamily: fonts.bold,
          fontSize: 11,
          letterSpacing: 0.6,
          textTransform: "uppercase",
          color: ink,
        }}
      >
        {label}
      </Text>
    </View>
  );
}

/* ---------------- Banners, empty & error states ---------------- */

// Computed per render from the LIVE palette: a module-level snapshot
// captured the light-scheme strings at import and stayed light in dark
// mode (wave-1 mobile QA B6 — settings banners rendered light panels).
function bannerTones() {
  return {
    danger: { bg: colors.dangerTint, line: colors.dangerLine, ink: colors.danger },
    warn: { bg: colors.warnBg, line: colors.warnLine, ink: colors.warnInk },
    ok: { bg: colors.brandTint, line: colors.brandTint2, ink: colors.brandDark },
  } as const;
}

export function Banner({
  tone = "info",
  children,
  icon,
}: {
  tone?: "danger" | "warn" | "ok" | "info";
  children: ReactNode;
  icon?: ReactNode;
}) {
  const { scale } = useTextSize();
  if (tone === "info") {
    return (
      <View
        style={{
          flexDirection: "row",
          gap: 10,
          backgroundColor: colors.card,
          borderWidth: 1,
          borderColor: colors.line,
          borderRadius: radius.xl,
          padding: 16,
          marginBottom: 14,
        }}
      >
        {icon}
        <View style={{ flex: 1 }}>{children}</View>
      </View>
    );
  }
  const t = bannerTones()[tone];
  return (
    <View
      style={{
        flexDirection: "row",
        gap: 10,
        backgroundColor: t.bg,
        borderWidth: 1,
        borderColor: t.line,
        borderRadius: radius.xl,
        padding: 16,
        marginBottom: 14,
      }}
    >
      {icon ??
        (tone === "ok" ? (
          <CheckCircle2 size={19} color={t.ink} style={{ marginTop: 1 }} />
        ) : (
          <TriangleAlert size={19} color={t.ink} style={{ marginTop: 1 }} />
        ))}
      <View style={{ flex: 1 }}>
        {typeof children === "string" ? (
          <Text
            style={{
              fontFamily: fonts.medium,
              fontSize: Math.round(14 * scale),
              color: t.ink,
              lineHeight: Math.round(20 * scale),
            }}
          >
            {children}
          </Text>
        ) : (
          children
        )}
      </View>
    </View>
  );
}

export function EmptyState({
  icon,
  title,
  body,
  actionLabel,
  onAction,
}: {
  icon: LucideIcon;
  title: string;
  body: string;
  actionLabel?: string;
  onAction?: () => void;
}) {
  return (
    <View style={{ alignItems: "center", paddingVertical: 28, paddingHorizontal: 16 }}>
      <IconBadge icon={icon} size={64} tint={colors.brandTint} ink={colors.brand} />
      <Text
        style={{
          fontFamily: fonts.displayBold,
          fontSize: 17,
          color: colors.ink,
          marginTop: 16,
          textAlign: "center",
        }}
      >
        {title}
      </Text>
      <Text
        style={{
          fontFamily: fonts.body,
          fontSize: 14,
          color: colors.muted,
          lineHeight: 20,
          marginTop: 6,
          textAlign: "center",
        }}
      >
        {body}
      </Text>
      {!!actionLabel && (
        <View style={{ marginTop: 16, alignSelf: "stretch" }}>
          <Button label={actionLabel} onPress={onAction} />
        </View>
      )}
    </View>
  );
}

export function Disclaimer({ text }: { text: string }) {
  const { scale } = useTextSize();
  return (
    <View
      style={{
        flexDirection: "row",
        gap: 8,
        alignItems: "flex-start",
        marginTop: spacing.lg,
        marginBottom: spacing.xl,
        paddingHorizontal: 4,
      }}
    >
      <ShieldCheck size={15} color={colors.faint} style={{ marginTop: 1 }} />
      <Text
        style={{
          flex: 1,
          fontFamily: fonts.body,
          fontSize: Math.round(12 * scale),
          color: colors.faint,
          lineHeight: Math.round(17 * scale),
        }}
      >
        {text}
      </Text>
    </View>
  );
}

/* ---------------- Skeleton & progress ---------------- */

export function Skeleton({ style }: { style?: StyleProp<ViewStyle> }) {
  const opacity = useSharedValue(0.45);
  useEffect(() => {
    opacity.value = withRepeat(withTiming(1, { duration: 750 }), -1, true);
    return () => cancelAnimation(opacity);
  }, [opacity]);
  const anim = useAnimatedStyle(() => ({ opacity: opacity.value }));
  return (
    <Animated.View style={[{ backgroundColor: colors.track, borderRadius: 12 }, anim, style]} />
  );
}

export function ProgressBar({
  value,
  color = colors.brandBright,
}: {
  value: number;
  color?: string;
}) {
  const width = useSharedValue(0);
  useEffect(() => {
    width.value = withSpring(Math.min(1, Math.max(0, value)), { damping: 18, stiffness: 120 });
  }, [value, width]);
  const anim = useAnimatedStyle(() => ({ width: `${width.value * 100}%` as const }));
  return (
    <View
      style={{
        height: 8,
        borderRadius: 99,
        backgroundColor: "rgba(255,255,255,0.28)",
        overflow: "hidden",
      }}
    >
      <Animated.View style={[{ height: "100%", borderRadius: 99, backgroundColor: color }, anim]} />
    </View>
  );
}

export function initialsOf(name?: string | null, email?: string | null): string {
  const src = (name?.trim() || email?.split("@")[0] || "").trim();
  if (!src) return "M";
  // Split on whitespace AND punctuation (jane.doe / mary_jane are two names).
  const tokens = src
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
    .map((t) => t.replace(/^\d+/, ""))
    .filter(Boolean);
  // Short first tokens are word-like handles (qa-mob-…): use the token
  // itself; longer first tokens contribute their initial (jane.doe → JD).
  if (tokens.length >= 2 && tokens[0].length <= 2) {
    return (tokens[0] + tokens[1][0]).slice(0, 2).toUpperCase();
  }
  if (tokens.length >= 2) return (tokens[0][0] + tokens[1][0]).toUpperCase();
  // Single token (e.g. "wave2qa1798"): first two characters, digits included —
  // stripping digits first produced nonsense pairs like "WQ".
  return src.slice(0, 2).toUpperCase();
}
