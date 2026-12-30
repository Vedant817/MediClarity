"use client";

import * as React from "react";

export const TEXT_SIZE_STORAGE_KEY = "mediclarity-text-size";
export const THEME_STORAGE_KEY = "mediclarity-theme";

export type ThemeMode = "light" | "dark" | "system";

/** Resolve a stored/system preference to the concrete dark-on/off state. */
export function resolveDarkMode(mode: ThemeMode | null | undefined): boolean {
  if (mode === "dark") return true;
  if (mode === "light") return false;
  try {
    return window.matchMedia("(prefers-color-scheme: dark)").matches;
  } catch {
    return false;
  }
}

/** Apply + persist the theme preference (device-local, like text size). */
export function applyThemePreference(mode: ThemeMode) {
  document.documentElement.classList.toggle("dark", resolveDarkMode(mode));
  try {
    localStorage.setItem(THEME_STORAGE_KEY, mode);
  } catch {}
}

export function readThemePreference(): ThemeMode {
  try {
    const v = localStorage.getItem(THEME_STORAGE_KEY);
    return v === "dark" || v === "light" ? v : "system";
  } catch {
    return "system";
  }
}

/** Apply the persisted large-text preference to <html> (Suite 9). */
export function applyTextSizePreference(value: string | null | undefined) {
  const root = document.documentElement;
  if (value === "large") {
    root.dataset.textSize = "large";
    try {
      localStorage.setItem(TEXT_SIZE_STORAGE_KEY, "large");
    } catch {}
  } else {
    delete root.dataset.textSize;
    try {
      localStorage.setItem(TEXT_SIZE_STORAGE_KEY, "standard");
    } catch {}
  }
}

/**
 * App theme shell: applies persisted text-size + theme preferences on
 * mount. The pre-paint `.dark` class is set by the inline init script in
 * the root layout (same pattern as text-size), so this effect only
 * reconciles after hydration and follows OS changes in system mode.
 */
export function ThemeProvider({ children }: { children: React.ReactNode }) {
  React.useEffect(() => {
    try {
      applyTextSizePreference(localStorage.getItem(TEXT_SIZE_STORAGE_KEY));
      applyThemePreference(readThemePreference());
    } catch {}
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const onOsChange = () => {
      if (readThemePreference() === "system") applyThemePreference("system");
    };
    mq.addEventListener("change", onOsChange);
    return () => mq.removeEventListener("change", onOsChange);
  }, []);
  return <>{children}</>;
}
