"use client";

import * as React from "react";
import { ThemeProvider as NextThemesProvider } from "next-themes";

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

export function ThemeProvider({
  children,
  ...props
}: React.ComponentProps<typeof NextThemesProvider>) {
  React.useEffect(() => {
    try {
      applyTextSizePreference(localStorage.getItem(TEXT_SIZE_STORAGE_KEY));
    } catch {}
  }, []);
  return <NextThemesProvider {...props}>{children}</NextThemesProvider>;
}
