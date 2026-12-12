import { printReply, runChat } from "../chat.js";
import { formatConfig, type ResolvedConfig } from "../config.js";
import { createDeepSeekClient } from "../deepseek.js";
import { finishStartup } from "../perf.js";
import { writeDiagnostic } from "../ui/plain-output.js";
import { runUntilInterrupted } from "./interrupt.js";

function createClient(config: ResolvedConfig) {
  return createDeepSeekClient({ ...config.values, apiKey: config.apiKey }, {
    onUsage: (cost) => writeDiagnostic(cost.summary()),
    onRetry: writeDiagnostic,
  });
}

export async function runChatCommand(config: ResolvedConfig) {
  await runChat(createClient(config), () => formatConfig(config));
}

export async function runAskCommand(prompt: string, config: ResolvedConfig) {
  const client = createClient(config);
  finishStartup("ask_ready");
  await runUntilInterrupted("请求已中断。", async (signal) => {
    printReply(await client.complete([{ role: "user", content: prompt }], signal));
  });
}
