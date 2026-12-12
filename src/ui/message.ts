import { stripVTControlCharacters } from "node:util";
import type { AgentOutput } from "../agent/output.js";

export type MessageContent =
  | { type: "user" | "assistant" | "system" | "error" | "retry" | "usage"; content: string }
  | { type: "tool_call"; name: string; input: unknown }
  | { type: "tool_result"; name: string; content: string; isError: boolean }
  | { type: "tool_cancelled"; name: string; content: string };

export type Message = MessageContent & { id: number; timestamp: number };

export function messageFromOutput(output: AgentOutput): MessageContent | undefined {
  switch (output.type) {
    case "fallback":
      return { type: "retry", content: output.content };
    case "sibling_abort":
      return { type: "retry", content: `同轮 Bash 工具失败，已取消剩余 ${output.cancelled} 个工具。` };
    case "transcript":
    case "thinking_start":
    case "thinking_delta":
    case "thinking_done":
    case "tool_start":
    case "tool_input_delta":
    case "tool_input_done":
    case "stream_start":
    case "text_delta":
    case "usage_delta":
    case "parallel_info":
    case "tool_progress":
      // The UI has already received the individual events in execution order.
      return;
    case "compact_status":
    case "budget_status":
      return { type: "system", content: output.content };
    case "stats":
      return { type: "usage", content: output.content };
    case "text_done":
      return output.content.trim() ? { type: "assistant", content: output.content } : undefined;
    case "retry":
    case "usage":
      return { type: output.type, content: output.content };
    default:
      return output;
  }
}

export function cleanMessageText(content: string): string {
  return stripVTControlCharacters(content).replace(/\r\n/g, "\n").replace(/[^\P{Cc}\t\n]/gu, "");
}
