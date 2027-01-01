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
// NOTE (2026-12-29 live QA-14): Clerk's `__session` JWT expires after 60s.
// Without ClerkProvider mounted in (app), nothing refreshes `__session` in the
// browser and every `fetch('/api/...')` call fails with 401 (`token-expired`)
// once a signed-in user sits on a dashboard page for >60 seconds.
// Keep ClerkProvider (telemetry off) scoped to (auth) and (app) so public
// marketing pages still ship zero ClerkJS while signed-in sessions stay alive.
// SessionIdentityProvider + profile snapshot cookie stay in place so initial
// SSR render still needs no Clerk Backend API call. The cookie is bound to
// its account (userIdHash, src/lib/profile-snapshot.ts): a mismatched
// snapshot makes getServerIdentity report it absent, so the refresher below
// re-mints it for the signed-in user instead of showing stale fields.
import type { ReactNode } from "react";
import { ClerkProvider } from "@clerk/nextjs";
import { requireUser, getServerIdentity } from "@/lib/page-auth";
import AppToaster from "@/components/AppToaster";
import PrivacyLock from "@/components/PrivacyLock";
import { SessionIdentityProvider, ProfileSnapshotRefresher } from "@/components/SessionIdentity";

export default async function AppLayout({ children }: { children: ReactNode }) {
  // Redirects to sign-in when there is no session, so a client page never even
  // mounts for an anonymous visitor.
  const { userId } = await requireUser("/dashboard");
  const identity = await getServerIdentity(userId);
  return (
    <ClerkProvider telemetry={false}>
      <SessionIdentityProvider identity={identity}>
        {children}
        <ProfileSnapshotRefresher needed={!identity.profileSnapshotPresent} />
        <AppToaster />
        <PrivacyLock />
      </SessionIdentityProvider>
    </ClerkProvider>
  );
}
