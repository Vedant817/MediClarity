// T0.5: invoke installed JavaScript binaries directly, without shell quoting or downloads.
// Install gitleaks: Windows `winget install Gitleaks.Gitleaks`; macOS `brew install
// gitleaks`; Linux: download the matching binary from https://github.com/gitleaks/gitleaks/releases,
// verify its checksum, and put it on PATH. Run `gitleaks version` to check installation.
// Only a missing local binary may skip scanning. CI must always enforce secrets scanning.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

function dependencyLocations(cwd, name) {
  const require = createRequire(join(cwd, "package.json"));
  const locations = require.resolve.paths(name) ?? [];
  // Linked worktrees may share the main checkout's installed dependencies.
  const common = spawnSync("git", ["rev-parse", "--git-common-dir"], {
    cwd,
    encoding: "utf8",
  });
  if (!common.error && common.status === 0) {
    locations.push(join(dirname(resolve(cwd, common.stdout.trim())), "node_modules"));
  }
  return locations;
}

export function packageBinary(name, bin, cwd) {
  const locations = dependencyLocations(cwd, name);
  for (const location of locations) {
    const manifest = join(location, name, "package.json");
    if (!existsSync(manifest)) continue;
    const pkg = JSON.parse(readFileSync(manifest, "utf8"));
    const entry = typeof pkg.bin === "string" ? pkg.bin : pkg.bin?.[bin];
    if (!entry || !existsSync(join(dirname(manifest), entry))) {
      throw new Error(`Installed ${name} has no usable ${bin} binary`);
    }
    return join(dirname(manifest), entry);
  }
  throw new Error(`Missing installed ${name}; run npm ci --legacy-peer-deps in the checkout`);
}

function npmBinary(env) {
  const candidates = [
    env.npm_execpath,
    join(dirname(process.execPath), "node_modules", "npm", "bin", "npm-cli.js"),
    ...(env.PATH ?? env.Path ?? "")
      .split(delimiter)
      .map((directory) => join(directory, "node_modules", "npm", "bin", "npm-cli.js")),
  ];
  const binary = candidates.find((candidate) => candidate && existsSync(candidate));
  if (!binary) throw new Error("Cannot locate installed npm CLI; reinstall Node/npm");
  return binary;
}

function scannerOnPath(env) {
  const extensions =
    process.platform === "win32"
      ? ["", ...(env.PATHEXT ?? ".COM;.EXE;.BAT;.CMD").split(";")]
      : [""];
  return (env.PATH ?? env.Path ?? "")
    .split(delimiter)
    .filter(Boolean)
    .some((directory) =>
      extensions.some((extension) => existsSync(join(directory, `gitleaks${extension}`))),
    );
}

export function runHook(hook, args = [], options = {}) {
  const cwd = options.cwd ?? process.cwd();
  const env = { ...(options.env ?? process.env) };
  const execute = options.execute ?? spawnSync;
  const warn = options.warn ?? ((message) => process.stderr.write(`${message}\n`));
  const binary = options.binary ?? ((name, bin) => packageBinary(name, bin, cwd));
  const npm = options.npm ?? (() => npmBinary(env));
  const GIT_CONTEXT_VARS = [
    "GIT_DIR",
    "GIT_WORK_TREE",
    "GIT_INDEX_FILE",
    "GIT_COMMON_DIR",
    "GIT_PREFIX",
    "GIT_OBJECT_DIRECTORY",
    "GIT_ALTERNATE_OBJECT_DIRECTORIES",
    "GIT_CONFIG",
    "GIT_CONFIG_COUNT",
    "GIT_CONFIG_PARAMETERS",
  ];
  const run = (command, commandArgs, label, allowMissing = false, stripGitEnv = false) => {
    const childEnv = stripGitEnv
      ? Object.fromEntries(Object.entries(env).filter(([key]) => !GIT_CONTEXT_VARS.includes(key)))
      : env;
    const result = execute(command, commandArgs, {
      cwd,
      env: childEnv,
      stdio: "inherit",
      shell: false,
    });
    if (allowMissing && result.error?.code === "ENOENT" && !env.CI && !scannerOnPath(env)) {
      warn(
        "WARNING: GITLEAKS IS MISSING; staged secrets were NOT scanned. Install gitleaks (see scripts/agent/git-hooks.mjs). CI enforces scanning.",
      );
      return;
    }
    if (result.error || result.signal || result.status !== 0) {
      // Never print exception payloads: child output is controlled by the tool (gitleaks redacts).
      throw new Error(
        `${label} failed${result.error ? ` (${result.error.code ?? "execution error"})` : ""}; hook blocked`,
      );
    }
  };
  let pathPrepared = false;
  const preparePath = () => {
    if (pathPrepared) return;
    const key = Object.keys(env).find((key) => key.toUpperCase() === "PATH") ?? "PATH";
    const bins = dependencyLocations(cwd, "lint-staged")
      .map((directory) => join(directory, ".bin"))
      .filter((directory) => existsSync(directory));
    env[key] = [...bins, env[key] ?? ""].join(delimiter);
    pathPrepared = true;
  };
  const tool = (name, bin, commandArgs) => {
    preparePath();
    run(process.execPath, [binary(name, bin), ...commandArgs], bin);
  };
  const script = (commandArgs) => {
    preparePath();
    run(process.execPath, [npm(), ...commandArgs], `npm ${commandArgs.join(" ")}`, false, true);
  };

  switch (hook) {
    case "pre-commit":
      run(
        "gitleaks",
        ["protect", "--staged", "--redact", "--verbose", "--no-banner"],
        "gitleaks",
        true,
      );
      tool("lint-staged", "lint-staged", ["--concurrent", "false"]);
      script(["run", "typecheck"]);
      script(["test"]);
      break;
    case "pre-push":
      script(["run", "build"]);
      break;
    case "commit-msg":
      if (args.length !== 1 || !args[0]) throw new Error("commit-msg requires a message file");
      tool("@commitlint/cli", "commitlint", ["--edit", resolve(cwd, args[0])]);
      break;
    default:
      throw new Error("Unknown git hook; expected pre-commit, pre-push, or commit-msg");
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    runHook(process.argv[2], process.argv.slice(3));
  } catch (error) {
    process.stderr.write(`[git-hooks] ${error.message}\n`);
    process.exitCode = 1;
  }
}
