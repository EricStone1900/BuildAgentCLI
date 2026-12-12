#!/usr/bin/env node

import { createRequire } from "node:module";
import { Command } from "commander";
import { Agent } from "./agent/agent.js";
import { describeSystemPrompt, formatSystemPromptPreview } from "./agent/prompt.js";
import { initRulesFile } from "./agent/rules.js";
import { createToolRegistry } from "./agent/tools.js";
import { printReply, runChat, runConversation } from "./chat.js";
import { createDeepSeekClient } from "./deepseek.js";
import { formatConfig, loadConfig } from "./config.js";
import { execShell } from "./shell.js";
import { runPlainAgent, writeDiagnostic } from "./ui/plain-output.js";

type ChatOptions = {
  model?: string;
  system?: string;
  maxTurns?: string;
};

type AgentOptions = ChatOptions & { readOnly?: boolean };

function configForCommand(command: Command) {
  const { model, system, maxTurns } = command.optsWithGlobals<ChatOptions>();
  return loadConfig({ model, systemPrompt: system, maxTurns });
}

function createClient(config: ReturnType<typeof loadConfig>) {
  return createDeepSeekClient({ ...config.values, apiKey: config.apiKey }, {
    onUsage: (cost) => writeDiagnostic(cost.summary()),
    onRetry: writeDiagnostic,
  });
}

const require = createRequire(import.meta.url);
const { version } = require("../package.json") as { version: string };

const program = new Command()
  .name("jackcli")
  .description("通过 DeepSeek 提问或进行多轮对话。直接运行 jackcli 可开始聊天。")
  .version(version, "-V, --version", "显示版本")
  .helpOption("-h, --help", "显示帮助")
  .configureHelp({ showGlobalOptions: true })
  .showHelpAfterError("运行 jackcli --help 查看用法。")
  .option("-m, --model <模型>", "指定模型")
  .option("-s, --system <提示词>", "设置系统提示词");

program
  .command("chat", { isDefault: true })
  .description("开始多轮对话")
  .helpOption("-h, --help", "显示帮助")
  .action(async (_options: ChatOptions, command: Command) => {
    const config = configForCommand(command);
    await runChat(createClient(config), () => formatConfig(config));
  });

program
  .command("ask")
  .argument("<问题...>", "要发送的问题")
  .description("发送一次请求")
  .helpOption("-h, --help", "显示帮助")
  .action(async (words: string[], _options: ChatOptions, command: Command) => {
    const prompt = words.join(" ").trim();
    if (!prompt) {
      throw new Error('请提供问题，例如 jackcli ask "什么是 AI Agent？"。');
    }
    const client = createClient(configForCommand(command));
    await runUntilInterrupted("请求已中断。", async (signal) => {
      printReply(await client.complete([{ role: "user", content: prompt }], signal));
    });
  });

program
  .command("agent")
  .argument("[问题...]", "要交给 Agent 的任务，省略时进入交互模式")
  .description("运行可调用工具的 Agent")
  .option("--max-turns <轮次>", "设置 Agent 最大模型轮次")
  .option("--read-only", "仅启用只读工具")
  .helpOption("-h, --help", "显示帮助")
  .action(async (words: string[] = [], { readOnly }: AgentOptions, command: Command) => {
    const prompt = words.join(" ").trim();
    if (words.length > 0 && !prompt) throw new Error('请提供任务，例如 jackcli agent "当前工作目录是什么？"。');

    const config = configForCommand(command);
    const { model, maxTurns, systemPrompt } = config.values;
    const cwd = process.cwd();
    const client = createDeepSeekClient({ model, apiKey: config.apiKey });
    const registry = createToolRegistry(config.values, { readOnly });
    const agent = new Agent(client, registry, cwd, maxTurns, systemPrompt);
    if (!prompt) {
      const tools = registry.getSortedTools();
      const describeHistory = () => agent.describeHistory();
      const describeConfig = () => formatConfig(config);
      const describeCost = () => client.cost.describe();
      const describeTools = () => [
        `[可用工具 · ${tools.length} 个]`,
        ...tools.map(({ name, isReadOnly, schema }) => `${name} [${isReadOnly ? "只读" : "可写"}] ${schema.description}`),
      ].join("\n");
      const commands = new Map([
        ["/history", describeHistory],
        ["/config", describeConfig],
        ["/cost", describeCost],
        ["/tools", describeTools],
        ["/prompt", () => describeSystemPrompt(agent.getSystemPrompt(), tools.length)],
        ["/prompt full", () => formatSystemPromptPreview(agent.getSystemPrompt())],
        ["/rules", () => agent.describeRules()],
        ["/init", () => initRulesFile(cwd, readOnly)],
      ]);

      if (process.stdin.isTTY && process.stdout.isTTY && process.stderr.isTTY) {
        const { renderAgent } = await import("./ui/render.js");
        await renderAgent({
          agent,
          version,
          model,
          cwd,
          toolCount: tools.length,
          readOnly: Boolean(readOnly),
          commands,
        });
        return;
      }

      await runConversation((input, signal) => runPlainAgent(agent, input, signal), commands);
      return;
    }

    await runUntilInterrupted("Agent 已中断。", (signal) => runPlainAgent(agent, prompt, signal));
  });

async function runUntilInterrupted(message: string, run: (signal: AbortSignal) => Promise<void>) {
  const controller = new AbortController();
  const interrupt = () => controller.abort();
  process.on("SIGINT", interrupt);

  try {
    await run(controller.signal);
  } catch (error) {
    if (!controller.signal.aborted) throw error;
    console.error(message);
    process.exitCode = 130;
  } finally {
    process.off("SIGINT", interrupt);
  }
}

program
  .command("exec <command>")
  .description("执行 shell 命令，包含危险命令检查、超时和输出限制")
  .helpOption("-h, --help", "显示帮助")
  .option("-t, --timeout <ms>", "超时时间（毫秒）")
  .option("--max-output-bytes <bytes>", "stdout 和 stderr 各自的最大字节数")
  .action(async (command: string, options: { timeout?: string; maxOutputBytes?: string }) => {
    const { values } = loadConfig({ shellTimeoutMs: options.timeout, shellMaxOutputBytes: options.maxOutputBytes });
    const result = await execShell(command, values.shellTimeoutMs, values.shellMaxOutputBytes);
    if (result.stdout) process.stdout.write(result.stdout);
    if (result.stderr) process.stderr.write(result.stderr);
    if (result.error) console.error(result.error);
    if (result.timedOut) console.error(`[超时] 命令超过 ${values.shellTimeoutMs} 毫秒。`);
    process.exitCode = result.exitCode;
  });

program.parseAsync().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : "CLI 运行失败。");
  process.exitCode = 1;
});
