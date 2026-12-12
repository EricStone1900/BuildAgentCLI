import type { AppConfig } from "../config.js";
import { finishStartup } from "../perf.js";
import { execShell } from "../shell.js";

export async function runExecCommand(command: string, values: AppConfig) {
  finishStartup("exec_ready");
  const result = await execShell(command, values.shellTimeoutMs, values.shellMaxOutputBytes);
  if (result.stdout) process.stdout.write(result.stdout);
  if (result.stderr) process.stderr.write(result.stderr);
  if (result.error) console.error(result.error);
  if (result.timedOut) console.error(`[超时] 命令超过 ${values.shellTimeoutMs} 毫秒。`);
  process.exitCode = result.exitCode;
}
