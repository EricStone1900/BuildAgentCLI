import type { StreamEvent } from "../streaming/stream-handler.js";
import type { AgentMessage } from "./messages.js";

export type AgentOutput =
  | StreamEvent
  | { type: "stream_start" }
  | { type: "text_delta" | "text_done" | "retry" | "usage_delta" | "usage" | "stats" | "compact_status" | "budget_status"; content: string }
  | { type: "parallel_info"; total: number }
  | { type: "tool_progress"; toolUseId: string; completed: number; total: number }
  | { type: "sibling_abort"; cancelled: number }
  | { type: "tool_call"; toolUseId: string; name: string; input: unknown }
  | { type: "tool_result"; toolUseId: string; name: string; content: string; isError: boolean }
  | { type: "tool_cancelled"; toolUseId: string; name: string; content: string }
  | { type: "transcript"; messages: readonly AgentMessage[] };

export type OnOutput = (event: AgentOutput) => void;
