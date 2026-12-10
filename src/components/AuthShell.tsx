import type { ReactNode } from "react";
import Link from "next/link";
import { ScanLine } from "lucide-react";

/**
 * Shared shell for the sign-in and sign-up pages: a brand panel on wide
 * screens and the Clerk widget on a warm card. No Clerk import here, so it
 * stays a plain component the auth pages can use.
 */
export default function AuthShell({ title, children }: { title: string; children: ReactNode }) {
  return (
    <main className="grid min-h-svh bg-brand-paper lg:grid-cols-[1.05fr_1fr]">
      <section className="hidden flex-col justify-between bg-brand-pine p-10 text-brand-cream lg:flex">
        <Link href="/" className="flex items-center gap-2 font-semibold tracking-tight">
          <span className="grid size-8 place-items-center rounded-full bg-brand-teal text-brand-cream">
            <ScanLine className="size-4" aria-hidden="true" />
          </span>
          MediClarity
        </Link>
        <div className="max-w-md">
          <p className="font-mono text-xs font-semibold uppercase tracking-[0.2em] text-brand-mint">
            For the tests you repeat
          </p>
          <h1 className="mt-4 text-4xl font-semibold leading-tight tracking-tight">
            Understand your lab report. Track it over time.
          </h1>
          <p className="mt-4 leading-7 text-brand-mint">
            Structured results, trends across retests, and a clean summary you can share with your
            doctor.
          </p>
        </div>
        <p className="text-xs text-brand-mint">
          For information only, not medical advice or diagnosis.
        </p>
      </section>

      <section className="flex flex-col items-center justify-center gap-6 p-6">
        <div className="flex items-center gap-2 font-semibold tracking-tight text-brand-pine lg:hidden">
          <span className="grid size-8 place-items-center rounded-full bg-brand-teal text-brand-cream">
            <ScanLine className="size-4" aria-hidden="true" />
          </span>
          MediClarity
        </div>
        <div className="w-full max-w-md rounded-2xl border border-brand-line bg-brand-surface p-6 shadow-sm">
          <h2 className="mb-4 text-xl font-semibold text-brand-pine">{title}</h2>
          {children}
        </div>
        <p className="max-w-md text-center text-xs text-brand-muted">
          By continuing you agree to the{" "}
          <Link href="/terms" className="underline">
            terms
          </Link>{" "}
          and{" "}
          <Link href="/privacy" className="underline">
            privacy policy
          </Link>
          .
        </p>
      </section>
    </main>
  );
}
