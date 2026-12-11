import { stdin, stderr } from "node:process";
import { createInterface } from "node:readline";
import type { ChatMessage, ChatReply, createDeepSeekClient } from "./deepseek.js";

export function printReply(reply: ChatReply, historyLength?: number) {
  console.log(reply.text);
  const history = historyLength === undefined ? "" : ` | 历史 ${historyLength} 条`;
  console.error(
    `[输入 ${reply.inputTokens} tokens | 输出 ${reply.outputTokens} tokens | 停止原因 ${reply.stopReason ?? "未知"}${history}]`,
  );
}

export async function runChat(client: ReturnType<typeof createDeepSeekClient>) {
  const interactive = Boolean(stdin.isTTY && stderr.isTTY);
  const lines = createInterface({ input: stdin, output: stderr, terminal: interactive, prompt: "你: " });
  const history: ChatMessage[] = [];
  const controller = new AbortController();

  lines.on("SIGINT", () => {
    process.exitCode = 130;
    controller.abort();
    lines.close();
  });

  try {
    if (interactive) {
      console.error("输入 exit 或按 Ctrl+D 退出。");
      lines.prompt();
    }

    for await (const line of lines) {
      const prompt = line.trim();
      if (controller.signal.aborted || prompt.toLowerCase() === "exit") break;

      if (prompt) {
        const userMessage = { role: "user", content: prompt } as const;
        try {
          const reply = await client.complete([...history, userMessage], controller.signal);
          history.push(userMessage, { role: "assistant", content: reply.text });
          printReply(reply, history.length);
        } catch (error) {
          if (controller.signal.aborted) break;
          console.error(error instanceof Error ? error.message : "DeepSeek 请求失败。");
        }
      }

      if (interactive) lines.prompt();
    }
  } finally {
    lines.close();
  }
}
