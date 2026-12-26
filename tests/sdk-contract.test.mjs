import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { createHmac } from "node:crypto";
import {
  MediClarityApiError,
  MediClarityClient,
  verifyWebhookSignature,
} from "../sdks/ts/src/index.ts";

test("MediClarityClient refuses insecure non-localhost HTTP base URLs", () => {
  assert.throws(
    () => new MediClarityClient({ baseUrl: "http://api.example.com", apiKey: "mc_test_key" }),
    /HTTPS/,
  );
  assert.doesNotThrow(
    () => new MediClarityClient({ baseUrl: "http://127.0.0.1:3000", apiKey: "mc_test_key" }),
  );
});

test("MediClarityClient calls structure, createJob, getJob, getOpenApi and surfaces errors", async () => {
  const seen = [];
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = chunks.length > 0 ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : null;
    seen.push({
      method: req.method,
      url: req.url,
      apiKey: req.headers["x-api-key"],
      idem: req.headers["idempotency-key"],
      body,
    });
    res.setHeader("content-type", "application/json");
    if (req.url === "/api/v1/jobs/missing") {
      res.statusCode = 404;
      res.end(JSON.stringify({ error: "Job not found" }));
      return;
    }
    res.statusCode = 200;
    res.end(JSON.stringify({ ok: true, id: "job_123", openapi: "3.1.0" }));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const { port } = server.address();
    const client = new MediClarityClient({
      baseUrl: `http://127.0.0.1:${port}`,
      apiKey: "mc_sandbox_dummy_token",
    });

    const structured = await client.structure({
      documentUrl: "https://storage.example.com/synthetic.pdf",
      sourceLab: "Demo Lab",
      idempotencyKey: "idem-1",
    });
    assert.equal(structured.ok, true);

    const created = await client.createJob({
      documentUrl: "https://storage.example.com/synthetic.pdf",
      callbackUrl: "https://lab.example.com/hook",
      idempotencyKey: "idem-2",
    });
    assert.equal(created.id, "job_123");

    const fetched = await client.getJob("job_123");
    assert.equal(fetched.id, "job_123");

    const spec = await client.getOpenApi();
    assert.equal(spec.openapi, "3.1.0");

    await assert.rejects(
      () => client.getJob("missing"),
      (err) => {
        assert.ok(err instanceof MediClarityApiError);
        assert.equal(err.status, 404);
        assert.equal(err.message, "Job not found");
        return true;
      },
    );
    await assert.rejects(() => client.getJob("../etc/passwd"), /Invalid jobId/);

    assert.equal(seen[0].method, "POST");
    assert.equal(seen[0].url, "/api/v1/structure");
    assert.equal(seen[0].apiKey, "mc_sandbox_dummy_token");
    assert.equal(seen[0].idem, "idem-1");
    assert.equal(seen[1].url, "/api/v1/jobs");
    assert.equal(seen[1].body.callbackUrl, "https://lab.example.com/hook");
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("verifyWebhookSignature validates HMAC, rejects tampering, and enforces replay skew", () => {
  const secret = "webhook-verify-test-value-over-32-bytes";
  const rawBody = JSON.stringify({ id: "job_1", status: "completed" });
  const ts = "1700000000";
  const sig = `sha256=${createHmac("sha256", secret).update(`${ts}.${rawBody}`).digest("hex")}`;

  assert.equal(
    verifyWebhookSignature({
      rawBody,
      signatureHeader: sig,
      timestampHeader: ts,
      secret,
      nowMs: 1700000100 * 1000,
    }),
    true,
  );
  assert.equal(
    verifyWebhookSignature({
      rawBody: rawBody + " ",
      signatureHeader: sig,
      timestampHeader: ts,
      secret,
      nowMs: 1700000100 * 1000,
    }),
    false,
  );
  assert.equal(
    verifyWebhookSignature({
      rawBody,
      signatureHeader: sig,
      timestampHeader: ts,
      secret,
      nowMs: 1700000500 * 1000,
    }),
    false,
  );
});
