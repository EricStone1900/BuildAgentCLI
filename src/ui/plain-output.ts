import { stderr, stdout } from "node:process";
import { formatMessage } from "../agent/messages.js";
import type { OnOutput } from "../agent/output.js";
import type { Agent } from "../agent/agent.js";
import { messageFromOutput } from "./message.js";

export function writeDiagnostic(content: string): void {
  stderr.write(content + "\n");
}

const onOutput: OnOutput = (event) => {
  switch (event.type) {
    case "parallel_info":
      writeDiagnostic(`[工具] 并行执行 ${event.total} 个工具。`);
      break;
    case "sibling_abort": {
      const message = messageFromOutput(event);
      if (message?.type === "retry") writeDiagnostic(message.content);
      break;
    }
    case "transcript":
      for (const message of event.messages) {
        const formatted = formatMessage(message);
        if (formatted) writeDiagnostic(formatted);
      }
      break;
    case "fallback":
    case "retry":
    case "usage":
    case "compact_status":
    case "budget_status":
    case "stats":
      writeDiagnostic(event.content);
      break;
  }
};

export async function runPlainAgent(agent: Agent, prompt: string, signal: AbortSignal): Promise<void> {
  const reply = await agent.run(prompt, signal, onOutput);
  stdout.write(reply + "\n");
}
