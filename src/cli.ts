#!/usr/bin/env node

import { createRequire } from "node:module";
import { loadEnvFile } from "node:process";
import { Command, InvalidArgumentError } from "commander";
import { Agent } from "./agent/agent.js";
import { printReply, runChat, runConversation } from "./chat.js";
import { createDeepSeekClient } from "./deepseek.js";
import { DEFAULT_TIMEOUT_MS, MAX_TIMEOUT_MS, execShell } from "./shell.js";

type ChatOptions = {
  model?: string;
  system?: string;
};

function createClientForCommand(command: Command) {
  const { model, system } = command.optsWithGlobals<ChatOptions>();
  try {
    loadEnvFile();
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) {
      throw error;
    }
  }

  return createDeepSeekClient({ model, systemPrompt: system });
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
  .option("-m, --model <模型>", "指定模型，默认使用 MODEL_NAME 或 deepseek-flash", (value) => {
    const model = value.trim();
    if (!model || model.startsWith("-")) {
      throw new InvalidArgumentError("请输入有效的模型名称。");
    }
    return model;
  })
  .option("-s, --system <提示词>", "设置系统提示词");

program
  .command("chat", { isDefault: true })
  .description("开始多轮对话")
  .helpOption("-h, --help", "显示帮助")
  .action(async (_options: ChatOptions, command: Command) => {
    await runChat(createClientForCommand(command));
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
    const client = createClientForCommand(command);
    await runUntilInterrupted("请求已中断。", async (signal) => {
      printReply(await client.complete([{ role: "user", content: prompt }], signal));
    });
  });

program
  .command("agent")
  .argument("[问题...]", "要交给 Agent 的任务，省略时进入交互模式")
  .description("运行可调用工具的 Agent")
  .helpOption("-h, --help", "显示帮助")
  .action(async (words: string[] = [], _options: ChatOptions, command: Command) => {
    const prompt = words.join(" ").trim();
    if (words.length > 0 && !prompt) throw new Error('请提供任务，例如 jackcli agent "当前工作目录是什么？"。');

    const agent = new Agent(createClientForCommand(command));
    if (!prompt) {
      await runConversation(async (input, signal) => {
        console.log(await agent.run(input, signal));
      }, () => agent.describeHistory());
      return;
    }

    await runUntilInterrupted("Agent 已中断。", async (signal) => {
      console.log(await agent.run(prompt, signal));
    });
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
  .option("-t, --timeout <ms>", "超时时间（毫秒）", (value) => {
    const timeout = Number(value);
    if (!/^\d+$/.test(value) || timeout < 1 || timeout > MAX_TIMEOUT_MS) {
      throw new InvalidArgumentError(`超时时间必须是 1 到 ${MAX_TIMEOUT_MS} 之间的整数。`);
    }
    return timeout;
  }, DEFAULT_TIMEOUT_MS)
  .action(async (command: string, options: { timeout: number }) => {
    const result = await execShell(command, options.timeout);
    if (result.stdout) process.stdout.write(result.stdout);
    if (result.stderr) process.stderr.write(result.stderr);
    if (result.error) console.error(result.error);
    if (result.timedOut) console.error(`[超时] 命令超过 ${options.timeout} 毫秒。`);
    process.exitCode = result.exitCode;
  });

program.parseAsync().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : "CLI 运行失败。");
  process.exitCode = 1;
});
