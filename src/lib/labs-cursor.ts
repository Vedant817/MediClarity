/**
 * T01 stable keyset cursor for lab-history pagination. The cursor
 * pins the last row of a page by (date, _id) — the same total order
 * the route sorts by — so equal dates resolve by stable id and rows
 * are never duplicated or skipped across pages, even when many rows
 * share one date. Opaque to clients; tampered values decode to null
 * and the route answers 400 INVALID_CURSOR (restart from page one).
 */

export type LabsCursor = { dateMs: number; id: string };

const OBJECT_ID = /^[0-9a-fA-F]{24}$/;

export function encodeLabsCursor(date: Date, id: string): string {
  return Buffer.from(JSON.stringify({ d: date.getTime(), i: id }), "utf8").toString("base64url");
}

export function decodeLabsCursor(raw: string): LabsCursor | null {
  try {
    const parsed = JSON.parse(Buffer.from(raw, "base64url").toString("utf8")) as {
      d?: unknown;
      i?: unknown;
    };
    if (typeof parsed.d !== "number" || !Number.isFinite(parsed.d)) return null;
    if (typeof parsed.i !== "string" || !OBJECT_ID.test(parsed.i)) return null;
    return { dateMs: parsed.d, id: parsed.i };
  } catch {
    return null;
  }
}
