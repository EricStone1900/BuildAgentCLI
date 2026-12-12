export type CommandResult =
  | { type: "message"; content: string | Promise<string> }
  | { type: "clear" }
  | { type: "exit" };

type Command = {
  name: string;
  aliases?: string[];
  description: string;
  execute: () => CommandResult;
};

export function createCommandRouter(queries: ReadonlyMap<string, () => string | Promise<string>>) {
  const commands: Command[] = [
    { name: "/help", description: "查看帮助", execute: () => ({ type: "message", content: help() }) },
    { name: "/clear", description: "清空对话显示，保留会话上下文", execute: () => ({ type: "clear" }) },
  ];
  const descriptions = new Map([
    ["/tools", "查看可用工具与读写权限"],
    ["/context", "查看上下文占用、压缩与熔断状态"],
    ["/history", "查看模型上下文结构"],
    ["/config", "查看当前配置及来源"],
    ["/cost", "查看会话用量与成本"],
    ["/prompt", "查看系统提示词结构"],
    ["/prompt full", "查看完整系统提示词"],
    ["/rules", "查看当前加载的规则文件"],
    ["/init", "在当前目录创建 RULES.md"],
  ]);
  for (const [name, query] of queries) {
    commands.push({
      name, description: descriptions.get(name) ?? "查看会话信息",
      execute: () => ({ type: "message", content: query() }),
    });
  }
  commands.push({
    name: "/exit", aliases: ["/quit", "exit"], description: "退出会话", execute: () => ({ type: "exit" }),
  });

  function help() {
    return [
      "JackCLI 帮助", "",
      ...commands.map(({ name, aliases, description }) =>
        `  ${[name, ...(aliases ?? [])].join(" / ")}  ${description}`),
      "",
      "Enter 发送  ·  ↑↓ 浏览历史  ·  Backspace 删除",
      "Esc 或 Ctrl+D 退出  ·  Ctrl+C 中断并退出",
    ].join("\n");
  }

  const routes = new Map<string, Command>();
  for (const command of commands) {
    for (const name of [command.name, ...(command.aliases ?? [])]) routes.set(name, command);
  }

  return (prompt: string): CommandResult | undefined => {
    const name = prompt.toLowerCase() === "exit" ? "exit" : prompt;
    return routes.get(name)?.execute();
  };
}
