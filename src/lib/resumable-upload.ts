const sessions = "/api/uploads/sessions";
const validId = /^[0-9a-f]{24}$/i;
const interrupted = "Upload interrupted. Try again to resume from the last saved part.";

function abortError() {
  return new DOMException("Upload cancelled", "AbortError");
}

function throwIfAborted(signal?: AbortSignal) {
  if (signal?.aborted) throw abortError();
}

// Caller cancellation (user pressed Cancel) must win over the per-request
// timeout, so combine both signals instead of replacing the caller's.
// AbortSignal.any is unavailable in some browsers that do support
// AbortSignal.timeout; there, combining manually keeps BOTH the caller's
// abort and the deadline instead of silently dropping the timeout.
function withTimeout(signal: AbortSignal | undefined, ms: number) {
  const timeout = AbortSignal.timeout(ms);
  if (!signal) return timeout;
  if (typeof AbortSignal.any === "function") return AbortSignal.any([signal, timeout]);
  const controller = new AbortController();
  if (signal.aborted) {
    controller.abort(signal.reason);
    return controller.signal;
  }
  if (timeout.aborted) {
    controller.abort(timeout.reason);
    return controller.signal;
  }
  const onAbort = () => controller.abort(signal.aborted ? signal.reason : timeout.reason);
  signal.addEventListener("abort", onAbort, { once: true });
  timeout.addEventListener("abort", onAbort, { once: true });
  return controller.signal;
}

async function putChunk(url: string, body: Blob, signal?: AbortSignal) {
  for (let attempt = 0; attempt < 2; attempt++) {
    throwIfAborted(signal);
    let response: Response | undefined;
    try {
      response = await fetch(url, {
        method: "PUT",
        headers: { "content-type": "application/octet-stream" },
        body,
        signal: withTimeout(signal, 45000),
      });
    } catch {
      // A caller abort is terminal; a timeout/network failure falls
      // through to the single retry below.
      if (signal?.aborted) throw abortError();
    }
    if (response?.ok) return;
    if (response && ![408, 500, 502, 503, 504].includes(response.status)) break;
    if (attempt === 0) await new Promise((resolve) => setTimeout(resolve, 400));
  }
  throw new Error(interrupted);
}

// Resume only identical prepared bytes. A new crop of the same original must
// never inherit the first crop's chunks. No filename fallback in storage.
export async function uploadViaChunks(
  prepared: File,
  onProgress: (percent: number) => void,
  signal?: AbortSignal,
) {
  throwIfAborted(signal);
  if (prepared.size === 0) throw new Error("This file is empty. Choose a valid PDF or photo.");
  if (prepared.size > 15 * 1024 * 1024) throw new Error("Choose a file up to 15 MB.");
  let key: string;
  let hash: string;
  let id: string | null;
  try {
    const digest = await crypto.subtle.digest("SHA-256", await prepared.arrayBuffer());
    hash = Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
    key = "mediclarity-upload-session:v2:" + hash;
    id = localStorage.getItem(key);
    if (id && !validId.test(id)) id = null;
    if (typeof AbortSignal.timeout !== "function") return null;
  } catch {
    if (signal?.aborted) throw abortError();
    return null; // Direct multipart when browser capabilities are unavailable.
  }
  throwIfAborted(signal);

  try {
    let session;
    if (id) {
      const status = await fetch(`${sessions}/${id}`, { signal: withTimeout(signal, 15000) });
      if (status.ok) session = await status.json();
      else if (status.status === 404) localStorage.removeItem(key);
      else throw new Error(interrupted);
    }
    if (!session) {
      const created = await fetch(sessions, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          filename: prepared.name,
          mimeType: prepared.type,
          size: prepared.size,
          chunkSize: 1024 * 1024,
        }),
        signal: withTimeout(signal, 15000),
      });
      if (created.status === 401)
        throw new Error("Your session expired. Refresh the page and try again.");
      if (created.status === 429)
        throw new Error("Too many uploads in progress. Finish another upload or try again later.");
      if (!created.ok) throw new Error("Could not start your upload. Please try again.");
      session = await created.json();
      id = session.sessionId;
    }
    const { chunkSize, chunkCount } = session;
    if (
      !id ||
      !validId.test(id) ||
      session.sessionId !== id ||
      !Number.isInteger(chunkSize) ||
      chunkSize < 65536 ||
      chunkCount !== Math.ceil(prepared.size / chunkSize)
    )
      throw new Error(interrupted);
    try {
      localStorage.setItem(key, id);
    } catch {
      /* This tab can still finish. */
    }
    const received = new Set<number>(session.received ?? []);
    const progress = () => onProgress(Math.round((received.size / chunkCount) * 100));
    if (received.size) progress();
    for (let i = 0; i < chunkCount; i++) {
      if (received.has(i)) continue;
      throwIfAborted(signal);
      await putChunk(
        `${sessions}/${id}/chunks/${i}`,
        prepared.slice(i * chunkSize, (i + 1) * chunkSize),
        signal,
      );
      received.add(i);
      progress();
    }
    const complete = await fetch(`${sessions}/${id}`, {
      method: "POST",
      signal: withTimeout(signal, 45000),
    });
    if (!complete.ok) {
      if ([400, 413, 422].includes(complete.status)) {
        localStorage.removeItem(key);
        throw new Error("Check the file format and size, then select the report again.");
      }
      throw new Error(interrupted);
    }
    const assembled = await complete.json();
    const acknowledge = () => {
      try {
        if (localStorage.getItem(key) === id) localStorage.removeItem(key);
      } catch {
        /* Session expires server-side. */
      }
    };
    if (assembled.fileHash !== hash || assembled.size !== prepared.size) {
      acknowledge();
      throw new Error("The uploaded file did not match your selection. Please upload it again.");
    }
    // The ingest POST can be lost on a weak connection. Retain the key
    // until the caller has received a saved or duplicate response.
    return { id, acknowledge };
  } catch (error) {
    if (signal?.aborted || (error instanceof Error && error.name === "AbortError")) {
      // Explicit cancel: release the server session first (best-effort,
      // 5s timeout, caller's already-aborted signal must not be reused),
      // then drop the resume pointer so the next attempt for the same
      // bytes starts fresh. Without the release the incomplete session
      // would count against the 5-session cap until its 24h expiry.
      // Failures are ignored: an offline cancel still clears the local
      // pointer, and the orphaned server session expires on its own.
      // Genuine network failures below keep the pointer for resume.
      if (id && validId.test(id)) {
        try {
          await fetch(`${sessions}/${id}`, {
            method: "DELETE",
            signal: AbortSignal.timeout(5000),
          });
        } catch {
          /* Release is best-effort; local pointer is cleared below. */
        }
      }
      try {
        if (id && localStorage.getItem(key) === id) localStorage.removeItem(key);
      } catch {
        /* Storage unavailable — nothing to clear. */
      }
      throw abortError();
    }
    if (error instanceof Error && error.constructor === Error) throw error;
    throw new Error(interrupted);
  }
}
