import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { profileCheckpoint } from "./perf.js";

async function readOptionalFile(path: string): Promise<string | undefined> {
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw new Error(`无法读取配置文件 ${path}：${(error as Error).message}`, { cause: error });
  }
}

async function findProjectConfig(cwd: string) {
  for (let dir = cwd; ; dir = dirname(dir)) {
    const path = join(dir, ".jackcli.json");
    const raw = await readOptionalFile(path);
    if (raw !== undefined) return { path, raw };
    if (dirname(dir) === dir) return;
  }
}

export async function startPrefetch(cwd = process.cwd(), home = homedir()) {
  profileCheckpoint("prefetch_start");
  const globalPath = join(home, ".jackcli", "config.json");
  const envPath = join(cwd, ".env");
  // Wait concurrently, then surface read failures in configuration precedence order.
  const reads = await Promise.allSettled([
    readOptionalFile(globalPath), findProjectConfig(cwd), readOptionalFile(envPath),
  ] as const);
  profileCheckpoint("prefetch_done");
  return { globalPath, envPath, reads };
}
