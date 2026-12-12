import { spawn } from "node:child_process";
import { constants } from "node:os";
import { StringDecoder } from "node:string_decoder";

import { DEFAULT_CONFIG, MAX_SHELL_TIMEOUT_MS } from "./config.js";

const KILL_GRACE_MS = 3_000;
export const TOOL_SHELL = "/bin/sh";

const dangerousCommands = [
  { pattern: /\brm\s+(?:[^\n;&|]*?\s)?["']?\/+(?:\*)?["']?(?=$|[\s;&|<>])/, reason: "删除根目录或其内容" },
  { pattern: /\bmkfs\b/, reason: "格式化文件系统" },
  { pattern: /\bdd\b[^\n;&|]*\bof=["']?\/dev\//, reason: "直接写入设备" },
  { pattern: />\s*["']?\/dev\/(?:sd|vd|nvme|disk|rdisk|mmcblk)/, reason: "重定向到磁盘设备" },
  { pattern: /\b(?:shutdown|reboot|poweroff|halt)\b/, reason: "关闭或重启系统" },
  { pattern: /:\s*\(\s*\)\s*\{\s*:\s*\|\s*:\s*&\s*\}\s*;\s*:/, reason: "无限派生进程" },
];

export function isDangerous(command: string): string | undefined {
  return dangerousCommands.find(({ pattern }) => pattern.test(command))?.reason;
}

type ShellResult = {
  stdout: string;
  stderr: string;
  exitCode: number;
  timedOut: boolean;
  error?: string;
};

function collectOutput(maxBytes: number) {
  const chunks: Buffer[] = [];
  let size = 0;
  let truncated = false;

  return {
    append(chunk: Buffer) {
      const remaining = maxBytes - size;
      if (chunk.length > remaining) truncated = true;
      if (remaining === 0) return;
      const kept = chunk.subarray(0, remaining);
      chunks.push(kept);
      size += kept.length;
    },
    text() {
      const buffer = Buffer.concat(chunks, size);
      if (!truncated) return buffer.toString("utf8");
      // 截断点可能落在一个 UTF-8 字符的中间。
      return new StringDecoder("utf8").write(buffer) + "\n[输出已截断]\n";
    },
  };
}

export async function execShell(
  command: string,
  timeoutMs = DEFAULT_CONFIG.shellTimeoutMs,
  maxOutputBytes = DEFAULT_CONFIG.shellMaxOutputBytes,
  { cwd, signal, resources }: {
    cwd?: string;
    signal?: AbortSignal;
    resources?: Set<() => void | Promise<void>>;
  } = {},
): Promise<ShellResult> {
  signal?.throwIfAborted();
  const failure = (error: string): ShellResult => ({
    stdout: "", stderr: "", exitCode: 1, timedOut: false, error,
  });

  if (!command.trim()) return failure("请提供要执行的命令。");
  const danger = isDangerous(command);
  if (danger) return failure(`[安全拦截] ${danger}。`);
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > MAX_SHELL_TIMEOUT_MS) {
    return failure("超时时间超出允许范围。");
  }
  if (!Number.isSafeInteger(maxOutputBytes) || maxOutputBytes < 1) return failure("输出字节限制必须是正整数。");
  if (process.platform === "win32") return failure("exec 需要支持 Unix 进程组的环境。");

  return new Promise((resolve) => {
    // 在 Unix 上创建独立进程组，使终止信号可以发送给同组的派生进程。
    const child = spawn(TOOL_SHELL, ["-c", command], {
      cwd,
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const stdout = collectOutput(maxOutputBytes);
    const stderr = collectOutput(maxOutputBytes);
    let error: string | undefined;
    let exitCode = 1;
    let closed = false;
    let stopReason: "timeout" | "SIGINT" | "SIGTERM" | undefined;
    let killTimer: ReturnType<typeof setTimeout> | undefined;

    function signalGroup(signal: NodeJS.Signals | 0): boolean {
      if (child.pid === undefined) return false;
      try {
        process.kill(-child.pid, signal);
        return true;
      } catch (cause) {
        if ((cause as NodeJS.ErrnoException).code === "ESRCH") return false;
        error ??= `无法向子进程组发送信号：${(cause as Error).message}`;
        return true;
      }
    }

    // Shell may exit before a redirected background process in its group.
    const cleanup = async () => {
      if (!signalGroup("SIGTERM")) return;
      await new Promise((resolve) => setTimeout(resolve, KILL_GRACE_MS));
      signalGroup("SIGKILL");
    };
    resources?.add(cleanup);

    function finish() {
      if (resources && !signalGroup(0)) resources.delete(cleanup);
      clearTimeout(timeout);
      clearTimeout(killTimer);
      process.off("SIGINT", interrupt);
      process.off("SIGTERM", terminate);
      signal?.removeEventListener("abort", interrupt);
      resolve({
        stdout: stdout.text(),
        stderr: stderr.text(),
        exitCode: stopReason === "timeout" ? 124
          : stopReason ? 128 + constants.signals[stopReason]
          : exitCode,
        timedOut: stopReason === "timeout",
        error,
      });
    }

    function stop(reason: NonNullable<typeof stopReason>) {
      if (stopReason) return;
      stopReason = reason;
      clearTimeout(timeout);
      signalGroup("SIGTERM");
      killTimer = setTimeout(() => {
        signalGroup("SIGKILL");
        killTimer = undefined;
        // 脱离进程组的进程可能还持有管道。终止后不再等它关闭输出。
        child.stdout.destroy();
        child.stderr.destroy();
        if (closed) finish();
      }, KILL_GRACE_MS);
    }

    const interrupt = () => stop("SIGINT");
    const terminate = () => stop("SIGTERM");
    const timeout = setTimeout(() => stop("timeout"), timeoutMs);
    process.on("SIGINT", interrupt);
    process.on("SIGTERM", terminate);
    signal?.addEventListener("abort", interrupt, { once: true });

    child.stdout.on("data", stdout.append);
    child.stderr.on("data", stderr.append);
    child.on("error", (cause) => {
      error = `无法启动命令：${cause.message}`;
    });
    child.once("close", (code, signal) => {
      closed = true;
      exitCode = code ?? (signal ? 128 + constants.signals[signal] : 1);
      // Shell 可能先退出，同组的派生进程仍需等待或强制终止。
      if (killTimer && signalGroup(0)) return;
      finish();
    });
  });
}
