import { agentScope } from "../runtime/agent-context.js";
import type { AppConfig } from "../../config.js";
import { execShell, TOOL_SHELL } from "../../shell.js";
import { buildTool } from "../tool.js";

export type BashSettings = Pick<AppConfig, "shellTimeoutMs" | "shellMaxOutputBytes">;

export function createBashTool({ shellTimeoutMs, shellMaxOutputBytes }: BashSettings) {
  return buildTool({
    name: "bash",
    schema: {
      description: `Execute a shell command with ${TOOL_SHELL} in the current working directory.`,
      input_schema: {
        type: "object",
        properties: { command: { type: "string", description: "The shell command to execute" } },
        required: ["command"],
        additionalProperties: false,
      },
    },
    async call(input, { cwd, abortSignal }) {
      if (!input || typeof input !== "object" || Array.isArray(input) || !("command" in input) ||
          typeof input.command !== "string" || !input.command.trim() || Object.keys(input).length !== 1) {
        throw new Error('bash 只接受一个非空字符串参数，例如 {"command":"pwd"}。');
      }

      const agent = agentScope.getStore();
      const result = await execShell(input.command, shellTimeoutMs, shellMaxOutputBytes, {
        cwd, signal: abortSignal, resources: agent?.depth ? agent.resources : undefined,
      });
      const output = [`exit code: ${result.exitCode}`];
      if (result.timedOut) output.push(`[超时] 命令超过 ${shellTimeoutMs} 毫秒。`);
      if (result.error) output.push(result.error);
      if (result.stdout) output.push(`stdout:\n${result.stdout}`);
      if (result.stderr) output.push(`stderr:\n${result.stderr}`);

      const content = output.join("\n");
      if (result.exitCode !== 0 || result.error || result.timedOut) throw new Error(content);
      return content;
    },
  });
}
