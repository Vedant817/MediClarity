// T0.9 — test-only Clerk stand-in.
//
// The route handlers import `auth()` from `@clerk/nextjs/server`. Identity must
// come from the server session and nowhere else (playbook §1 N6), so the test
// harness controls *what the server believes* rather than what a request claims.
//
// tests/integration/alias-resolver.mjs redirects `@clerk/nextjs/server` here. Nothing in
// `src/` may import this stub: src/lib/env.test.mjs asserts that.
const session = {
  /** When null, `auth()` behaves like an anonymous request. */
  current: null,
};

export function setSession(userId) {
  session.current = userId ? { userId, orgId: null } : null;
}

/**
 * Mirrors Clerk's shape for an unauthenticated request: the promise resolves
 * with a null `userId` rather than throwing. The app's handlers rely on that —
 * they destructure `userId` and branch on it — so a stub that threw here would
 * test a code path the product never has.
 */
export async function auth() {
  return session.current ?? { userId: null, orgId: null };
}

export async function currentUser() {
  return session.current;
}

export const clerkDeletedUsers = [];

export const clerkClient = {
  users: {
    getUser: async () => ({ id: session.current?.userId }),
    deleteUser: async (userId) => {
      clerkDeletedUsers.push(userId);
      return {};
    },
  },
};
