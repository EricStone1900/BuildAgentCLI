import type { AgentMessage } from "../messages.js";

// Approximate ASCII at three characters per token, CJK at one per token.
export function estimate(value: unknown): number {
  return Math.ceil(Buffer.byteLength(JSON.stringify(value), "utf8") / 3);
}

export function estimateHistory(messages: AgentMessage[], overhead: number): number {
  let total = overhead;
  for (const { role, content } of messages) total += estimate({ role, content });
  return total;
}

export function thresholds(window: number, buffer: number, output: number) {
  const auto = window - buffer - output;
  if (auto <= 0) throw new Error("contextWindowTokens 必须大于输出上限与 autoCompactBuffer 之和。");
  return { auto, micro: Math.floor(auto * 0.7) };
}
