// Keeps public/pdf.worker.mjs in sync with pdfjs-dist so the client-side
// source-highlight PDF canvas works identically in Turbopack dev (e2e) and
// Webpack production builds without bundler-specific `.mjs` asset rules.
import { copyFileSync, existsSync, mkdirSync, statSync } from "node:fs";
import { dirname, resolve } from "node:path";

const source = resolve(process.cwd(), "node_modules/pdfjs-dist/legacy/build/pdf.worker.mjs");
const target = resolve(process.cwd(), "public/pdf.worker.mjs");

if (!existsSync(source)) {
  throw new Error(`Missing pdf.js worker source at ${source}`);
}

mkdirSync(dirname(target), { recursive: true });
const needsCopy =
  !existsSync(target) ||
  statSync(target).size !== statSync(source).size ||
  statSync(target).mtimeMs < statSync(source).mtimeMs;

if (needsCopy) {
  copyFileSync(source, target);
}
