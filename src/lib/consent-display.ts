// Pure display model for the settings consent switches (F-SU-60), extracted
// from the settings page so the row contract is property-testable without
// a renderer: every canonical kind renders exactly one row; essential
// processing is locked on; a missing record defaults non-essential kinds
// to granted ("on by default") with a withdraw hint; a present record
// shows its granted state and policy version.

export type ConsentDisplayEntry = { kind: string; version: string; granted: boolean };

export const CONSENT_LABELS: Record<string, { label: string; hint: string }> = {
  essential_processing: {
    label: "Essential processing",
    hint: "Account, uploads, reports and security logs needed to run MediClarity. Always on while your account exists.",
  },
  ai_processing: {
    label: "AI explanation",
    hint: "Sending report text to the configured AI provider (self-hosted by default) to explain your reports.",
  },
  analytics: {
    label: "Anonymous analytics",
    hint: "Usage events without health content, used to improve the product.",
  },
  marketing_email: {
    label: "Product email",
    hint: "Not yet used — we send no marketing email today. This switch is recorded for when we do.",
  },
};

export type ConsentRow = {
  kind: string;
  label: string;
  hint: string;
  checked: boolean;
  locked: boolean;
  /** Extra sentence appended to the hint (version note or default-on note). */
  suffix: string;
};

export function consentRows(entries: readonly ConsentDisplayEntry[]): ConsentRow[] {
  return Object.entries(CONSENT_LABELS).map(([kind, meta]) => {
    const entry = entries.find((c) => c.kind === kind);
    const locked = kind === "essential_processing";
    return {
      kind,
      label: meta.label,
      hint: meta.hint,
      checked: locked ? true : (entry?.granted ?? true),
      locked,
      suffix: entry
        ? ` Current policy version: ${entry.version}.`
        : locked
          ? ""
          : " Currently on by default — turn off to withdraw.",
    };
  });
}
