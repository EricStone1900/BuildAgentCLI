import { stdin, stderr } from "node:process";
import { createInterface } from "node:readline";
import type { ChatMessage, ChatReply, createDeepSeekClient } from "./deepseek.js";
import { formatHistory } from "./history.js";

export function printReply(reply: ChatReply, historyLength?: number) {
  console.log(reply.text);
  const history = historyLength === undefined ? "" : ` | 历史 ${historyLength} 条`;
  console.error(
    `[输入 ${reply.inputTokens} tokens | 输出 ${reply.outputTokens} tokens | 停止原因 ${reply.stopReason ?? "未知"}${history}]`,
  );
}

export async function runChat(client: ReturnType<typeof createDeepSeekClient>, describeConfig: () => string) {
  const history: ChatMessage[] = [];
  await runConversation(async (prompt, signal) => {
    const userMessage = { role: "user", content: prompt } as const;
    const reply = await client.complete([...history, userMessage], signal);
    history.push(userMessage, { role: "assistant", content: reply.text });
    printReply(reply, history.length);
  }, () => formatHistory(history), describeConfig, () => client.cost.describe());
}

export async function runConversation(
  onPrompt: (prompt: string, signal: AbortSignal) => Promise<void>,
  describeHistory: () => string,
  describeConfig: () => string,
  describeCost: () => string,
  describeTools?: () => string,
) {
  const interactive = Boolean(stdin.isTTY && stderr.isTTY);
  const lines = createInterface({ input: stdin, output: stderr, terminal: interactive, prompt: "用户>: " });
  const controller = new AbortController();

  const interrupt = () => {
    process.exitCode = 130;
    controller.abort();
    lines.close();
  };
  lines.on("SIGINT", interrupt);
  process.on("SIGINT", interrupt);

  try {
    if (interactive) {
      const toolsHint = describeTools ? "，/tools 查看可用工具" : "";
      console.error(`输入 /history 查看消息结构，/config 查看配置，/cost 查看会话成本${toolsHint}，输入 exit 或按 Ctrl+D 退出。`);
      lines.prompt();
    }

    for await (const line of lines) {
      const prompt = line.trim();
      if (controller.signal.aborted || prompt.toLowerCase() === "exit") break;

      if (prompt === "/history") {
        console.error(describeHistory());
      } else if (prompt === "/config") {
        console.error(describeConfig());
      } else if (prompt === "/cost") {
        console.error(describeCost());
      } else if (prompt === "/tools" && describeTools) {
        console.error(describeTools());
      } else if (prompt) {
        try {
          await onPrompt(prompt, controller.signal);
        } catch (error) {
          if (controller.signal.aborted) break;
          console.error(error instanceof Error ? error.message : "DeepSeek 请求失败。");
        }
      }

      if (interactive) lines.prompt();
    }
  } finally {
    process.off("SIGINT", interrupt);
    lines.close();
  }
}
