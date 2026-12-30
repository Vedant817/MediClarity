"use client";
import React, { Suspense, useEffect } from "react";
import { SignUp, useUser } from "@clerk/nextjs";
import { useRouter, useSearchParams } from "next/navigation";
import { safeRedirectTarget } from "@/lib/redirect";
import AuthShell from "@/components/AuthShell";
import ClerkStallWatchdog from "@/components/ClerkStallWatchdog";

const RegisterForm = () => {
  const { isSignedIn, user, isLoaded } = useUser();
  const router = useRouter();
  const searchParams = useSearchParams();
  const redirectUrl = safeRedirectTarget(searchParams.get("redirect_url"));

  useEffect(() => {
    if (isSignedIn && isLoaded) {
      router.replace(redirectUrl);
    }
  }, [isSignedIn, isLoaded, user, router, redirectUrl]);

  if (!isLoaded) {
    return (
      <AuthShell title="Create your account">
        <p className="text-sm text-brand-muted">Loading…</p>
      </AuthShell>
    );
  }

  return (
    <AuthShell title="Create your account">
      <ClerkStallWatchdog renderClerk={() => <SignUp fallbackRedirectUrl={redirectUrl} />} />
    </AuthShell>
  );
};

const Register = () => (
  <Suspense
    fallback={
      <AuthShell title="Create your account">
        <p className="text-sm text-brand-muted">Loading…</p>
      </AuthShell>
    }
  >
    <RegisterForm />
  </Suspense>
);

export default Register;
