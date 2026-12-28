// P6: Clerk's client provider lives only where Clerk is used.
//
// The root layout used to wrap every page, including the public marketing
// pages, in ClerkProvider. That ships ~209 kB of Clerk JS to a visitor who
// never signs in. Only the dashboard and the login/signup pages use Clerk's
// client hooks, so the provider is scoped to those two route groups here and
// in (auth)/layout.tsx. Server-side `auth()` is unaffected: it comes from
// middleware, not from this provider.
import type { ReactNode } from "react";
import { ClerkProvider } from "@clerk/nextjs";

export default function AuthGroupLayout({ children }: { children: ReactNode }) {
  return <ClerkProvider telemetry={false}>{children}</ClerkProvider>;
}
