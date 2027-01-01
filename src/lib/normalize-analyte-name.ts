/**
 * The normalization a printed name gets before it is looked up. It must match
 * the normalizer in ./labs.ts: lowercase, dots and underscores become spaces,
 * runs of whitespace collapse. Table aliases are stored in this form.
 *
 * Kept in its own dependency-free module (perf): client components that only
 * need name normalization (e.g. language-access display helpers) must not
 * drag the zod-validated analyte table — and its JSON — into the browser
 * bundle. analyte-table.ts re-exports this for existing importers.
 */
export function normalizeAnalyteName(value: string): string {
  return value.toLowerCase().replace(/[._]/g, " ").replace(/\s+/g, " ").trim();
}
