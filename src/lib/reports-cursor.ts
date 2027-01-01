/**
 * Stable keyset cursor for reports-list pagination (F-SU-182). Pins
 * the last row of a page by (createdAt, _id) — the total order the
 * route sorts by — so ties never duplicate or skip rows across
 * pages. Opaque to clients; tampered values decode to null and the
 * route answers 400 INVALID_CURSOR (restart from page one). Mirrors
 * labs-cursor.ts (T01) for the labs history endpoint.
 */

export type ReportsCursor = { createdAtMs: number; id: string };

const OBJECT_ID = /^[0-9a-fA-F]{24}$/;

export function encodeReportsCursor(createdAt: Date, id: string): string {
  return Buffer.from(JSON.stringify({ c: createdAt.getTime(), i: id }), "utf8").toString(
    "base64url",
  );
}

export function decodeReportsCursor(raw: string): ReportsCursor | null {
  try {
    const parsed = JSON.parse(Buffer.from(raw, "base64url").toString("utf8")) as {
      c?: unknown;
      i?: unknown;
    };
    if (typeof parsed.c !== "number" || !Number.isFinite(parsed.c)) return null;
    if (typeof parsed.i !== "string" || !OBJECT_ID.test(parsed.i)) return null;
    return { createdAtMs: parsed.c, id: parsed.i };
  } catch {
    return null;
  }
}
