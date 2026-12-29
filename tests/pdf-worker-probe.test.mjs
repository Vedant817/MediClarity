// F-SU-30 regression tests for the bundled pdf.js worker probe
// (scripts/ops/check-pdf-worker.mjs). Fixtures replicate the production
// build shape: node_modules worker source, synced public copy, recorded
// Next tracing/external config, server + client chunks. Each broken
// invariant must fail the probe so CI catches it after `next build`.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  WORKER_REL,
  checkPdfWorkerHttp,
  checkPdfWorkerStatic,
  parseArgs,
} from "../scripts/ops/check-pdf-worker.mjs";

const WORKER_BYTES = Buffer.concat([
  Buffer.from("/** pdfjs-dist legacy worker fixture (Mozilla Foundation) */\n"),
  Buffer.alloc(150_000, "x"),
]);

function write(root, rel, content) {
  const target = join(root, ...rel.split("/"));
  mkdirSync(join(target, ".."), { recursive: true });
  writeFileSync(target, content);
}

/** A complete, healthy build-shaped tree. Mutate per-test for negatives. */
function makeFixture(mutate) {
  const root = mkdtempSync(join(tmpdir(), "mc-pdf-worker-probe-"));
  write(root, WORKER_REL, WORKER_BYTES);
  write(root, "public/pdf.worker.mjs", WORKER_BYTES);
  write(root, ".next/BUILD_ID", "fixture-build-id\n");
  write(
    root,
    ".next/required-server-files.json",
    JSON.stringify({
      config: {
        serverExternalPackages: ["pdfjs-dist"],
        outputFileTracingIncludes: {
          "/api/reports/ingest": [`./${WORKER_REL}`],
          "/api/v1/structure": [`./${WORKER_REL}`],
        },
      },
    }),
  );
  write(
    root,
    ".next/server/app/api/reports/ingest/route.js",
    'module.exports = require("pdfjs-dist/legacy/build/pdf.worker.mjs");',
  );
  write(
    root,
    ".next/static/chunks/app/(app)/dashboard/reports/page-fixture.js",
    'pdfjs.GlobalWorkerOptions.workerSrc="/pdf.worker.mjs";',
  );
  if (mutate) mutate(root);
  return root;
}

function withFixture(mutate, fn) {
  const root = makeFixture(mutate);
  try {
    return fn(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test("complete fixture passes every static check", () => {
  withFixture(null, (root) => {
    const result = checkPdfWorkerStatic({ root });
    assert.equal(result.ok, true, result.checks.join("\n"));
    assert.equal(result.failures.length, 0);
  });
});

test("missing public worker fails (client served URL would 404)", () => {
  withFixture(
    (root) => rmSync(join(root, "public", "pdf.worker.mjs")),
    (root) => {
      const result = checkPdfWorkerStatic({ root });
      assert.equal(result.ok, false);
      assert.ok(result.failures.some((f) => f.startsWith("public-worker-sync:")));
    },
  );
});

test("stale public worker (sha mismatch) fails", () => {
  withFixture(
    (root) => write(root, "public/pdf.worker.mjs", Buffer.from("stale worker bytes")),
    (root) => {
      const result = checkPdfWorkerStatic({ root });
      assert.equal(result.ok, false);
      assert.ok(result.failures.some((f) => f.startsWith("public-worker-sync:")));
    },
  );
});

test("missing tracing include for one route fails (bundled-server probe)", () => {
  withFixture(
    (root) => {
      const path = join(root, ".next", "required-server-files.json");
      const json = JSON.parse(readFileSync(path, "utf8"));
      delete json.config.outputFileTracingIncludes["/api/v1/structure"];
      writeFileSync(path, JSON.stringify(json));
    },
    (root) => {
      const result = checkPdfWorkerStatic({ root });
      assert.equal(result.ok, false);
      assert.ok(result.failures.some((f) => f.startsWith("tracing-includes:")));
    },
  );
});

test("pdfjs-dist dropped from serverExternalPackages fails", () => {
  withFixture(
    (root) => {
      const path = join(root, ".next", "required-server-files.json");
      const json = JSON.parse(readFileSync(path, "utf8"));
      json.config.serverExternalPackages = [];
      writeFileSync(path, JSON.stringify(json));
    },
    (root) => {
      const result = checkPdfWorkerStatic({ root });
      assert.equal(result.ok, false);
      assert.ok(result.failures.some((f) => f.startsWith("server-external:")));
    },
  );
});

test("client chunk with only the library-default worker path fails", () => {
  withFixture(
    (root) =>
      write(
        root,
        ".next/static/chunks/app/(app)/dashboard/reports/page-fixture.js",
        'workerSrc||="./pdf.worker.mjs"',
      ),
    (root) => {
      const result = checkPdfWorkerStatic({ root });
      assert.equal(result.ok, false);
      assert.ok(result.failures.some((f) => f.startsWith("client-worker-url:")));
    },
  );
});

test("dev build (no BUILD_ID) fails static mode", () => {
  withFixture(
    (root) => rmSync(join(root, ".next", "BUILD_ID")),
    (root) => {
      const result = checkPdfWorkerStatic({ root });
      assert.equal(result.ok, false);
      assert.ok(result.failures.some((f) => f.startsWith("build-id:")));
    },
  );
});

test("parseArgs handles --static, --url, --root forms", () => {
  const args = parseArgs(["--static", "--url=http://127.0.0.1:3000", "--root", "/tmp/x"]);
  assert.equal(args.staticMode, true);
  assert.equal(args.url, "http://127.0.0.1:3000");
  assert.equal(args.root, "/tmp/x");
  assert.throws(() => parseArgs(["--bogus"]), /unknown argument/);
});

test("http probe passes against a server serving the worker as JS", async () => {
  const root = makeFixture(null);
  const server = createServer((req, res) => {
    if (req.url === "/pdf.worker.mjs") {
      res.writeHead(200, { "content-type": "text/javascript; charset=utf-8" });
      res.end(WORKER_BYTES);
    } else {
      res.writeHead(404);
      res.end();
    }
  });
  try {
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address();
    const result = await checkPdfWorkerHttp(`http://127.0.0.1:${port}`, { root });
    assert.equal(result.ok, true, result.checks.join("\n"));
  } finally {
    server.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test("http probe fails when the served URL is an HTML error page", async () => {
  const root = makeFixture(null);
  const server = createServer((_req, res) => {
    res.writeHead(200, { "content-type": "text/html" });
    res.end("<!doctype html><html>not found</html>");
  });
  try {
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address();
    const result = await checkPdfWorkerHttp(`http://127.0.0.1:${port}`, { root });
    assert.equal(result.ok, false);
    assert.ok(result.failures.some((f) => f.startsWith("served-public-worker:")));
  } finally {
    server.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test("real tree passes when a production build is present (skips otherwise)", (t) => {
  const root = process.cwd();
  const ready =
    existsSync(join(root, ".next", "BUILD_ID")) &&
    existsSync(join(root, "public", "pdf.worker.mjs")) &&
    existsSync(join(root, ...WORKER_REL.split("/")));
  if (!ready) {
    t.skip("no production .next build in this checkout (CI test job does not build)");
    return;
  }
  const result = checkPdfWorkerStatic({ root });
  assert.equal(result.ok, true, result.checks.join("\n"));
});
