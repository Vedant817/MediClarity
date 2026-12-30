export const metadata = { title: "Offline | MediClarity" };
export default function OfflinePage() {
  return (
    <main className="flex min-h-[50vh] flex-1 items-center justify-center p-6">
      <div
        className="max-w-md rounded-md border border-brand-line bg-card p-6 text-center"
        role="status"
      >
        <h1 className="text-lg font-semibold">You are offline</h1>
        <p className="mt-2 text-sm text-brand-muted">
          MediClarity needs a connection to load your reports. Your uploaded files and results are
          safe on the server — reconnect and reload to continue. If an upload was in progress,
          re-selecting the same file after reconnecting resumes it from where it left off.
        </p>
      </div>
    </main>
  );
}
