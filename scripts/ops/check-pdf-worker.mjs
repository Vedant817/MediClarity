// F-SU-30 bundled pdf.js worker probe.
//
// Two worker paths can silently break while `next build` stays green:
//   1. Server (src/lib/pdf-text-layer.ts): pdf.js runs with a fake worker
//      whose `workerSrc` is the bare specifier
//      "pdfjs-dist/legacy/build/pdf.worker.mjs". That only resolves
//      because next.config.ts keeps pdfjs-dist in serverExternalPackages
//      and traces the worker file into the /api/reports/ingest and
//      /api/v1/structure bundles (outputFileTracingIncludes). Drop either
//      setting and born-digital PDFs silently degrade to the OCR path.
//   2. Client (dashboard reports source panel): workerSrc is the served
//      URL "/pdf.worker.mjs" (public/, synced by sync-pdf-worker.mjs on
//      prebuild) or an emitted static/media asset. A bare-specifier URL
//      404s in production bundles and the panel falls back to quotes.
//
// Usage:
//   node scripts/ops/check-pdf-worker.mjs [--static] [--root <dir>]
//   node scripts/ops/check-pdf-worker.mjs --url http://127.0.0.1:3000
// Static mode (default) verifies a production .next build on disk and
// needs no running server, so CI runs it right after `next build`.
// --url additionally fetches the served worker URL(s) from a running
// `next start` and checks status, content-type, and bytes. Exit 1 with
// one FAIL line per broken check; exit 0 only when every check passes.
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";

export const WORKER_REL = "node_modules/pdfjs-dist/legacy/build/pdf.worker.mjs";
export const WORKER_SPECIFIER = "pdfjs-dist/legacy/build/pdf.worker.mjs";
export const TRACED_ROUTES = ["/api/reports/ingest", "/api/v1/structure"];
export const MIN_WORKER_BYTES = 100_000;

function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function toSlashes(p) {
  return sep === "/" ? p : p.split(sep).join("/");
}

function readJson(path) {
  return JSON.parse(readFileSync(path, "utf8"));
}

/** Plausible pdf.js worker bytes: real JS, not an HTML error page. */
function workerContentProblem(bytes) {
  if (bytes.length < MIN_WORKER_BYTES) {
    return `only ${bytes.length} bytes (expected > ${MIN_WORKER_BYTES})`;
  }
  const head = bytes.subarray(0, 512).toString("utf8").trimStart().toLowerCase();
  if (head.startsWith("<!doctype") || head.startsWith("<html")) {
    return "content is an HTML page, not the worker script";
  }
  if (!bytes.includes("pdfjs")) return "content has no pdfjs marker";
  return null;
}

function walkFiles(dir, suffix) {
  const out = [];
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkFiles(full, suffix));
    else if (!suffix || entry.name.endsWith(suffix)) out.push(full);
  }
  return out;
}

function someFileContains(files, needles) {
  for (const file of files) {
    let text;
    try {
      text = readFileSync(file, "utf8");
    } catch {
      continue;
    }
    if (needles.some((n) => text.includes(n))) return file;
  }
  return null;
}

/**
 * Static checks against a production build rooted at `root`
 * (.next under `nextDir`, default `<root>/.next`).
 * Returns { ok, failures: string[], checks: string[], mediaAsset }.
 */
export function checkPdfWorkerStatic({ root = process.cwd(), nextDir } = {}) {
  const base = resolve(root);
  const next = nextDir ? resolve(nextDir) : join(base, ".next");
  const failures = [];
  const checks = [];
  const pass = (name) => checks.push(`PASS ${name}`);
  const fail = (name, detail) => {
    failures.push(`${name}: ${detail}`);
    checks.push(`FAIL ${name}: ${detail}`);
  };

  // 1. A production build must be present (dev builds have no BUILD_ID).
  const buildIdPath = join(next, "BUILD_ID");
  if (existsSync(buildIdPath) && readFileSync(buildIdPath, "utf8").trim()) {
    pass("build-id");
  } else {
    fail(
      "build-id",
      `no production build at ${relative(base, buildIdPath)}; run npm run build first`,
    );
  }

  // 2. The node_modules worker the server resolves at runtime.
  const sourcePath = join(base, ...WORKER_REL.split("/"));
  let sourceBytes = null;
  let sourceProblem = "run npm ci --legacy-peer-deps first";
  if (existsSync(sourcePath)) {
    sourceBytes = readFileSync(sourcePath);
    sourceProblem = workerContentProblem(sourceBytes);
  }
  if (sourceBytes && !sourceProblem) pass("source-worker");
  else fail("source-worker", `${WORKER_REL} ${sourceProblem}`);
  const sourceSha = sourceBytes ? sha256(sourceBytes) : null;

  // 3. Client path: public/pdf.worker.mjs synced byte-for-byte, served
  //    as /pdf.worker.mjs by `next start` and by Vercel.
  const publicPath = join(base, "public", "pdf.worker.mjs");
  if (!sourceSha) {
    fail("public-worker-sync", "cannot compare: node_modules worker missing");
  } else if (!existsSync(publicPath)) {
    fail(
      "public-worker-sync",
      "public/pdf.worker.mjs missing; the prebuild sync (scripts/ops/sync-pdf-worker.mjs) did not run",
    );
  } else if (sha256(readFileSync(publicPath)) !== sourceSha) {
    fail(
      "public-worker-sync",
      "public/pdf.worker.mjs differs from node_modules worker (stale sync)",
    );
  } else {
    pass("public-worker-sync");
  }

  // 4+5. Recorded Next config: tracing includes + external package.
  const requiredPath = join(next, "required-server-files.json");
  let required = null;
  if (existsSync(requiredPath)) {
    try {
      required = readJson(requiredPath);
    } catch {
      required = null;
    }
  }
  if (!required) {
    fail("tracing-includes", `cannot read ${relative(base, requiredPath)}`);
    fail("server-external", "required-server-files.json unreadable");
  } else {
    const config = required.config ?? {};
    const includes = config.outputFileTracingIncludes ?? {};
    const missing = TRACED_ROUTES.filter((route) => {
      const entries = (includes[route] ?? []).map((e) => toSlashes(e).replace(/^\.\//, ""));
      return !entries.includes(WORKER_REL);
    });
    if (missing.length === 0) pass("tracing-includes");
    else
      fail(
        "tracing-includes",
        `outputFileTracingIncludes missing ${WORKER_REL} for ${missing.join(", ")} (standalone/Vercel serverless bundles would lose the worker)`,
      );
    const externals = config.serverExternalPackages ?? [];
    if (externals.includes("pdfjs-dist")) pass("server-external");
    else
      fail(
        "server-external",
        "pdfjs-dist not in serverExternalPackages; the bare-specifier workerSrc resolves inside a vendor chunk and fails at runtime",
      );
  }

  // 6. The workerSrc bare specifier survived into server output.
  const serverHit = someFileContains(walkFiles(join(next, "server"), ".js"), [WORKER_SPECIFIER]);
  if (serverHit) pass("server-worker-specifier");
  else
    fail(
      "server-worker-specifier",
      `no server chunk under ${relative(base, join(next, "server"))} references ${WORKER_SPECIFIER}`,
    );

  // 7. The client served URL survived into client output. The pdf.js
  //    library default ("./pdf.worker.mjs") deliberately does not count.
  const clientHit = someFileContains(walkFiles(join(next, "static", "chunks"), ".js"), [
    '"/pdf.worker.mjs"',
    "'/pdf.worker.mjs'",
    "/_next/static/media/pdf.worker",
    "static/media/pdf.worker",
  ]);
  if (clientHit) pass("client-worker-url");
  else
    fail(
      "client-worker-url",
      'no client chunk references "/pdf.worker.mjs" or a static/media pdf.worker asset (bare-specifier worker URLs 404 in production)',
    );

  // 8. Conditional: an emitted media asset must be byte-identical.
  const mediaDir = join(next, "static", "media");
  const mediaAssets = existsSync(mediaDir)
    ? readdirSync(mediaDir).filter(
        (n) => /^pdf\.worker\..*\.mjs$/.test(n) || n === "pdf.worker.mjs",
      )
    : [];
  let mediaAsset = null;
  if (mediaAssets.length > 0) {
    mediaAsset = mediaAssets[0];
    const mediaOk = mediaAssets.every(
      (n) => sourceSha && sha256(readFileSync(join(mediaDir, n))) === sourceSha,
    );
    if (mediaOk) pass("media-asset-sync");
    else
      fail("media-asset-sync", `.next/static/media/${mediaAsset} differs from node_modules worker`);
  } else {
    pass("media-asset-sync (none emitted; public path in use)");
  }

  // 9. Conditional: standalone output must carry the traced worker.
  const standaloneWorker = join(next, "standalone", ...WORKER_REL.split("/"));
  if (existsSync(join(next, "standalone"))) {
    if (existsSync(standaloneWorker) && statSync(standaloneWorker).size > 0) {
      pass("standalone-worker");
    } else {
      fail(
        "standalone-worker",
        `standalone output missing ${WORKER_REL} (outputFileTracingIncludes not applied?)`,
      );
    }
  } else {
    pass("standalone-worker (no standalone output; skipped)");
  }

  return { ok: failures.length === 0, failures, checks, mediaAsset, sourceSha };
}

/**
 * Served-URL checks against a running server at `baseUrl`
 * (e.g. http://127.0.0.1:3000 from `next start`).
 */
export async function checkPdfWorkerHttp(baseUrl, { root = process.cwd(), mediaAsset } = {}) {
  const base = resolve(root);
  const failures = [];
  const checks = [];
  const pass = (name) => checks.push(`PASS ${name}`);
  const fail = (name, detail) => {
    failures.push(`${name}: ${detail}`);
    checks.push(`FAIL ${name}: ${detail}`);
  };
  const origin = baseUrl.replace(/\/$/, "");
  const sourcePath = join(base, ...WORKER_REL.split("/"));
  const expectedSha = existsSync(sourcePath) ? sha256(readFileSync(sourcePath)) : null;

  async function probe(pathname, label) {
    let res;
    try {
      res = await fetch(`${origin}${pathname}`, { signal: AbortSignal.timeout(10_000) });
    } catch (err) {
      fail(label, `GET ${pathname} failed: ${err.message}`);
      return;
    }
    const type = res.headers.get("content-type") ?? "";
    const body = Buffer.from(await res.arrayBuffer());
    if (res.status !== 200) {
      fail(label, `GET ${pathname} returned ${res.status} (expected 200)`);
      return;
    }
    if (!/(java|ecma)script/.test(type)) {
      fail(label, `GET ${pathname} content-type "${type}" is not JavaScript`);
      return;
    }
    const problem = workerContentProblem(body);
    if (problem) {
      fail(label, `GET ${pathname} body is not a plausible worker: ${problem}`);
      return;
    }
    if (expectedSha && sha256(body) !== expectedSha) {
      fail(label, `GET ${pathname} bytes differ from ${WORKER_REL}`);
      return;
    }
    pass(label);
  }

  await probe("/pdf.worker.mjs", "served-public-worker");
  if (mediaAsset) {
    await probe(`/_next/static/media/${mediaAsset}`, "served-media-asset");
  }
  return { ok: failures.length === 0, failures, checks };
}

export function parseArgs(argv) {
  const args = { staticMode: false, url: null, root: process.cwd() };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--static") args.staticMode = true;
    else if (arg === "--url") {
      i += 1;
      args.url = argv[i] ?? null;
    } else if (arg.startsWith("--url=")) args.url = arg.slice("--url=".length);
    else if (arg === "--root") {
      i += 1;
      if (argv[i]) args.root = argv[i];
    } else if (arg.startsWith("--root=")) args.root = arg.slice("--root=".length);
    else if (arg === "--help" || arg === "-h") args.help = true;
    else throw new Error(`unknown argument: ${arg}`);
  }
  return args;
}

const USAGE = `Usage: node scripts/ops/check-pdf-worker.mjs [--static] [--url <baseUrl>] [--root <dir>]
  --static   verify the production .next build on disk (default when no --url)
  --url      also fetch /pdf.worker.mjs from a running server (e.g. http://127.0.0.1:3000)
  --root     repo root holding node_modules/, public/, .next/ (default: cwd)`;

async function main() {
  let args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (err) {
    console.error(`FAIL args: ${err.message}\n${USAGE}`);
    process.exit(2);
  }
  if (args.help) {
    console.log(USAGE);
    return;
  }
  if (args.url && !args.staticMode) {
    // --url alone: HTTP checks only (server may be someone else's build).
    const http = await checkPdfWorkerHttp(args.url, { root: args.root });
    for (const line of http.checks) console.log(line);
    console.log(http.ok ? "OK: pdf.js worker probe passed" : "FAILED: pdf.js worker probe");
    process.exit(http.ok ? 0 : 1);
  }
  const stat = checkPdfWorkerStatic({ root: args.root });
  for (const line of stat.checks) console.log(line);
  let ok = stat.ok;
  if (args.url) {
    const http = await checkPdfWorkerHttp(args.url, {
      root: args.root,
      mediaAsset: stat.mediaAsset,
    });
    for (const line of http.checks) console.log(line);
    ok = ok && http.ok;
  }
  console.log(ok ? "OK: pdf.js worker probe passed" : "FAILED: pdf.js worker probe");
  process.exit(ok ? 0 : 1);
}

const invokedAs = process.argv[1] ? pathToFileURL(resolve(process.argv[1])).href : null;
if (invokedAs === import.meta.url) {
  await main();
}
