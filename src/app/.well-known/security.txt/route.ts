// P11 T11.6: RFC 9116 security.txt endpoint (no user data, public read).
import { clientEnv } from "@/lib/env";

export async function GET() {
  const supportEmail = clientEnv.NEXT_PUBLIC_SUPPORT_EMAIL?.trim();
  const baseUrl = clientEnv.NEXT_PUBLIC_APP_URL?.trim().replace(/\/+$/, "") || "";
  const contactLine = supportEmail
    ? `Contact: mailto:${supportEmail}`
    : baseUrl
      ? `Contact: ${baseUrl}/contact`
      : "Contact: https://github.com/Vedant817/MediClarity/security/advisories";
  const expires = new Date(Date.now() + 365 * 24 * 60 * 60 * 1000).toISOString();
  const body = [
    contactLine,
    `Expires: ${expires}`,
    "Preferred-Languages: en, hi",
    ...(baseUrl ? [`Policy: ${baseUrl}/trust`] : []),
  ].join("\n");

  return new Response(`${body}\n`, {
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "public, max-age=3600",
    },
  });
}
