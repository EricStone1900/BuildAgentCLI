import { Command } from "commander";
import { enableProfile, profileCheckpoint } from "../perf.js";

type ChatOptions = { model?: string; system?: string; maxTurns?: string; taskMode?: string };
type AgentOptions = ChatOptions & { readOnly?: boolean; thinking: boolean };

function configForCommand(command: Command) {
  const { model, system, maxTurns, taskMode } = command.optsWithGlobals<ChatOptions>();
  return import("../config.js").then(({ loadConfig }) => loadConfig({ model, systemPrompt: system, maxTurns, taskMode }));
}

export async function runProgram(version: string) {
  const program = new Command()
    .name("jackcli")
    .description("通过 DeepSeek 提问或进行多轮对话。直接运行 jackcli 可开始聊天。")
    .version(version, "-V, --version", "显示版本")
    .helpOption("-h, --help", "显示帮助")
    .configureHelp({ showGlobalOptions: true })
    .showHelpAfterError("运行 jackcli --help 查看用法。")
    .option("-m, --model <模型>", "指定模型")
    .option("-s, --system <提示词>", "设置系统提示词")
    .option("--profile", "在 stderr 输出启动性能分析");
  program.on("option:profile", enableProfile);
  program.hook("preAction", () => profileCheckpoint("command_selected"));

  program
    .command("chat", { isDefault: true })
    .description("开始多轮对话")
    .helpOption("-h, --help", "显示帮助")
    .action(async (_options: ChatOptions, command: Command) => {
      const [config, { runChatCommand }] = await Promise.all([configForCommand(command), import("./chat.js")]);
      await runChatCommand(config);
    });

  program
    .command("ask")
    .argument("<问题...>", "要发送的问题")
    .description("发送一次请求")
    .helpOption("-h, --help", "显示帮助")
    .action(async (words: string[], _options: ChatOptions, command: Command) => {
      const prompt = words.join(" ").trim();
      if (!prompt) throw new Error('请提供问题，例如 jackcli ask "什么是 AI Agent？"。');
      const [config, { runAskCommand }] = await Promise.all([configForCommand(command), import("./chat.js")]);
      await runAskCommand(prompt, config);
    });

  program
    .command("agent")
    .argument("[问题...]", "要交给 Agent 的任务，省略时进入交互模式")
    .description("运行可调用工具的 Agent")
    .option("--max-turns <轮次>", "设置 Agent 最大模型轮次")
    .option("--no-thinking", "关闭 Agent 思考模式")
    .option("--task-mode <模式>", "规划模式，todo 内存清单或 task 持久化任务图")
    .option("--read-only", "仅启用只读工具")
    .helpOption("-h, --help", "显示帮助")
    .action(async (words: string[] = [], { readOnly, thinking }: AgentOptions, command: Command) => {
      const prompt = words.join(" ").trim();
      if (words.length > 0 && !prompt) throw new Error('请提供任务，例如 jackcli agent "当前工作目录是什么？"。');
      const config = configForCommand(command);
      const run = import("./agent.js").then(({ runAgentCommand }) =>
        runAgentCommand(prompt, version, config, Boolean(readOnly), thinking));
      await Promise.all([config, run]);
    });

  program
    .command("exec <command>")
    .description("执行 shell 命令，包含危险命令检查、超时和输出限制")
    .helpOption("-h, --help", "显示帮助")
    .option("-t, --timeout <ms>", "超时时间（毫秒）")
    .option("--max-output-bytes <bytes>", "stdout 和 stderr 各自的最大字节数")
    .action(async (command: string, options: { timeout?: string; maxOutputBytes?: string }) => {
      const config = import("../config.js").then(({ loadConfig }) =>
        loadConfig({ shellTimeoutMs: options.timeout, shellMaxOutputBytes: options.maxOutputBytes }));
      const [{ values }, { runExecCommand }] = await Promise.all([config, import("./exec.js")]);
      await runExecCommand(command, values);
    });

  await program.parseAsync();
}
