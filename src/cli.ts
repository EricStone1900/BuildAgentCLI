#!/usr/bin/env node

import { createRequire } from "node:module";
import { loadEnvFile } from "node:process";
import { Command, InvalidArgumentError } from "commander";
import { printReply, runChat } from "./chat.js";
import { createDeepSeekClient } from "./deepseek.js";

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
    printReply(await client.complete([{ role: "user", content: prompt }]));
  });

program.parseAsync().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : "CLI 运行失败。");
  process.exitCode = 1;
});
