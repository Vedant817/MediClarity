// P6 T2.10 -- the SSRF-safe fetch: DNS pinning, redirects, bounds.
import assert from "node:assert/strict";
import { test } from "node:test";

import { resolvePublicAddress, SafeFetchError, safeFetchDocument } from "../src/lib/safe-fetch.ts";

function answer(address, family = address.includes(":") ? 6 : 4) {
  return [{ address, family }];
}

function stream(chunks) {
  return (async function* () {
    for (const chunk of chunks) yield new TextEncoder().encode(chunk);
  })();
}

function response(status, chunks = [], headers = {}) {
  return { status, headers: new Headers(headers), body: stream(chunks) };
}

async function rejectsWith(promise, code) {
  await assert.rejects(promise, (error) => {
    assert.ok(error instanceof SafeFetchError, `expected SafeFetchError, got ${error}`);
    assert.equal(error.code, code);
    return true;
  });
}

test("only every-public DNS answers are pinned", async () => {
  const pinned = await resolvePublicAddress("labs.example", async () => answer("8.8.8.8"));
  assert.equal(pinned.address, "8.8.8.8");

  // An IP literal needs no resolver, and a private one is refused.
  assert.equal((await resolvePublicAddress("8.8.8.8")).address, "8.8.8.8");
  await rejectsWith(resolvePublicAddress("127.0.0.1"), "private_address");
  await rejectsWith(resolvePublicAddress("::1"), "private_address");

  // One private answer poisons the whole resolution (the rebinding defense).
  await rejectsWith(
    resolvePublicAddress("labs.example", async () => [...answer("8.8.8.8"), ...answer("10.0.0.1")]),
    "private_address",
  );
  await rejectsWith(
    resolvePublicAddress("labs.example", async () => []),
    "dns",
  );

  // The URL parser normalizes decimal/octal/hex IPv4 spellings first, so the
  // validator sees a real address, never the encoded string.
  for (const spelling of [
    "https://2130706433/",
    "https://0177.0.0.1/",
    "https://0x7f000001/",
    "https://127.1/",
  ]) {
    const hostname = new URL(spelling).hostname;
    await rejectsWith(resolvePublicAddress(hostname), "private_address");
  }
});

test("the connection is pinned to the validated address", async () => {
  const seen = [];
  await safeFetchDocument("https://labs.example/report.pdf", {
    resolve: async () => answer("8.8.8.8"),
    request: async (_url, pinned) => {
      seen.push(pinned.address);
      return response(200, ["%PDF-"], { "content-type": "application/pdf" });
    },
  });
  assert.deepEqual(seen, ["8.8.8.8"]);
});

test("plain HTTP, credentials and private hosts never reach the network", async () => {
  let calls = 0;
  const request = async () => {
    calls += 1;
    return response(200, ["x"], { "content-type": "application/pdf" });
  };
  await rejectsWith(safeFetchDocument("http://labs.example/x.pdf", { request }), "protocol");
  await rejectsWith(
    safeFetchDocument("https://user:pass@labs.example/x.pdf", { request }),
    "credentials",
  );
  await rejectsWith(
    safeFetchDocument("https://labs.example/x.pdf", {
      request,
      resolve: async () => answer("192.168.1.5"),
    }),
    "private_address",
  );
  assert.equal(calls, 0);
});

test("a redirect is re-validated per hop", async () => {
  const requested = [];
  await rejectsWith(
    safeFetchDocument("https://labs.example/x.pdf", {
      resolve: async (hostname) =>
        answer(hostname === "labs.example" ? "8.8.8.8" : "169.254.169.254"),
      request: async (url) => {
        requested.push(url.hostname);
        return response(302, [], { location: "https://metadata.internal/latest" });
      },
    }),
    "private_address",
  );
  assert.deepEqual(requested, ["labs.example"]);
});

test("redirect chains are bounded", async () => {
  let hop = 0;
  await rejectsWith(
    safeFetchDocument("https://labs.example/0", {
      resolve: async () => answer("8.8.8.8"),
      request: async (url) => {
        hop += 1;
        return response(302, [], { location: `https://labs.example/${hop}` });
      },
      limits: { maxRedirects: 3 },
    }),
    "redirects",
  );
  assert.equal(hop, 4);
});

test("the body is bounded and the content type is checked", async () => {
  const base = {
    resolve: async () => answer("8.8.8.8"),
  };
  await rejectsWith(
    safeFetchDocument("https://labs.example/x.pdf", {
      ...base,
      request: async () => response(200, ["123456"], { "content-type": "application/pdf" }),
      limits: { maxBytes: 5 },
    }),
    "too_large",
  );
  await rejectsWith(
    safeFetchDocument("https://labs.example/x.pdf", {
      ...base,
      request: async () =>
        response(200, ["123456"], { "content-type": "application/pdf", "content-length": "6" }),
      limits: { maxBytes: 5 },
    }),
    "too_large",
  );
  await rejectsWith(
    safeFetchDocument("https://labs.example/x.html", {
      ...base,
      request: async () => response(200, ["<html>"], { "content-type": "text/html" }),
    }),
    "content_type",
  );
  await rejectsWith(
    safeFetchDocument("https://labs.example/missing.pdf", {
      ...base,
      request: async () => response(404, [], { "content-type": "application/pdf" }),
    }),
    "status",
  );
});

test("a valid document returns its bytes and trimmed content type", async () => {
  const result = await safeFetchDocument("https://labs.example/report.pdf", {
    resolve: async () => answer("8.8.8.8"),
    request: async () =>
      response(200, ["%PDF-1.4 ", "body"], { "content-type": "application/pdf; charset=binary" }),
  });
  assert.equal(result.contentType, "application/pdf");
  assert.equal(Buffer.from(result.bytes).toString(), "%PDF-1.4 body");
  assert.equal(result.url, "https://labs.example/report.pdf");
});
