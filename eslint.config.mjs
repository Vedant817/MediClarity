import { dirname } from "path";
import { fileURLToPath } from "url";
import { FlatCompat } from "@eslint/eslintrc";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

const compat = new FlatCompat({
  baseDirectory: __dirname,
});

const eslintConfig = [
  ...compat.extends("next/core-web-vitals", "next/typescript", "prettier"),
  {
    // T0.6: environment configuration has exactly one source of truth.
    // src/lib/env.ts is that module; src/instrumentation.ts may read Next.js'
    // own NEXT_RUNTIME switch before configuration is loaded.
    files: ["src/**/*.{ts,tsx}", "scripts/**/*.{ts,mjs}"],
    // src/lib/env.ts is the single configuration module;
    // src/lib/dotenv.ts is the .env bootstrap that populates it;
    // src/instrumentation.ts reads Next.js' own NEXT_RUNTIME switch;
    // scripts/agent/worker-changes.mjs handles GitHub Actions plumbing
    // (GITHUB_OUTPUT/GITHUB_SHA), which is not application configuration.
    ignores: [
      "src/lib/env.ts",
      "src/lib/dotenv.ts",
      "src/instrumentation.ts",
      "scripts/agent/worker-changes.mjs",
      // The hook runner must pass the caller's environment through to the
      // child processes it spawns; it does not read application configuration.
      "scripts/agent/git-hooks.mjs",
      // Builds synthetic environments to prove the production boot gate refuses
      // to start; it never reads this machine's ambient configuration.
      "scripts/agent/verify-boot-gate.mjs",
    ],
    rules: {
      "no-restricted-syntax": [
        "error",
        {
          selector:
            "MemberExpression[object.object.name='process'][object.property.name='env'], MemberExpression[object.name='process'][property.name='env']",
          message:
            "Read configuration through serverEnv/clientEnv from src/lib/env.ts. A direct process.env read bypasses validation.",
        },
      ],
    },
  },
  {
    // T2.2: routes and server actions must access persistence exclusively
    // through src/server/repositories so tenant scoping and field encryption
    // have one enforceable seam.
    files: ["src/app/**/*.{ts,tsx}", "src/actions/**/*.{ts,tsx}"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: ["@/models/*", "**/models/*", "@/server/repositories/models"],
              message:
                "Import tenantRepos or systemRepos from @/server/repositories instead of importing Mongoose models directly (T2.2).",
            },
          ],
        },
      ],
    },
  },
];

export default eslintConfig;
