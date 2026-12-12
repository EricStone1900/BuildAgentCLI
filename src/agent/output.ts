import type { AgentMessage } from "./messages.js";

export type AgentOutput =
  | { type: "assistant" | "retry" | "usage" | "stats"; content: string }
  | { type: "tool_call"; name: string; input: unknown }
  | { type: "tool_result"; name: string; content: string; isError: boolean }
  | { type: "transcript"; messages: readonly AgentMessage[] };

export type OnOutput = (event: AgentOutput) => void;
