"use client";

// Lang toggle for public pages (Goal 7/7 Hindi slice): persists the
// choice in localStorage; HeroCopy/SampleCopy listen via the custom
// event so server-rendered siblings stay untouched.
import { useEffect, useState } from "react";

export const LANG_STORAGE_KEY = "mediclarity-lang";
export const LANG_EVENT = "mediclarity-lang-change";

export function useHindi(): boolean {
  const [hindi, setHindi] = useState(false);
  useEffect(() => {
    try {
      setHindi(localStorage.getItem(LANG_STORAGE_KEY) === "hi");
    } catch {
      setHindi(false);
    }
    const onChange = () => {
      try {
        setHindi(localStorage.getItem(LANG_STORAGE_KEY) === "hi");
      } catch {
        setHindi(false);
      }
    };
    window.addEventListener(LANG_EVENT, onChange);
    return () => window.removeEventListener(LANG_EVENT, onChange);
  }, []);
  return hindi;
}

export default function LanguageToggle() {
  const hindi = useHindi();
  return (
    <button
      type="button"
      // F-SU-185: the Devanagari label glyphs otherwise trigger the
      // 120KB Noto subset download on every English landing load via
      // unicode-range. The 5-glyph label renders fine in the OS
      // Devanagari fallback; hero copy still uses Noto when Hindi
      // is active.
      style={{ fontFamily: '"Geist", ui-sans-serif, system-ui, sans-serif' }}
      onClick={() => {
        const next = hindi ? "en" : "hi";
        try {
          localStorage.setItem(LANG_STORAGE_KEY, next);
        } catch {
          // storage unavailable: toggle still flips via event below with
          // in-memory fallback state not persisted.
        }
        window.dispatchEvent(new Event(LANG_EVENT));
        // Re-read after write (event fires before/after consistently).
        requestAnimationFrame(() => window.dispatchEvent(new Event(LANG_EVENT)));
      }}
      aria-pressed={hindi}
      className="rounded border border-brand-pine/30 px-3 py-1.5 text-sm font-medium hover:border-brand-teal"
    >
      {hindi ? "English" : "हिंदी"}
    </button>
  );
}
