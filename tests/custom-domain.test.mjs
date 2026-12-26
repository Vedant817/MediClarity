import test from "node:test";
import assert from "node:assert/strict";
import {
  buildDomainVerificationRecord,
  normalizeHostHeader,
  resolveOrgForHost,
  verifyDomainTxtRecord,
} from "../src/lib/custom-domain.ts";

test("normalizeHostHeader accepts valid lower/mixed-case domains and trims trailing dot", () => {
  assert.equal(normalizeHostHeader("Reports.ExampleLab.IN."), "reports.examplelab.in");
  assert.equal(normalizeHostHeader("  sub-1.lab.example.com  "), "sub-1.lab.example.com");
});

test("normalizeHostHeader rejects localhost, IPs, ports, paths, control chars, and single labels", () => {
  for (const bad of [
    "",
    "localhost",
    "127.0.0.1",
    "::1",
    "lab.example.com:443",
    "lab.example.com/path",
    "lab.example.com?x=1",
    "user@lab.example.com",
    "*.example.com",
    "intranet",
    "-bad.example.com",
    "bad-.example.com",
    "bad\n.example.com",
  ]) {
    assert.equal(normalizeHostHeader(bad), null, `expected null for ${JSON.stringify(bad)}`);
  }
});

test("buildDomainVerificationRecord and verifyDomainTxtRecord are deterministic and constant-time", () => {
  const secret = "domain-verify-test-secret-over-32-bytes";
  const rec = buildDomainVerificationRecord("Labs.Example.IN.", "org_123", secret);
  assert.equal(rec.recordName, "_mediclarity-verify.labs.example.in");
  assert.match(rec.expectedValue, /^mediclarity-verify=[a-f0-9]{32}$/);
  assert.equal(verifyDomainTxtRecord(`  ${rec.expectedValue}  `, rec.expectedValue), true);
  assert.equal(
    verifyDomainTxtRecord("mediclarity-verify=" + "0".repeat(32), rec.expectedValue),
    false,
  );
  const otherOrg = buildDomainVerificationRecord("labs.example.in", "org_456", secret);
  assert.notEqual(otherOrg.expectedValue, rec.expectedValue);
});

test("resolveOrgForHost serves only verified mappings", async () => {
  const records = new Map([
    ["verified.example.in", { host: "verified.example.in", orgId: "org_ok", verified: true }],
    ["pending.example.in", { host: "pending.example.in", orgId: "org_wait", verified: false }],
  ]);
  const store = { getByHost: async (host) => records.get(host) ?? null };
  assert.equal(await resolveOrgForHost("Verified.Example.IN", store), "org_ok");
  assert.equal(await resolveOrgForHost("pending.example.in", store), null);
  assert.equal(await resolveOrgForHost("unknown.example.in", store), null);
  assert.equal(await resolveOrgForHost("127.0.0.1", store), null);
});
