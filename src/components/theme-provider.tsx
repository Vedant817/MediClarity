"use client";

import * as React from "react";

export const TEXT_SIZE_STORAGE_KEY = "mediclarity-text-size";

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
 * App theme shell. The product is forced-light (no theme toggle exists
 * anywhere; the previous next-themes wiring used defaultTheme="light"
 * with enableSystem={false}), so this no longer wraps next-themes —
 * it only applies the persisted large-text preference on mount. The
 * `dark:` Tailwind variant keys off a `.dark` class that is never set,
 * exactly as before. Removing next-themes took it out of the root
 * layout chunk on every route (shared-floor audit, 2026-12-25).
 */
export function ThemeProvider({ children }: { children: React.ReactNode }) {
  React.useEffect(() => {
    try {
      applyTextSizePreference(localStorage.getItem(TEXT_SIZE_STORAGE_KEY));
    } catch {}
  }, []);
  return <>{children}</>;
}
