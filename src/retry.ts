import { setTimeout as delay } from "node:timers/promises";
import Anthropic from "@anthropic-ai/sdk";

const MAX_RETRIES = 3;
const MAX_DELAY_MS = 30_000;
const RETRYABLE_STATUSES = new Set([408, 429, 500, 502, 503, 504, 529]);

function retryReason(error: unknown): string | undefined {
  if (error instanceof Anthropic.APIConnectionTimeoutError) return "请求超时";
  if (error instanceof Anthropic.APIConnectionError) return "连接失败";
  if (error instanceof Anthropic.APIError && error.status !== undefined && RETRYABLE_STATUSES.has(error.status)) {
    return `HTTP ${error.status}`;
  }
}

function retryAfterMs(error: unknown): number | undefined {
  if (!(error instanceof Anthropic.APIError)) return;
  const value = error.headers?.get("retry-after")?.trim();
  if (!value) return;
  if (/^\d+$/.test(value)) return Number(value) * 1000;
  if (!/^[a-z]{3}[ ,]/i.test(value)) return;
  const time = Date.parse(value);
  if (Number.isFinite(time)) return Math.max(0, time - Date.now());
}

export async function withRetry<T>(
  request: () => Promise<T>,
  signal?: AbortSignal,
  onRetry?: (message: string) => void,
): Promise<T> {
  for (let retries = 0; ; retries++) {
    signal?.throwIfAborted();
    try {
      return await request();
    } catch (error) {
      signal?.throwIfAborted();
      const reason = retryReason(error);
      if (!reason || retries === MAX_RETRIES) throw error;

      const serverDelay = retryAfterMs(error);
      if (serverDelay !== undefined && serverDelay > MAX_DELAY_MS) {
        onRetry?.(`[重试] ${reason}，服务端要求等待超过 30 秒，请稍后重试。`);
        throw error;
      }

      const delayMs = serverDelay ?? (1000 * 2 ** retries + Math.floor(Math.random() * 1000));
      onRetry?.(`[重试] ${reason}，第 ${retries + 1}/${MAX_RETRIES} 次重试，等待 ${delayMs}ms。`);
      await delay(delayMs, undefined, { signal });
    }
  }
}
