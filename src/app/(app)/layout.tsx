// T0.13 — authorisation for the whole signed-in area.
//
// WHY A LAYOUT
// 13 of the 14 pages under (app)/dashboard are `"use client"` components: they
// cannot call a server-side auth helper. That is why Clerk's middleware was the
// only thing standing between an anonymous visitor and the dashboard, and why
// disabling it opened every one of them.
//
// A server layout wraps the entire subtree in one call, so the guard covers the
// client pages too, and adding a new dashboard page cannot forget it. The
// middleware stays as the outer layer; neither is trusted alone.
//
// The layout is a Server Component (no "use client"), which is what makes the
// server-side session available here at all.
import type { ReactNode } from "react";
import { ClerkProvider } from "@clerk/nextjs";
import { requireUser } from "@/lib/page-auth";
import { Toaster } from "@/components/ui/sonner";
import FirstNameCookie from "@/components/FirstNameCookie";

export default async function AppLayout({ children }: { children: ReactNode }) {
  // Redirects to sign-in when there is no session, so a client page never even
  // mounts for an anonymous visitor.
  await requireUser("/dashboard");
  // The provider is scoped here (and to (auth)) instead of the root layout:
  // public pages do not pay for Clerk's client bundle.
  return (
    <ClerkProvider>
      {children}
      <FirstNameCookie />
      <Toaster />
    </ClerkProvider>
  );
}
