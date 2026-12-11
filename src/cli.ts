#!/usr/bin/env node

import { loadEnvFile } from "node:process";
import { printReply, runChat } from "./chat.js";
import { createDeepSeekClient } from "./deepseek.js";

const usage = `用法
  build-agent ask "<问题>"    发送一次请求
  build-agent chat           开始多轮对话
  build-agent --help         显示帮助`;

async function main() {
  const [command, ...args] = process.argv.slice(2);
  if (!command || command === "--help" || command === "-h") {
    console.log(usage);
    return;
  }

  if (command !== "ask" && command !== "chat") {
    throw new Error(`未知命令 ${command}。运行 build-agent --help 查看用法。`);
  }

  const prompt = args.join(" ").trim();
  if (command === "ask" && !prompt) {
    throw new Error('请提供问题，例如 build-agent ask "什么是 AI Agent？"。');
  }
  if (command === "chat" && args.length > 0) {
    throw new Error("chat 不接受参数。启动后可在终端输入问题。");
  }

  try {
    loadEnvFile();
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) {
      throw error;
    }
  }

  const client = createDeepSeekClient();
  if (command === "chat") {
    await runChat(client);
    return;
  }

  printReply(await client.complete([{ role: "user", content: prompt }]));
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : "CLI 运行失败。");
  process.exitCode = 1;
});
