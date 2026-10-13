import { spawnSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

export function workerChanges(base, head, cwd = process.cwd()) {
  const git = (args) => spawnSync("git", args, { cwd, encoding: "utf8" });
  if (!base || !/^[a-f0-9]{40,64}$/i.test(base)) return true;
  const exists = git(["cat-file", "-e", `${base}^{commit}`]);
  if (exists.error || exists.signal) throw new Error("Cannot inspect the workflow base commit");
  if (exists.status !== 0) return true;
  const diff = git([
    "diff",
    "--quiet",
    base,
    head,
    "--",
    "cloudflare/voice-agent",
    ".github/workflows/voice.yml",
    ".github/workflows/ci.yml",
  ]);
  if (diff.error || diff.signal || ![0, 1].includes(diff.status)) {
    throw new Error("Worker change detection failed; required check must fail closed");
  }
  return diff.status === 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const changed = workerChanges(process.env.BASE_SHA, process.env.GITHUB_SHA);
    if (!process.env.GITHUB_OUTPUT) throw new Error("GITHUB_OUTPUT is required");
    appendFileSync(process.env.GITHUB_OUTPUT, `worker=${changed}\n`);
    console.log(`Worker checks required: ${changed}`);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
