// P3 T3.1 — Zero-dependency parser and defaults for `config/llm-routes.yaml`.
//
// Avoids adding a YAML package dependency while validating that every task
// route is well-formed and conforms to `LLMTask` and `LlmProviderId`.
import {
  LLM_TASKS,
  type LLMTask,
  type LlmDataClass,
  type LlmProviderId,
  type LlmRouteTarget,
  type LlmRoutesTable,
  type LlmTaskRoute,
} from "./types.ts";

const VALID_TASKS = new Set<string>(LLM_TASKS);
const VALID_DATA_CLASSES = new Set<string>(["phi", "synthetic", "public"]);
const VALID_PROVIDERS = new Set<string>(["gateway", "vllm", "groq", "fixture"]);

export const DEFAULT_LLM_ROUTES: Readonly<Record<LLMTask, LlmTaskRoute>> = {
  extract: {
    task: "extract",
    dataClass: "phi",
    maxTokens: 6000,
    temperature: 0,
    timeoutMs: 45_000,
    primary: { provider: "vllm", model: "Qwen/Qwen2.5-14B-Instruct" },
    secondary: { provider: "gateway", model: "Qwen/Qwen2.5-14B-Instruct" },
  },
  enrich: {
    task: "enrich",
    dataClass: "phi",
    maxTokens: 3000,
    temperature: 0,
    timeoutMs: 30_000,
    primary: { provider: "vllm", model: "Qwen/Qwen2.5-14B-Instruct" },
    secondary: { provider: "gateway", model: "Qwen/Qwen2.5-14B-Instruct" },
  },
  summary: {
    task: "summary",
    dataClass: "phi",
    maxTokens: 1500,
    temperature: 0.25,
    timeoutMs: 30_000,
    primary: { provider: "vllm", model: "Qwen/Qwen2.5-14B-Instruct" },
    secondary: { provider: "gateway", model: "Qwen/Qwen2.5-14B-Instruct" },
  },
  visualize: {
    task: "visualize",
    dataClass: "phi",
    maxTokens: 800,
    temperature: 0.1,
    timeoutMs: 20_000,
    primary: { provider: "vllm", model: "Qwen/Qwen2.5-14B-Instruct" },
    secondary: { provider: "gateway", model: "Qwen/Qwen2.5-14B-Instruct" },
  },
  chat: {
    task: "chat",
    dataClass: "phi",
    maxTokens: 1500,
    temperature: 0.25,
    timeoutMs: 25_000,
    primary: { provider: "vllm", model: "Qwen/Qwen2.5-14B-Instruct" },
    secondary: { provider: "gateway", model: "Qwen/Qwen2.5-14B-Instruct" },
  },
  triage: {
    task: "triage",
    dataClass: "phi",
    maxTokens: 1200,
    temperature: 0.1,
    timeoutMs: 20_000,
    primary: { provider: "vllm", model: "Qwen/Qwen2.5-14B-Instruct" },
    secondary: { provider: "gateway", model: "Qwen/Qwen2.5-14B-Instruct" },
  },
  translate: {
    task: "translate",
    dataClass: "phi",
    maxTokens: 2000,
    temperature: 0.1,
    timeoutMs: 30_000,
    primary: { provider: "vllm", model: "Qwen/Qwen2.5-14B-Instruct" },
    secondary: { provider: "gateway", model: "Qwen/Qwen2.5-14B-Instruct" },
  },
  scheduler: {
    task: "scheduler",
    dataClass: "phi",
    maxTokens: 1600,
    temperature: 0.4,
    timeoutMs: 25_000,
    primary: { provider: "vllm", model: "Qwen/Qwen2.5-14B-Instruct" },
    secondary: { provider: "gateway", model: "Qwen/Qwen2.5-14B-Instruct" },
  },
  "follow-up": {
    task: "follow-up",
    dataClass: "phi",
    maxTokens: 500,
    temperature: 0.3,
    timeoutMs: 20_000,
    primary: { provider: "vllm", model: "Qwen/Qwen2.5-14B-Instruct" },
    secondary: { provider: "gateway", model: "Qwen/Qwen2.5-14B-Instruct" },
  },
};

function stripYamlScalar(raw: string): string {
  const trimmed = raw.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

function splitKeyValue(line: string): [string, string] | null {
  const idx = line.indexOf(":");
  if (idx <= 0) return null;
  const key = line.slice(0, idx).trim();
  const value = stripYamlScalar(line.slice(idx + 1));
  return [key, value];
}

/**
 * Parse the `tasks:` section of `config/llm-routes.yaml`.
 * Validates task names, `dataClass`, providers, and numeric budgets.
 */
export function parseLlmRoutesYaml(yamlText: string): LlmRoutesTable {
  const routes: LlmRoutesTable = {};
  const lines = yamlText.split(/\r?\n/);

  let inTasks = false;
  let currentTask: LLMTask | null = null;
  let currentTargetKey: "primary" | "secondary" | null = null;

  type PartialRoute = {
    dataClass?: string;
    maxTokens?: number;
    temperature?: number;
    timeoutMs?: number;
    primary: Partial<LlmRouteTarget>;
    secondary?: Partial<LlmRouteTarget>;
  };

  const drafts = new Map<LLMTask, PartialRoute>();

  for (const rawLine of lines) {
    const commentStripped = rawLine.replace(/#.*$/, "");
    if (!commentStripped.trim()) continue;

    const indent = commentStripped.search(/\S/);
    const trimmed = commentStripped.trim();

    if (indent === 0) {
      inTasks = trimmed === "tasks:";
      currentTask = null;
      currentTargetKey = null;
      continue;
    }
    if (!inTasks) continue;

    if (indent === 2 && trimmed.endsWith(":")) {
      const candidate = trimmed.slice(0, -1).trim();
      if (!VALID_TASKS.has(candidate)) {
        throw new Error(`Unknown LLMTask in routes YAML: "${candidate}"`);
      }
      currentTask = candidate as LLMTask;
      currentTargetKey = null;
      drafts.set(currentTask, { primary: {} });
      continue;
    }

    if (!currentTask) continue;
    const draft = drafts.get(currentTask)!;

    if (indent === 4) {
      if (trimmed === "primary:" || trimmed === "secondary:") {
        currentTargetKey = trimmed.slice(0, -1) as "primary" | "secondary";
        if (currentTargetKey === "secondary" && !draft.secondary) {
          draft.secondary = {};
        }
        continue;
      }
      currentTargetKey = null;
      const kv = splitKeyValue(trimmed);
      if (!kv) continue;
      const [key, value] = kv;
      if (key === "dataClass") draft.dataClass = value;
      else if (key === "maxTokens") draft.maxTokens = Number(value);
      else if (key === "temperature") draft.temperature = Number(value);
      else if (key === "timeoutMs") draft.timeoutMs = Number(value);
      continue;
    }

    if (indent >= 6 && currentTargetKey) {
      const kv = splitKeyValue(trimmed);
      if (!kv) continue;
      const [key, value] = kv;
      const target = currentTargetKey === "primary" ? draft.primary : (draft.secondary ??= {});
      if (key === "provider") {
        if (!VALID_PROVIDERS.has(value)) {
          throw new Error(`Unknown provider "${value}" in routes YAML for task "${currentTask}"`);
        }
        target.provider = value as LlmProviderId;
      } else if (key === "model") {
        target.model = value;
      } else if (key === "baseUrl" && value) {
        target.baseUrl = value;
      }
    }
  }

  for (const [task, draft] of drafts.entries()) {
    if (!draft.dataClass || !VALID_DATA_CLASSES.has(draft.dataClass)) {
      throw new Error(`Invalid or missing dataClass for task "${task}"`);
    }
    if (!Number.isFinite(draft.maxTokens) || (draft.maxTokens ?? 0) <= 0) {
      throw new Error(`Invalid maxTokens for task "${task}"`);
    }
    if (!Number.isFinite(draft.temperature) || (draft.temperature ?? -1) < 0) {
      throw new Error(`Invalid temperature for task "${task}"`);
    }
    if (!Number.isFinite(draft.timeoutMs) || (draft.timeoutMs ?? 0) <= 0) {
      throw new Error(`Invalid timeoutMs for task "${task}"`);
    }
    if (!draft.primary.provider || !draft.primary.model) {
      throw new Error(`Incomplete primary target for task "${task}"`);
    }
    const route: LlmTaskRoute = {
      task,
      dataClass: draft.dataClass as LlmDataClass,
      maxTokens: draft.maxTokens!,
      temperature: draft.temperature!,
      timeoutMs: draft.timeoutMs!,
      primary: {
        provider: draft.primary.provider,
        model: draft.primary.model,
        ...(draft.primary.baseUrl ? { baseUrl: draft.primary.baseUrl } : {}),
      },
    };
    if (draft.secondary) {
      if (!draft.secondary.provider || !draft.secondary.model) {
        throw new Error(`Incomplete secondary target for task "${task}"`);
      }
      route.secondary = {
        provider: draft.secondary.provider,
        model: draft.secondary.model,
        ...(draft.secondary.baseUrl ? { baseUrl: draft.secondary.baseUrl } : {}),
      };
    }
    routes[task] = route;
  }

  return routes;
}
