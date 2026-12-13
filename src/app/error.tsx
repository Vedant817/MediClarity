"use client";

// Route error boundary (Goal 6/7 reliability): human-readable failure
// with one-tap retry — never a blank screen or a raw stack trace.
export default function ErrorPage({
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <main className="flex min-h-[50vh] flex-1 items-center justify-center p-6">
      <div
        className="max-w-md rounded-md border border-brand-line bg-card p-6 text-center"
        role="alert"
      >
        <h1 className="text-lg font-semibold">Something went wrong</h1>
        <p className="mt-2 text-sm text-brand-muted">
          We couldn&apos;t load this page. Please try again — if it keeps happening, reload the page
          or check your connection.
        </p>
        <button
          type="button"
          onClick={reset}
          className="mt-4 rounded bg-brand-teal px-4 py-2 text-sm font-semibold text-white hover:bg-brand-teal-deep"
        >
          Try again
        </button>
      </div>
    </main>
  );
}
