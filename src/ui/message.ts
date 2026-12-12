import { stripVTControlCharacters } from "node:util";
import type { AgentOutput } from "../agent/output.js";

export type MessageContent =
  | { type: "user" | "assistant" | "system" | "error" | "retry" | "usage"; content: string }
  | { type: "tool_call"; name: string; input: unknown }
  | { type: "tool_result"; name: string; content: string; isError: boolean };

export type Message = MessageContent & { id: number; timestamp: number };

export function messageFromOutput(output: AgentOutput): MessageContent | undefined {
  switch (output.type) {
    case "transcript":
      // The UI has already received the individual events in execution order.
      return;
    case "stats":
      return { type: "usage", content: output.content };
    case "assistant":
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
