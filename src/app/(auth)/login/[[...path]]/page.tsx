"use client";
import React, { Suspense, useEffect } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { SignIn, useUser } from "@clerk/nextjs";
import { safeRedirectTarget } from "@/lib/redirect";
import AuthShell from "@/components/AuthShell";
import ClerkStallWatchdog from "@/components/ClerkStallWatchdog";

const LoginForm = () => {
  const { isSignedIn, user, isLoaded } = useUser();
  const router = useRouter();
  const searchParams = useSearchParams();
  const redirectUrl = safeRedirectTarget(searchParams.get("redirect_url"));

  useEffect(() => {
    if (isSignedIn && isLoaded) {
      router.push(redirectUrl);
    }
  }, [isSignedIn, isLoaded, user, router, redirectUrl]);

  if (!isLoaded) {
    return (
      <AuthShell title="Welcome back">
        <p className="text-sm text-brand-muted">Loading…</p>
      </AuthShell>
    );
  }

  return (
    <AuthShell title="Welcome back">
      <ClerkStallWatchdog renderClerk={() => <SignIn fallbackRedirectUrl={redirectUrl} />} />
    </AuthShell>
  );
};

const Login = () => (
  <Suspense
    fallback={
      <AuthShell title="Welcome back">
        <p className="text-sm text-brand-muted">Loading…</p>
      </AuthShell>
    }
  >
    <LoginForm />
  </Suspense>
);

export default Login;
