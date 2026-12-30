// Pure decision behind service-worker registration timing (F-SU-57):
// registering only inside a window "load" listener races hydration — if
// the script executes after load already fired, registration never
// happens. Register immediately when the document is already complete;
// otherwise wait for load. Anything else (loading/interactive/unknown)
// defers to the load listener.
export function shouldRegisterServiceWorkerNow(readyState: string): boolean {
  return readyState === "complete";
}
