import { serverEnv, clientEnv } from "./env.ts";

/** The app's public base URL, no trailing slash. */
export function getAppUrl(): string {
  const configuredUrl = clientEnv.NEXT_PUBLIC_APP_URL;
  if (configuredUrl) return configuredUrl.replace(/\/$/, "");
  if (serverEnv.NODE_ENV === "production") {
    throw new Error("NEXT_PUBLIC_APP_URL is not configured");
  }
  return "http://localhost:3000";
}
