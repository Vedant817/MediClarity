// T2.19: security regression suite covering injection, traversal, polyglot uploads,
// SSRF encodings, IDOR static guards on [id] routes, and HTTP security headers.
import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  MAX_REPORT_BYTES,
  safeUploadFileName,
  validateReportFile,
} from "../../src/lib/upload-security.ts";
import { assertSafeDocumentUrl } from "../../src/lib/safe-url.ts";
import nextConfig from "../../next.config.ts";

function walkRoutes(dir) {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkRoutes(full));
    else if (/^route\.tsx?$/.test(entry.name)) out.push(full);
  }
  return out;
}

test("T2.19: safeUploadFileName neutralizes traversal, separators, null bytes, and controls", () => {
  assert.equal(safeUploadFileName("../../etc/passwd"), "passwd");
  assert.equal(safeUploadFileName("..\\..\\windows\\system32\\cmd.exe"), "cmd.exe");
  assert.equal(safeUploadFileName("report\u0000.pdf"), "report-.pdf");
  assert.equal(safeUploadFileName("../../../"), "medical-report");
  assert.equal(safeUploadFileName("a".repeat(250) + ".pdf").length, 120);
});

test("T2.19: validateReportFile rejects empty, oversized, spoofed, SVG-as-PNG, HTML-as-PDF", async () => {
  await assert.rejects(() =>
    validateReportFile(new File([], "empty.pdf", { type: "application/pdf" })),
  );
  await assert.rejects(() =>
    validateReportFile(
      new File([new Uint8Array(MAX_REPORT_BYTES + 1)], "huge.pdf", { type: "application/pdf" }),
    ),
  );
  await assert.rejects(() =>
    validateReportFile(
      new File(
        ["<svg xmlns='http://www.w3.org/2000/svg'><script>alert(1)</script></svg>"],
        "x.png",
        {
          type: "image/png",
        },
      ),
    ),
  );
  await assert.rejects(() =>
    validateReportFile(
      new File(["<!doctype html><script>alert(1)</script>"], "x.pdf", { type: "application/pdf" }),
    ),
  );
  await assert.rejects(() =>
    validateReportFile(
      new File([new Uint8Array([0x00, 0x01, 0x02])], "fake.jpg", { type: "image/jpeg" }),
    ),
  );
  const validPdf = new File(
    ["%PDF-1.7\n1 0 obj << /OpenAction << /JS (app.alert(1)) >> >>\n"],
    "poly.pdf",
    {
      type: "application/pdf",
    },
  );
  // PDFs pass magic validation cleanly so downstream inert text extraction handles them without executing JS.
  const bytes = await validateReportFile(validPdf);
  assert.equal(bytes[0], 0x25);
});

test("T2.19: safe-url blocks metadata, loopback, RFC1918, CGNAT, and IPv6-mapped SSRF targets", async () => {
  const blocked = [
    "http://example.com/report.pdf",
    "https://127.0.0.1/report.pdf",
    "https://0.0.0.0/report.pdf",
    "https://169.254.169.254/latest/meta-data/",
    "https://10.0.0.1/report.pdf",
    "https://100.64.0.1/report.pdf",
    "https://[::1]/report.pdf",
    "https://[::ffff:127.0.0.1]/report.pdf",
    "https://user:pass@example.com/report.pdf",
    "https://2130706433/report.pdf",
  ];
  for (const url of blocked) {
    await assert.rejects(() => assertSafeDocumentUrl(url), undefined, `Expected blocked: ${url}`);
  }
});

test("T2.19: no route passes raw req.json() straight to find/update/delete or uses $where", () => {
  const offenders = [];
  for (const file of walkRoutes("src/app/api")) {
    const src = readFileSync(file, "utf8");
    if (/\.(find|findOne|updateOne|deleteOne)\(\s*await\s+req(uest)?\.json/.test(src)) {
      offenders.push(`${file}: raw req.json into query`);
    }
    if (/\$where/.test(src)) {
      offenders.push(`${file}: $where operator`);
    }
  }
  assert.deepEqual(offenders, []);
});

test("T2.19: every [id] route enforces server-side auth and tenant/key scoping", () => {
  const idRoutes = walkRoutes("src/app/api").filter((f) => f.includes("[id]"));
  assert.ok(idRoutes.length > 0);
  const offenders = [];
  for (const file of idRoutes) {
    const src = readFileSync(file, "utf8");
    const hasAuth =
      /\bauth\s*\(/.test(src) ||
      /authenticateAndMeterApiKey/.test(src) ||
      /authenticateApiKey/.test(src);
    const hasScope =
      /tenantRepos\s*\(/.test(src) ||
      /systemRepos\.apiJobsByKey/.test(src) ||
      /userId/.test(src) ||
      /apiKey\._id/.test(src);
    if (!hasAuth || !hasScope) {
      offenders.push(file.replaceAll("\\", "/"));
    }
  }
  assert.deepEqual(offenders, [], `IDOR guard failed on: ${offenders.join(", ")}`);
});

test("T2.19: next.config headers enforce CSP, HSTS, nosniff, frame-ancestors none, noindex on share/api", async () => {
  assert.equal(typeof nextConfig.headers, "function");
  const rules = await nextConfig.headers();
  const findHeader = (sourceMatch, name) => {
    const lower = name.toLowerCase();
    for (const rule of rules) {
      if (!sourceMatch(rule.source)) continue;
      const found = rule.headers.find((h) => h.key.toLowerCase() === lower);
      if (found) return found.value;
    }
    return undefined;
  };
  const globalCsp = findHeader((s) => s === "/:path*", "Content-Security-Policy") ?? "";
  assert.match(globalCsp, /frame-ancestors 'none'/);
  assert.equal(
    findHeader((s) => s === "/:path*", "X-Content-Type-Options"),
    "nosniff",
  );
  assert.ok(findHeader((s) => s === "/:path*", "Strict-Transport-Security"));
  assert.equal(
    findHeader((s) => s.includes("share"), "Referrer-Policy"),
    "no-referrer",
  );
  assert.match(findHeader((s) => s.includes("share"), "X-Robots-Tag") ?? "", /noindex/);
  assert.match(findHeader((s) => s.includes("api"), "X-Robots-Tag") ?? "", /noindex/);
});
