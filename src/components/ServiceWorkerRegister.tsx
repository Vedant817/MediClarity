"use client";

import { useEffect } from "react";
import { shouldRegisterServiceWorkerNow } from "@/lib/sw-registration";

/**
 * Registers /sw.js once per mount (production only — the layout gates
 * rendering). Registration failures are swallowed by design: the app must
 * work identically without a service worker.
 */
export function ServiceWorkerRegister() {
  useEffect(() => {
    if (!("serviceWorker" in navigator)) return;
    const register = () => {
      navigator.serviceWorker.register("/sw.js").catch(() => {});
    };
    if (shouldRegisterServiceWorkerNow(document.readyState)) {
      register();
      return;
    }
    window.addEventListener("load", register, { once: true });
    return () => window.removeEventListener("load", register);
  }, []);
  return null;
}
