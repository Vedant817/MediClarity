const sessions = "/api/uploads/sessions";
const validId = /^[0-9a-f]{24}$/i;
const interrupted = "Upload interrupted. Try again to resume from the last saved part.";

async function putChunk(url: string, body: Blob) {
  for (let attempt = 0; attempt < 2; attempt++) {
    let response: Response | undefined;
    try {
      response = await fetch(url, {
        method: "PUT",
        headers: { "content-type": "application/octet-stream" },
        body,
        signal: AbortSignal.timeout(45000),
      });
    } catch (error) {
      if (error instanceof Error && error.name === "AbortError") throw error;
    }
    if (response?.ok) return;
    if (response && ![408, 500, 502, 503, 504].includes(response.status)) break;
    if (attempt === 0) await new Promise((resolve) => setTimeout(resolve, 400));
  }
  throw new Error(interrupted);
}

// Resume only identical prepared bytes. A new crop of the same original must
// never inherit the first crop's chunks. No filename fallback in storage.
export async function uploadViaChunks(prepared: File, onProgress: (percent: number) => void) {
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
    return null; // Direct multipart when browser capabilities are unavailable.
  }

  try {
    let session;
    if (id) {
      const status = await fetch(`${sessions}/${id}`, { signal: AbortSignal.timeout(15000) });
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
        signal: AbortSignal.timeout(15000),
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
      await putChunk(
        `${sessions}/${id}/chunks/${i}`,
        prepared.slice(i * chunkSize, (i + 1) * chunkSize),
      );
      received.add(i);
      progress();
    }
    const complete = await fetch(`${sessions}/${id}`, {
      method: "POST",
      signal: AbortSignal.timeout(45000),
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
    if (error instanceof Error && error.constructor === Error) throw error;
    throw new Error(interrupted);
  }
}
