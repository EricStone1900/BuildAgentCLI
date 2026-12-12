import { parseEnv } from "node:util";
import { startPrefetch } from "./prefetch.js";
import { profileCheckpoint } from "./perf.js";

export type AppConfig = {
  taskMode: "todo" | "task";
  model: string;
  systemPrompt: string | undefined;
  maxTurns: number;
  contextWindowTokens: number;
  autoCompactBuffer: number;
  microCompactKeepRecent: number;
  toolResultMaxChars: number;
  toolResultBudgetChars: number;
  shellTimeoutMs: number;
  shellMaxOutputBytes: number;
};

export const MAX_SHELL_TIMEOUT_MS = 2_147_483_647;
export const DEFAULT_CONFIG: Readonly<AppConfig> = {
  taskMode: "todo",
  model: "deepseek-flash",
  systemPrompt: undefined,
  maxTurns: 10,
  contextWindowTokens: 200_000,
  autoCompactBuffer: 13_000,
  microCompactKeepRecent: 5,
  toolResultMaxChars: 50_000,
  toolResultBudgetChars: 200_000,
  shellTimeoutMs: 30_000,
  shellMaxOutputBytes: 1024 * 1024,
};

export type ResolvedConfig = {
  values: AppConfig;
  sources: Record<keyof AppConfig, string>;
  apiKey: string | undefined;
};

function integer(value: unknown, maximum = Number.MAX_SAFE_INTEGER): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1 || value > maximum) {
    throw new Error(`必须是 1 到 ${maximum} 之间的整数`);
  }
  return value;
}

const fields: { [Key in keyof AppConfig]: { env: string; flag?: string; parse: (value: unknown) => AppConfig[Key]; numeric?: true } } = {
  taskMode: {
    env: "JACKCLI_TASK_MODE", flag: "--task-mode",
    parse(value: unknown) {
      if (value !== "task" && value !== "todo") throw new Error("必须为 todo 或 task");
      return value;
    },
  },
  model: {
    env: "MODEL_NAME", flag: "--model",
    parse(value: unknown) {
      if (typeof value !== "string" || !value.trim() || value.trim().startsWith("-")) {
        throw new Error("必须是有效的模型名称");
      }
      return value.trim();
    },
  },
  systemPrompt: {
    env: "JACKCLI_SYSTEM_PROMPT", flag: "--system",
    parse(value: unknown) {
      if (typeof value !== "string") throw new Error("必须是字符串");
      return value;
    },
  },
  maxTurns: { env: "JACKCLI_MAX_TURNS", flag: "--max-turns", parse: (value: unknown) => integer(value), numeric: true },
  contextWindowTokens: { env: "JACKCLI_CONTEXT_WINDOW_TOKENS", parse: (value: unknown) => integer(value), numeric: true },
  autoCompactBuffer: { env: "JACKCLI_AUTO_COMPACT_BUFFER", parse: (value: unknown) => integer(value), numeric: true },
  microCompactKeepRecent: { env: "JACKCLI_MICRO_COMPACT_KEEP_RECENT", parse: (value: unknown) => integer(value), numeric: true },
  toolResultMaxChars: { env: "JACKCLI_TOOL_RESULT_MAX_CHARS", parse: (value: unknown) => integer(value), numeric: true },
  toolResultBudgetChars: { env: "JACKCLI_TOOL_RESULT_BUDGET_CHARS", parse: (value: unknown) => integer(value), numeric: true },
  shellTimeoutMs: {
    env: "JACKCLI_SHELL_TIMEOUT_MS", flag: "--timeout",
    parse: (value: unknown) => integer(value, MAX_SHELL_TIMEOUT_MS), numeric: true,
  },
  shellMaxOutputBytes: {
    env: "JACKCLI_SHELL_MAX_OUTPUT_BYTES", flag: "--max-output-bytes",
    parse: (value: unknown) => integer(value), numeric: true,
  },
};

const configKeys = Object.keys(fields) as (keyof AppConfig)[];

export async function loadConfig(overrides: Partial<Record<keyof AppConfig, string>> = {}): Promise<ResolvedConfig> {
  const { globalPath, envPath, reads: [global, project, envFile] } = await startPrefetch();
  const values = { ...DEFAULT_CONFIG };
  const sources = Object.fromEntries(configKeys.map((key) => [key, "默认值"])) as ResolvedConfig["sources"];

  function apply<Key extends keyof AppConfig>(key: Key, raw: unknown, source: string, fromText = false) {
    const field = fields[key];
    const value = fromText && field.numeric && typeof raw === "string" && /^\d+$/.test(raw.trim())
      ? Number(raw.trim())
      : raw;
    try {
      values[key] = field.parse(value);
      sources[key] = source;
    } catch (error) {
      throw new Error(`配置 ${source} 的 ${key} ${(error as Error).message}`, { cause: error });
    }
  }

  function applyJson(raw: string, path: string) {
    let data: unknown;
    try {
      data = JSON.parse(raw);
    } catch (error) {
      throw new Error(`配置文件 ${path} 包含无效 JSON`, { cause: error });
    }
    if (!data || typeof data !== "object" || Array.isArray(data)) {
      throw new Error(`配置文件 ${path} 必须包含一个 JSON 对象`);
    }
    for (const [key, value] of Object.entries(data)) {
      if (!Object.hasOwn(fields, key)) throw new Error(`配置文件 ${path} 包含未知字段 ${key}`);
      apply(key as keyof AppConfig, value, path);
    }
  }

  if (global.status === "rejected") throw global.reason;
  if (global.value !== undefined) applyJson(global.value, globalPath);
  if (project.status === "rejected") throw project.reason;
  if (project.value) applyJson(project.value.raw, project.value.path);
  if (envFile.status === "rejected") throw envFile.reason;
  const dotenv = parseEnv(envFile.value ?? "");
  for (const key of configKeys) {
    const { env, flag } = fields[key];
    const exported = process.env[env];
    const envValue = exported ?? dotenv[env];
    if (envValue !== undefined) apply(key, envValue, exported === undefined ? `${envPath}（${env}）` : `环境变量 ${env}`, true);
    const override = overrides[key];
    if (override !== undefined) apply(key, override, `CLI ${flag}`, true);
  }

  const apiKey = (process.env.DS_API_KEY ?? dotenv.DS_API_KEY)?.trim();
  profileCheckpoint("config_resolved");
  return { values, sources, apiKey };
}

export function formatConfig({ values, sources }: ResolvedConfig): string {
  const rows = configKeys.map((key) => `${key} = ${JSON.stringify(values[key]) ?? "未设置"}（${sources[key]}）`);
  return ["[当前配置]", ...rows].join("\n");
}
