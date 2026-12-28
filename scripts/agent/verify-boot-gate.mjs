// Prove the production boot gate actually refuses to start: an incomplete or
// unsafe configuration must exit non-zero from a fresh process, while a valid
// one must pass. Run: node scripts/agent/verify-boot-gate.mjs
import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { dirname, join, resolve } from "node:path";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const envModuleUrl = pathToFileURL(join(root, "src/lib/env.ts")).href;

const valid = {
  NODE_ENV: "production",
  MONGO_URI: "mongodb://127.0.0.1:27017/mediclarity_ci_dummy",
  CLERK_SECRET_KEY: "sk_test_" + "a".repeat(32),
  NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: "pk_test_Y2ktZHVtbXkuY2xlcmsuYWNjb3VudHMuZGV2JA",
  AUDIT_HASH_SECRET: "c".repeat(48),
  AI_PROVIDER: "gateway",
  LLM_GATEWAY_BASE_URL: "http://127.0.0.1:8000",
  LLM_GATEWAY_MODEL: "Qwen/Qwen2.5-14B-Instruct",
};

/** A copy of `valid` with one key removed, proving that key is required. */
function without(key) {
  const copy = { ...valid };
  delete copy[key];
  return copy;
}

function boot(env, label, expectBoot) {
  const script = `import(${JSON.stringify(envModuleUrl)}).then((m) => { m.assertProductionReady(); console.log("BOOT_OK"); }).catch((e) => { console.error("BOOT_FAIL:" + e.message); process.exit(1); });`;
  const result = spawnSync(process.execPath, ["--experimental-strip-types", "-e", script], {
    encoding: "utf8",
    env: { ...process.env, ...env },
    cwd: root,
  });
  const shouldBoot = expectBoot ?? false;
  const booted = result.status === 0;
  const ok = booted === shouldBoot;
  console.log(
    `${ok ? "PASS" : "FAIL"} ${label}: exit=${result.status} (expected ${shouldBoot ? "boot" : "refuse"})`,
  );
  if (!ok) {
    console.error((result.stderr || result.stdout || "").split("\n").slice(0, 4).join("\n"));
  }
  return ok ? 0 : 1;
}

let failures = 0;
failures += boot(valid, "complete production environment", true);

failures += boot(without("AUDIT_HASH_SECRET"), "missing AUDIT_HASH_SECRET");
failures += boot(without("MONGO_URI"), "missing MONGO_URI");
failures += boot(without("CLERK_SECRET_KEY"), "missing CLERK_SECRET_KEY");
failures += boot(without("NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY"), "missing Clerk publishable key");

failures += boot(
  { ...valid, ALLOW_DEVELOPMENT_FIXTURES: "true" },
  "fixtures enabled in production",
);
failures += boot({ ...valid, AUDIT_HASH_SECRET: "short" }, "unsafe secret length");
failures += boot({ ...valid, AI_PROVIDER: "some-vendor" }, "provider outside the allowlist");
failures += boot(
  { ...valid, AI_PROVIDER: "groq", GROQ_API_KEY: "x".repeat(40) },
  "groq without hosted-PHI opt-in",
);
failures += boot(
  { ...valid, NODE_ENV: "development" },
  "development needs no production keys",
  true,
);

process.exit(failures === 0 ? 0 : 1);
