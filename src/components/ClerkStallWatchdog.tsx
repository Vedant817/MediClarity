"use client";
import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";

/**
 * Watchdog around a Clerk prebuilt component (<SignUp/> / <SignIn/>).
 *
 * Clerk's bot-protection (Turnstile) runs inside the prebuilt widget and
 * surfaces no loading/error callback to React. When it hangs (expired
 * widget, PAT 401, ad-blocker/VPN interference) the submit button spins
 * forever with no feedback. This wrapper observes the rendered DOM: only
 * after a submit attempt has kept the widget in a loading state for a
 * continuous 20s does it show a "taking longer than usual" message with a
 * Retry button that remounts the Clerk component. It never fires on the
 * normal fast path (no submit attempt, or loading clears, resets it), and
 * it never fakes success — the Clerk widget stays mounted and usable until
 * the user explicitly retries. A submit that ends with no Clerk error, no
 * field change and no navigation died on the network (ClerkJS reports
 * nothing for a rejected fetch): after a short grace window the wrapper
 * says so instead of leaving the user clicking into a void.
 */
const STALL_AFTER_MS = 20_000;
const POLL_MS = 500;

function isClerkLoading(root: HTMLElement): boolean {
  if (root.querySelector('[aria-busy="true"], [data-loading="true"], [role="progressbar"]')) {
    return true;
  }
  for (const button of root.querySelectorAll("button")) {
    const isPrimarySubmit =
      button.type === "submit" ||
      button.getAttribute("data-localization-key") === "formButtonPrimary" ||
      button.className.includes("formButtonPrimary");
    if (isPrimarySubmit && (button.disabled || button.getAttribute("aria-disabled") === "true")) {
      return true;
    }
    if (button.disabled && button.querySelector('[class*="spinner" i], .animate-spin')) {
      return true;
    }
  }
  if (root.querySelector('[class*="spinner" i], [class*="Spinner"], .animate-spin')) {
    return true;
  }
  // Clerk's spinner is a rotating SVG whose class may carry no "spin" hint.
  for (const svg of root.querySelectorAll("svg")) {
    const animation = getComputedStyle(svg).animationName;
    if (animation && /spin|rotate|load/i.test(animation)) {
      return true;
    }
  }
  return false;
}

function hasFormContent(root: HTMLElement): boolean {
  return root.querySelector("input:not([type='hidden'])") !== null;
}

/**
 * Field identity (names/ids only, never values): a completed step changes
 * the set of fields, a silently-failed submit leaves it identical.
 */
function formSignature(root: HTMLElement): string {
  return Array.from(root.querySelectorAll("input, select, textarea"))
    .map((el) => {
      const field = el as HTMLInputElement;
      return field.name || field.id || el.tagName;
    })
    .join("|");
}

function hasClerkError(root: HTMLElement): boolean {
  return (
    root.querySelector('[class*="errorText" i], [class*="formFieldError" i], [role="alert"]') !==
    null
  );
}

function isPrimarySubmitButton(button: HTMLElement): boolean {
  return (
    button.tagName === "BUTTON" &&
    ((button as HTMLButtonElement).type === "submit" ||
      button.getAttribute("data-localization-key") === "formButtonPrimary" ||
      button.className.includes("formButtonPrimary"))
  );
}

export default function ClerkStallWatchdog({ renderClerk }: { renderClerk: () => ReactNode }) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [attempt, setAttempt] = useState(0);
  const [stalled, setStalled] = useState(false);
  // A submit that ends with no Clerk error, no step change and no redirect
  // almost certainly died on the network (ClerkJS surfaces nothing for a
  // rejected fetch). Shown once per attempt; cleared on the next attempt
  // or as soon as Clerk renders a real error.
  const [networkHint, setNetworkHint] = useState(false);
  const stalledRef = useRef(false);
  const mountedAtRef = useRef(0);
  const mountReadyRef = useRef(false);
  const submitSeenRef = useRef(false);
  const submitAtRef = useRef(0);
  const sawLoadingRef = useRef(false);
  const loadingSinceRef = useRef<number | null>(null);
  const hintEligibleRef = useRef(false);
  const attemptEndedAtRef = useRef<number | null>(null);
  const hintCheckedRef = useRef(true);
  const submitPathRef = useRef("");
  const submitSignatureRef = useRef("");

  const setStalledValue = (value: boolean) => {
    if (stalledRef.current !== value) {
      stalledRef.current = value;
      setStalled(value);
    }
  };

  useEffect(() => {
    mountedAtRef.current = Date.now();
    mountReadyRef.current = false;
    submitSeenRef.current = false;
    sawLoadingRef.current = false;
    loadingSinceRef.current = null;

    const poll = window.setInterval(() => {
      const root = containerRef.current;
      if (!root) return;
      const now = Date.now();

      if (!mountReadyRef.current && hasFormContent(root)) {
        mountReadyRef.current = true;
        // The widget finally rendered: any never-rendered stall is stale.
        setStalledValue(false);
      }

      if (submitSeenRef.current && isClerkLoading(root)) {
        sawLoadingRef.current = true;
        loadingSinceRef.current ??= now;
        if (now - loadingSinceRef.current >= STALL_AFTER_MS) {
          setStalledValue(true);
        }
      } else {
        loadingSinceRef.current = null;
        // Not loading and the widget is up: no stall alert may linger
        // (attempt over, step advanced, or widget arrived late).
        if (mountReadyRef.current) {
          setStalledValue(false);
        }
        if (sawLoadingRef.current) {
          // Loading cleared (error shown, next step, or redirect in flight):
          // the attempt is over, so reset without showing the message again.
          sawLoadingRef.current = false;
          submitSeenRef.current = false;
          attemptEndedAtRef.current ??= now;
        } else if (submitSeenRef.current && now - submitAtRef.current > 2_000) {
          // Attempt never entered a visible loading state (e.g. a password
          // visibility toggle): forget it rather than ever stalling on it.
          // A primary-submit attempt that also never showed loading (fetch
          // died before Clerk could paint its spinner) still ends here and
          // becomes eligible for the silent-failure hint below.
          submitSeenRef.current = false;
          attemptEndedAtRef.current ??= now;
        }
      }

      // Silent-failure hint: the attempt ended, nothing is loading, Clerk
      // shows no error, the page did not navigate, and the form fields are
      // exactly what they were at submit — the request died invisibly.
      if (hasClerkError(root)) {
        setNetworkHint(false);
      } else if (
        attemptEndedAtRef.current !== null &&
        !hintCheckedRef.current &&
        now - attemptEndedAtRef.current >= 1_500
      ) {
        hintCheckedRef.current = true;
        attemptEndedAtRef.current = null;
        if (
          hintEligibleRef.current &&
          mountReadyRef.current &&
          window.location.pathname === submitPathRef.current &&
          formSignature(root) === submitSignatureRef.current
        ) {
          setNetworkHint(true);
        }
      }

      // Widget itself never finished rendering (e.g. its JS failed to load).
      if (!mountReadyRef.current && now - mountedAtRef.current >= STALL_AFTER_MS) {
        setStalledValue(true);
      }
    }, POLL_MS);

    return () => window.clearInterval(poll);
  }, [attempt]);

  const noteSubmitAttempt = (hintEligible: boolean) => {
    submitSeenRef.current = true;
    submitAtRef.current = Date.now();
    sawLoadingRef.current = false;
    loadingSinceRef.current = null;
    hintEligibleRef.current = hintEligible;
    attemptEndedAtRef.current = null;
    hintCheckedRef.current = false;
    submitPathRef.current = window.location.pathname;
    const root = containerRef.current;
    submitSignatureRef.current = root ? formSignature(root) : "";
    setStalledValue(false);
    setNetworkHint(false);
  };

  const retry = () => {
    setStalledValue(false);
    setNetworkHint(false);
    submitSeenRef.current = false;
    sawLoadingRef.current = false;
    loadingSinceRef.current = null;
    attemptEndedAtRef.current = null;
    hintCheckedRef.current = true;
    hintEligibleRef.current = false;
    mountReadyRef.current = false;
    setAttempt((value) => value + 1);
  };

  return (
    <div>
      <div
        key={attempt}
        ref={containerRef}
        onSubmitCapture={() => noteSubmitAttempt(true)}
        onClickCapture={(event) => {
          // Fallback for primary buttons Clerk handles without a form submit.
          // Non-primary buttons (visibility toggles etc.) still count as an
          // attempt for stall purposes but never for the silent-failure hint.
          const button = (event.target as HTMLElement).closest("button");
          if (button) {
            noteSubmitAttempt(isPrimarySubmitButton(button));
          }
        }}
      >
        {renderClerk()}
      </div>
      {stalled && (
        <div
          role="alert"
          className="mt-4 w-full rounded-lg border border-amber-300 bg-amber-50 p-4 text-left text-sm text-amber-900"
        >
          <p>
            Verification is taking longer than usual. Check your connection, VPN or ad-blocker, then
            try again.
          </p>
          <button
            type="button"
            onClick={retry}
            className="mt-3 rounded-md bg-brand-pine px-4 py-2 font-medium text-brand-cream hover:opacity-90"
          >
            Retry
          </button>
        </div>
      )}
      {networkHint && !stalled && (
        <div
          role="alert"
          className="mt-4 w-full rounded-lg border border-amber-300 bg-amber-50 p-4 text-left text-sm text-amber-900"
        >
          <p>
            That didn’t go through, and verification showed no error — this usually means the
            connection dropped or a VPN/ad-blocker blocked it. Check your connection and try again.
          </p>
        </div>
      )}
    </div>
  );
}
