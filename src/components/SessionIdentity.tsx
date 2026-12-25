"use client";

// Server-derived identity for signed-in surfaces (ADR-0028): replaces
// ClerkProvider/useUser/useAuth inside (app) so signed-in pages no
// longer download ClerkJS (~212KB transfer measured). Values are
// resolved server-side in the (app) layout (auth() userId + profile
// snapshot cookie; see src/lib/page-auth.ts getServerIdentity) and
// handed down as serializable props. The hook mirrors the Clerk
// shapes existing pages consume ({ user, userId, isLoaded,
// isSignedIn }) to keep the migration mechanical. Identity for
// authorisation always comes from server auth(); this context is
// display data only.
import { createContext, useContext, useEffect, useRef } from "react";
import type { ReactNode } from "react";
import { useRouter } from "next/navigation";
import type { ServerIdentity } from "@/lib/page-auth";

export type ClientIdentityUser = {
  id: string;
  firstName: string | null;
  fullName: string | null;
  imageUrl: string | null;
  primaryEmailAddress: { emailAddress: string } | null;
  primaryPhoneNumber: { phoneNumber: string } | null;
  createdAt: string | null;
};

export type SessionIdentityValue = {
  user: ClientIdentityUser | null;
  userId: string | null;
  isLoaded: boolean;
  isSignedIn: boolean;
};

const SessionIdentityContext = createContext<SessionIdentityValue>({
  user: null,
  userId: null,
  isLoaded: true,
  isSignedIn: false,
});

export function SessionIdentityProvider({
  identity,
  children,
}: {
  identity: ServerIdentity;
  children: ReactNode;
}) {
  const user: ClientIdentityUser = {
    id: identity.userId,
    firstName: identity.firstName,
    fullName: identity.fullName,
    imageUrl: identity.imageUrl,
    primaryEmailAddress: identity.primaryEmail ? { emailAddress: identity.primaryEmail } : null,
    primaryPhoneNumber: identity.primaryPhone ? { phoneNumber: identity.primaryPhone } : null,
    createdAt: identity.createdAt,
  };
  const value: SessionIdentityValue = {
    user,
    userId: identity.userId,
    isLoaded: true,
    isSignedIn: true,
  };
  return (
    <SessionIdentityContext.Provider value={value}>{children}</SessionIdentityContext.Provider>
  );
}

export function useSessionIdentity(): SessionIdentityValue {
  return useContext(SessionIdentityContext);
}

/**
 * When the profile snapshot cookie is missing, refresh it once via
 * POST /api/account/profile-snapshot (server-side Clerk read, ~350ms
 * but off the render path) and re-render server components with the
 * snapshot populated. Fires at most once per mount; failures leave
 * the null display fields as-is.
 */
export function ProfileSnapshotRefresher({ needed }: { needed: boolean }) {
  const router = useRouter();
  const started = useRef(false);
  useEffect(() => {
    if (!needed || started.current) return;
    started.current = true;
    void fetch("/api/account/profile-snapshot", { method: "POST" })
      .then((res) => {
        if (res.ok) router.refresh();
      })
      .catch(() => {});
  }, [needed, router]);
  return null;
}
