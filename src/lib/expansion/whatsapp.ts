// P10 T10.1: default-OFF WhatsApp consent, opt-out, signature, and summary formatting helpers.
// Zero outbound network calls; analyte values stay redacted unless explicitly consented.
import { createHmac, timingSafeEqual } from "node:crypto";
import { aiDisclaimer } from "../disclaimers.ts";
import { assertExpansionEnabled } from "./flags.ts";

const OPT_OUT_WORDS = new Set([
  "stop",
  "unsubscribe",
  "cancel",
  "end",
  "quit",
  "optout",
  "रोकें",
  "बंद",
]);

export function isWhatsAppOptOutMessage(text: string): boolean {
  const normalized = text
    .trim()
    .toLowerCase()
    .replace(/[.!?,;:\s]+/g, " ")
    .trim();
  if (!normalized) return false;
  if (OPT_OUT_WORDS.has(normalized)) return true;
  if (normalized === "opt out" || normalized === "stop messages") return true;
  return false;
}

export function verifyWhatsAppSignature(input: {
  rawBody: string;
  signatureHeader: string | null | undefined;
  appSecret: string;
}): boolean {
  const { rawBody, signatureHeader, appSecret } = input;
  if (!signatureHeader || !appSecret) return false;
  const match = /^sha256=([a-f0-9]{64})$/i.exec(signatureHeader.trim());
  if (!match) return false;
  const expected = createHmac("sha256", appSecret).update(rawBody, "utf8").digest("hex");
  const actualBuf = Buffer.from(match[1].toLowerCase(), "hex");
  const expectedBuf = Buffer.from(expected, "hex");
  if (actualBuf.length !== expectedBuf.length) return false;
  return timingSafeEqual(actualBuf, expectedBuf);
}

export interface WhatsAppSummaryInput {
  readonly enabled?: boolean;
  readonly optedIn: boolean;
  readonly includeValues?: boolean;
  readonly reportLabel: string;
  readonly flaggedCount: number;
  readonly reportLink: string;
}

function assertSafeReportLink(raw: string): string {
  if (/[\r\n]/.test(raw)) throw new Error("WhatsApp reportLink must not contain newlines");
  const parsed = new URL(raw.trim());
  if (parsed.protocol !== "https:") {
    throw new Error("WhatsApp reportLink must use HTTPS");
  }
  return parsed.toString();
}

export function formatWhatsAppReportNotice(input: WhatsAppSummaryInput): string {
  assertExpansionEnabled("whatsapp", input.enabled ?? false);
  if (input.optedIn !== true) {
    throw new Error("WhatsApp delivery requires explicit user opt-in");
  }
  const safeLink = assertSafeReportLink(input.reportLink);
  const safeLabel =
    input.reportLabel
      .replace(/[\r\n<>]/g, " ")
      .trim()
      .slice(0, 80) || "Lab report";
  const count = Math.max(0, Math.trunc(input.flaggedCount));
  const lines = [
    `MediClarity update: "${safeLabel}" is ready to view.`,
    input.includeValues === true
      ? `Items marked outside the lab's printed range: ${count}.`
      : "Values are hidden in WhatsApp for your privacy. Open the secure link to review.",
    `Secure link: ${safeLink}`,
    'Reply "STOP" at any time to opt out of WhatsApp updates.',
    aiDisclaimer("api"),
  ];
  return lines.join("\n");
}
