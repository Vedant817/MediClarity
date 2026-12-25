"use client";

// Display-name cookie for server-rendered greetings: the dashboard RSC
// reads mc_first_name instead of calling Clerk's Backend API
// (currentUser(), measured ~348ms median) on the render critical path.
// Identity is NEVER derived from this cookie — it is a cosmetic
// first-name cache written from the already-loaded ClerkJS session;
// auth() remains the only identity source server-side.
import { useEffect } from "react";
import { useUser } from "@clerk/nextjs";

export default function FirstNameCookie() {
  const { user } = useUser();
  const firstName = user?.firstName ?? "";
  useEffect(() => {
    if (!firstName) return;
    const value = encodeURIComponent(firstName.slice(0, 40));
    const secure = window.location.protocol === "https:" ? "; secure" : "";
    document.cookie = `mc_first_name=${value}; path=/; max-age=2592000; samesite=lax${secure}`;
  }, [firstName]);
  return null;
}
