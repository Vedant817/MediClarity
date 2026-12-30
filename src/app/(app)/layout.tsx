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
//
// ADR-0028: no ClerkProvider here anymore. Identity for display comes
// from the server session (requireUser) + the profile snapshot cookie
// (getServerIdentity), handed to client pages via SessionIdentityProvider
// — signed-in pages no longer download ClerkJS (~212KB measured).
// ClerkProvider remains scoped to (auth) layouts, where the sign-in UI
// itself needs it. Public pages never had it.
import type { ReactNode } from "react";
import { requireUser, getServerIdentity } from "@/lib/page-auth";
import AppToaster from "@/components/AppToaster";
import { SessionIdentityProvider, ProfileSnapshotRefresher } from "@/components/SessionIdentity";

export default async function AppLayout({ children }: { children: ReactNode }) {
  // Redirects to sign-in when there is no session, so a client page never even
  // mounts for an anonymous visitor.
  const { userId } = await requireUser("/dashboard");
  const identity = await getServerIdentity(userId);
  return (
    <SessionIdentityProvider identity={identity}>
      {children}
      <ProfileSnapshotRefresher needed={!identity.profileSnapshotPresent} />
      <AppToaster />
    </SessionIdentityProvider>
  );
}
