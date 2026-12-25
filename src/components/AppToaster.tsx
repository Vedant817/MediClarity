"use client";

// Lazy Toaster mount (ADR-0028 addendum, 2026-12-25): the sonner lib
// chunk (~9.2KB gz) only matters after the first user-triggered toast,
// so the (app) layout loads it via next/dynamic instead of every
// signed-in route paying it in First Load. Toast calls made in the
// first moments after navigation queue inside sonner and render once
// this mounts (verified in the signed-in probe).
import dynamic from "next/dynamic";

const ToasterLazy = dynamic(() => import("@/components/ui/sonner").then((m) => m.Toaster), {
  ssr: false,
  loading: () => null,
});

export default function AppToaster() {
  return <ToasterLazy />;
}
