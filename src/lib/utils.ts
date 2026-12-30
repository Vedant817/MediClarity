import { clsx, type ClassValue } from "clsx";
import { cnMerge } from "./cn-merge.ts";

// cn() via the corpus-tested mini-merger (src/lib/cn-merge.ts): byte-
// identical to tailwind-merge on every cn() base × className override
// pair in this repo (tests/cn-merge-corpus.test.mjs, oracle-enforced),
// without shipping tailwind-merge's full class-group config (~7.6kB gz
// on every route) in the client bundle. tailwind-merge remains a
// devDependency as the test oracle. See ADR-0027 revisit.
export function cn(...inputs: ClassValue[]) {
  return cnMerge(clsx(inputs));
}
