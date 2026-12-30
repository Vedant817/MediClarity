// Dialog-visible paywall feedback (F-SU-54): the paywall CARD renders at
// page top, behind the open report dialog, so a paywall triggered from
// inside the dialog must ALSO set the in-dialog error — otherwise the
// click appears to do nothing. Every gated action therefore resolves its
// feedback through this single pairing: { paywall card, in-dialog message }.

export type PaywallFeature = "share" | "packet";

export const PAYWALL_DIALOG_MESSAGES: Record<PaywallFeature, string> = {
  share: "Sharing requires Pro. Upgrade to create expiring share links.",
  packet:
    "Doctor packets are part of Pro for records with more than one report. Upgrade to unlock.",
};

export function paywallDialogFeedback(feature: PaywallFeature): {
  paywall: PaywallFeature;
  actionError: string;
} {
  return { paywall: feature, actionError: PAYWALL_DIALOG_MESSAGES[feature] };
}
