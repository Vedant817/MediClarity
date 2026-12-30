// T3.10 — Open OCR provider interface (ADR-0036): HTTP providers against
// local node:http fake servers, hybrid modality routing, residency policy,
// and zero-PHI-in-error guarantees. No real vendor/service is contacted.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { test } from "node:test";

import {
  DoclingOcrProvider,
  HybridOcrProvider,
  OcrError,
  PaddleOcrProvider,
  VLM_OCR_PROMPT,
  VlmOcrProvider,
  assertOcrProviderAllowed,
  selectOcrModality,
} from "../src/server/ocr/index.ts";

const SECRET = "PHI-SECRET-DOCUMENT-BYTES-12345";
const SECRET_BYTES = new Uint8Array(Buffer.from(SECRET, "utf8"));
const SECRET_BASE64 = Buffer.from(SECRET, "utf8").toString("base64");

function sendJson(res, status, value) {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(value));
}

/** Start a fake OCR server, record requests, run fn, always close. */
async function withServer(handler, fn) {
  const requests = [];
  const server = createServer((req, res) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      const bodyBuffer = Buffer.concat(chunks);
      let body = null;
      try {
        body = JSON.parse(bodyBuffer.toString("utf8"));
      } catch {
        body = null;
      }
      requests.push({ method: req.method, url: req.url, headers: req.headers, body, bodyBuffer });
      handler(req, res, body);
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  try {
    return await fn({ baseUrl: `http://127.0.0.1:${port}`, requests });
  } finally {
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
  }
}

function assertNoPhiInError(err) {
  assert.ok(err instanceof OcrError, `expected OcrError, got ${err}`);
  assert.ok(!err.message.includes(SECRET), `error leaked document bytes: ${err.message}`);
  assert.ok(!err.message.includes(SECRET_BASE64), `error leaked base64 bytes: ${err.message}`);
  return true;
}

function stubFallback(overrides = {}) {
  const calls = [];
  return {
    calls,
    id: overrides.id ?? "docling",
    selfHosted: overrides.selfHosted ?? true,
    async recognize(bytes, mime, opts) {
      calls.push({ bytes, mime, opts });
      if (overrides.error) throw overrides.error;
      return {
        pages: [{ pageNumber: 1, markdown: "# stub page", text: "stub page" }],
        provider: overrides.id ?? "docling",
        model: "stub-model",
        latencyMs: 1,
      };
    },
  };
}

test("DoclingOcrProvider sends bytes as base64 JSON and parses pages/tables", async () => {
  await withServer(
    (req, res) => {
      sendJson(res, 200, {
        provider: "docling",
        model: "docling-screened",
        pages: [
          {
            pageNumber: 1,
            markdown: "# Hemoglobin 12.5 g/dL",
            text: "Hemoglobin 12.5 g/dL",
            tables: ["| Hemoglobin | 12.5 g/dL |"],
          },
          { page_number: 2, markdown: "WBC 6.0", text: "WBC 6.0" },
        ],
      });
    },
    async ({ baseUrl, requests }) => {
      const provider = new DoclingOcrProvider({ baseUrl });
      assert.equal(provider.id, "docling");
      assert.equal(provider.selfHosted, true);

      const result = await provider.recognize(SECRET_BYTES, "application/pdf");

      assert.equal(requests.length, 1);
      assert.equal(requests[0].method, "POST");
      assert.equal(requests[0].url, "/v1/ocr");
      assert.match(requests[0].headers["content-type"], /application\/json/);
      assert.equal(requests[0].body.mime, "application/pdf");
      assert.equal(
        Buffer.from(requests[0].body.bytes_base64, "base64").toString("utf8"),
        SECRET,
      );

      assert.equal(result.provider, "docling");
      assert.equal(result.model, "docling-screened");
      assert.ok(result.latencyMs >= 0);
      assert.equal(result.pages.length, 2);
      assert.deepEqual(result.pages[0].tables, ["| Hemoglobin | 12.5 g/dL |"]);
      assert.equal(result.pages[0].markdown, "# Hemoglobin 12.5 g/dL");
      assert.equal(result.pages[1].pageNumber, 2);
    },
  );
});

test("DoclingOcrProvider enforces timeout and rejects malformed responses without PHI", async () => {
  // Timeout: server answers after 300 ms, budget is 50 ms.
  await withServer(
    (req, res) => {
      res.on("error", () => {});
      setTimeout(() => {
        if (!res.destroyed) sendJson(res, 200, { pages: [] });
      }, 300);
    },
    async ({ baseUrl }) => {
      const provider = new DoclingOcrProvider({ baseUrl, timeoutMs: 50 });
      await assert.rejects(
        () => provider.recognize(SECRET_BYTES, "application/pdf"),
        (err) => {
          assert.equal(err.code, "PROVIDER_TIMEOUT");
          return assertNoPhiInError(err);
        },
      );
      // Per-call opts timeout also enforced.
      const provider2 = new DoclingOcrProvider({ baseUrl });
      await assert.rejects(
        () => provider2.recognize(SECRET_BYTES, "application/pdf", { timeoutMs: 50 }),
        (err) => err instanceof OcrError && err.code === "PROVIDER_TIMEOUT",
      );
    },
  );

  // Malformed: pages is not an array of page objects.
  await withServer(
    (req, res) => sendJson(res, 200, { pages: "not-pages", echo: SECRET }),
    async ({ baseUrl }) => {
      const provider = new DoclingOcrProvider({ baseUrl });
      await assert.rejects(
        () => provider.recognize(SECRET_BYTES, "application/pdf"),
        (err) => {
          assert.equal(err.code, "INVALID_RESPONSE");
          return assertNoPhiInError(err);
        },
      );
    },
  );

  // HTTP error: body echoes the secret; the error must carry only the status.
  await withServer(
    (req, res) => sendJson(res, 500, { detail: `boom ${SECRET} ${SECRET_BASE64}` }),
    async ({ baseUrl }) => {
      const provider = new DoclingOcrProvider({ baseUrl });
      await assert.rejects(
        () => provider.recognize(SECRET_BYTES, "application/pdf"),
        (err) => {
          assert.equal(err.code, "PROVIDER_ERROR");
          assert.match(err.message, /500/);
          return assertNoPhiInError(err);
        },
      );
    },
  );
});

test("PaddleOcrProvider parses bounding boxes and confidences", async () => {
  await withServer(
    (req, res) => {
      sendJson(res, 200, {
        model: "paddleocr-screened",
        pages: [
          {
            pageNumber: 1,
            markdown: "Glucose 98 mg/dL",
            text: "Glucose 98 mg/dL",
            blocks: [
              { bbox: [10, 20, 110, 42], text: "Glucose", confidence: 0.98 },
              { bbox: [120, 20, 180, 42], text: "98" },
            ],
          },
        ],
      });
    },
    async ({ baseUrl, requests }) => {
      const provider = new PaddleOcrProvider({ baseUrl });
      assert.equal(provider.id, "paddleocr");
      assert.equal(provider.selfHosted, true);

      const result = await provider.recognize(SECRET_BYTES, "image/png");

      assert.equal(requests[0].url, "/v1/ocr");
      assert.equal(result.provider, "paddleocr");
      assert.equal(result.model, "paddleocr-screened");
      assert.deepEqual(result.pages[0].blocks, [
        { bbox: [10, 20, 110, 42], text: "Glucose", confidence: 0.98 },
        { bbox: [120, 20, 180, 42], text: "98" },
      ]);
    },
  );

  // Malformed bbox (3 numbers) is rejected, not coerced.
  await withServer(
    (req, res) =>
      sendJson(res, 200, {
        pages: [
          {
            pageNumber: 1,
            markdown: "x",
            text: "x",
            blocks: [{ bbox: [1, 2, 3], text: "bad" }],
          },
        ],
      }),
    async ({ baseUrl }) => {
      const provider = new PaddleOcrProvider({ baseUrl });
      await assert.rejects(
        () => provider.recognize(SECRET_BYTES, "image/png"),
        (err) => {
          assert.equal(err.code, "INVALID_RESPONSE");
          return assertNoPhiInError(err);
        },
      );
    },
  );
});

test("VlmOcrProvider sends an OpenAI-compatible vision request with the conservative prompt", async () => {
  await withServer(
    (req, res) => {
      sendJson(res, 200, {
        model: "test-vlm",
        choices: [{ message: { content: "# WBC 6.0 x10^3/uL" } }],
      });
    },
    async ({ baseUrl, requests }) => {
      const provider = new VlmOcrProvider({ baseUrl, model: "test-vlm" });
      assert.equal(provider.id, "vlm");
      assert.equal(provider.selfHosted, true);

      const result = await provider.recognize(SECRET_BYTES, "image/png");

      assert.equal(requests.length, 1);
      assert.equal(requests[0].url, "/v1/chat/completions");
      const body = requests[0].body;
      assert.equal(body.model, "test-vlm");
      assert.equal(body.temperature, 0);
      const content = body.messages[0].content;
      assert.equal(content[0].type, "text");
      assert.equal(content[0].text, VLM_OCR_PROMPT);
      assert.match(content[0].text, /Do not diagnose, interpret, or invent missing values/);
      assert.match(content[0].text, /Preserve tables, units, and printed reference ranges exactly/);
      assert.equal(content[1].type, "image_url");
      const dataUri = content[1].image_url.url;
      assert.ok(dataUri.startsWith("data:image/png;base64,"));
      assert.equal(
        Buffer.from(dataUri.slice("data:image/png;base64,".length), "base64").toString("utf8"),
        SECRET,
      );

      assert.equal(result.provider, "vlm");
      assert.equal(result.model, "test-vlm");
      assert.deepEqual(result.pages, [
        { pageNumber: 1, markdown: "# WBC 6.0 x10^3/uL", text: "# WBC 6.0 x10^3/uL" },
      ]);
    },
  );
});

test("HybridOcrProvider uses the text layer for digital PDFs without calling the fallback", async () => {
  const fallback = stubFallback();
  let extractorCalls = 0;
  const hybrid = new HybridOcrProvider({
    pdfTextExtractor: async (bytes) => {
      extractorCalls += 1;
      assert.equal(Buffer.from(bytes).toString("utf8"), SECRET);
      return {
        text: "Hemoglobin 12.5 g/dL\n\nWBC 6.0 x10^3/uL",
        pages: 2,
        usable: true,
      };
    },
    fallbackProvider: fallback,
  });
  assert.equal(hybrid.selfHosted, true);

  const result = await hybrid.recognize(SECRET_BYTES, "application/pdf");

  assert.equal(extractorCalls, 1);
  assert.equal(fallback.calls.length, 0);
  assert.equal(result.provider, "pdf-text");
  assert.equal(result.textLayerUsed, true);
  assert.deepEqual(
    result.pages.map((p) => p.pageNumber),
    [1, 2],
  );
  assert.equal(result.pages[0].text, "Hemoglobin 12.5 g/dL");
  assert.equal(result.pages[1].text, "WBC 6.0 x10^3/uL");
});

test("HybridOcrProvider falls through to the fallback for photos and unusable text layers", async () => {
  const fallback = stubFallback();
  let extractorCalls = 0;
  const hybrid = new HybridOcrProvider({
    pdfTextExtractor: async () => {
      extractorCalls += 1;
      return { text: "", pages: 1, usable: false };
    },
    fallbackProvider: fallback,
  });

  // Photo: extractor is never consulted.
  const photo = await hybrid.recognize(SECRET_BYTES, "image/jpeg");
  assert.equal(extractorCalls, 0);
  assert.equal(fallback.calls.length, 1);
  assert.equal(photo.provider, "docling");
  assert.equal(photo.textLayerUsed, false);
  assert.equal(photo.pages[0].text, "stub page");

  // Scanned PDF: extractor consulted, unusable, fallback answers.
  const scanned = await hybrid.recognize(SECRET_BYTES, "application/pdf");
  assert.equal(extractorCalls, 1);
  assert.equal(fallback.calls.length, 2);
  assert.equal(scanned.provider, "docling");
  assert.equal(scanned.textLayerUsed, false);
});

test("HybridOcrProvider enforces selfHostedOnly and PHI policy against a vendor fallback", async () => {
  const vendor = stubFallback({ id: "mistral", selfHosted: false });
  const hybrid = new HybridOcrProvider({
    pdfTextExtractor: async () => ({ text: "", pages: 1, usable: false }),
    fallbackProvider: vendor,
  });

  await assert.rejects(
    () => hybrid.recognize(SECRET_BYTES, "image/png", { selfHostedOnly: true }),
    (err) => {
      assert.equal(err.code, "PROVIDER_NOT_ALLOWED");
      return assertNoPhiInError(err);
    },
  );
  await assert.rejects(
    () => hybrid.recognize(SECRET_BYTES, "image/png", { dataClass: "phi" }),
    (err) => err instanceof OcrError && err.code === "PROVIDER_NOT_ALLOWED",
  );
  assert.equal(vendor.calls.length, 0);

  // Explicit allowlist permits the vendor for PHI; synthetic data is fine too.
  const allowed = await hybrid.recognize(SECRET_BYTES, "image/png", {
    dataClass: "phi",
    allowedNonSelfHostedProviders: ["mistral"],
  });
  assert.equal(allowed.provider, "mistral");
  const synthetic = await hybrid.recognize(SECRET_BYTES, "image/png", { dataClass: "synthetic" });
  assert.equal(synthetic.provider, "mistral");
  assert.equal(vendor.calls.length, 2);

  // Direct policy checks, including a self-hosted provider always passing.
  const mistralProvider = { id: "mistral", selfHosted: false, recognize: async () => {} };
  const doclingProvider = { id: "docling", selfHosted: true, recognize: async () => {} };
  assert.throws(
    () => assertOcrProviderAllowed(mistralProvider, { dataClass: "phi" }),
    (err) => err instanceof OcrError && err.code === "PROVIDER_NOT_ALLOWED",
  );
  assert.throws(
    () => assertOcrProviderAllowed(mistralProvider, { selfHostedOnly: true }),
    (err) => err instanceof OcrError && err.code === "PROVIDER_NOT_ALLOWED",
  );
  assertOcrProviderAllowed(doclingProvider, { selfHostedOnly: true, dataClass: "phi" });
  assertOcrProviderAllowed(mistralProvider, { dataClass: "public" });
});

test("selectOcrModality routes digital PDFs to pdf-text and scans/photos to the configured engine", () => {
  assert.equal(selectOcrModality("application/pdf", true), "pdf-text");
  assert.equal(selectOcrModality("application/pdf", false), "docling");
  assert.equal(selectOcrModality("image/png", false), "docling");
  assert.equal(
    selectOcrModality("application/pdf", false, { openOcrProvider: "paddleocr" }),
    "paddleocr",
  );
  assert.equal(
    selectOcrModality("image/jpeg", false, { fallbackProvider: "mistral" }),
    "mistral",
  );
  assert.equal(
    selectOcrModality("image/jpeg", true, { openOcrProvider: "vlm" }),
    "vlm",
  );
});
