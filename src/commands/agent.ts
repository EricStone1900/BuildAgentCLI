import type { ResolvedConfig } from "../config.js";
import { formatConfig } from "../config.js";
import { describeSystemPrompt, formatSystemPromptPreview } from "../agent/prompt.js";
import { initRulesFile } from "../agent/rules.js";
import { createDeepSeekClient } from "../deepseek.js";
import { runConversation } from "../chat.js";
import { runPlainAgent } from "../ui/plain-output.js";
import { finishStartup, profileCheckpoint } from "../perf.js";
import { runUntilInterrupted } from "./interrupt.js";

export async function runAgentCommand(
  prompt: string, version: string, configPromise: Promise<ResolvedConfig>, readOnly: boolean, thinking: boolean,
) {
  const cwd = process.cwd();
  const isTTY = !prompt && process.stdin.isTTY && process.stdout.isTTY && process.stderr.isTTY;
  const [config, { Agent }, { createToolRegistry }, renderer] = await Promise.all([
    configPromise,
    import("../agent/agent.js").then((module) => {
      profileCheckpoint("agent_loaded");
      return module;
    }),
    import("../agent/tools.js").then((module) => {
      profileCheckpoint("tools_loaded");
      return module;
    }),
    isTTY ? import("../ui/render.js").then((module) => {
      profileCheckpoint("ink_loaded");
      return module;
    }) : undefined,
  ]);
  const { model, maxTurns, systemPrompt } = config.values;

  const client = createDeepSeekClient({ model, thinking, apiKey: config.apiKey });
  const registry = createToolRegistry(config.values, { readOnly });
  profileCheckpoint("tools_registered");
  const agent = new Agent(client, registry, cwd, maxTurns, systemPrompt, config.values, thinking);
  if (!prompt) {
    const tools = registry.getSortedTools();
    const describeHistory = () => agent.describeHistory();
    const describeConfig = () => formatConfig(config);
    const describeCost = () => client.cost.describe();
    const describeTools = () => [
      `[可用工具 · ${tools.length} 个]`,
      ...tools.map(({ name, isReadOnly, isConcurrencySafe, schema }) =>
        `${name} [${isReadOnly ? "只读" : "可写"}] [${isConcurrencySafe ? "并行" : "串行"}] ${schema.description}`),
    ].join("\n");
    const commands = new Map<string, () => string | Promise<string>>([
      ["/history", describeHistory],
      ["/context", () => agent.describeContext()],
      ["/config", describeConfig],
      ["/cost", describeCost],
      ["/tools", describeTools],
      ["/prompt", async () => describeSystemPrompt(await agent.getSystemPrompt(), tools.length)],
      ["/prompt full", async () => formatSystemPromptPreview(await agent.getSystemPrompt())],
      ["/rules", () => agent.describeRules()],
      ["/init", () => initRulesFile(cwd, readOnly)],
    ]);

    if (renderer) {
      const { renderAgent } = renderer;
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

  finishStartup("agent_ready");
  await runUntilInterrupted("Agent 已中断。", (signal) => runPlainAgent(agent, prompt, signal));
}
