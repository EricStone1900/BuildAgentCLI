import { toChatReply, type createDeepSeekClient, type SystemPromptInput } from "../deepseek.js";
import { getTokenUsage } from "../cost.js";
import { DEFAULT_CONFIG } from "../config.js";
import { formatHistory } from "../history.js";
import {
  formatConversationStats,
  previewToolResult,
  limitToolResults,
  toApiMessages,
  type AgentMessage,
} from "./messages.js";
import type { ToolRegistry } from "./tool-registry.js";
import type { ToolContext } from "./tool.js";
import type { OnOutput } from "./output.js";
import { buildSystemPrompt, sectionsToString, splitPromptForCache, type SystemPrompt } from "./prompt.js";
import { describeRules, loadRules } from "./rules.js";

export class Agent {
  private readonly history: AgentMessage[] = [];
  private running = false;

  constructor(
    private readonly client: Pick<ReturnType<typeof createDeepSeekClient>, "completeMessage">,
    private readonly toolRegistry: ToolRegistry,
    private readonly cwd: string,
    private readonly maxTurns = DEFAULT_CONFIG.maxTurns,
    private readonly customSystemPrompt?: string,
  ) {}

  describeHistory(): string {
    return formatHistory(this.history);
  }

  describeRules(): string {
    if (this.customSystemPrompt !== undefined) return "自定义系统提示词已启用，当前未加载 RULES.md。";
    return describeRules(loadRules(this.cwd));
  }

  getSystemPrompt(now?: Date): SystemPrompt {
    if (this.customSystemPrompt !== undefined) {
      return { text: this.customSystemPrompt, sections: null };
    }
    const sections = buildSystemPrompt({
      tools: this.toolRegistry.getSortedTools(),
      cwd: this.cwd,
      now,
      rules: loadRules(this.cwd),
    });
    return { text: sectionsToString(sections), sections };
  }

  async run(prompt: string, signal?: AbortSignal, onOutput?: OnOutput): Promise<string> {
    if (this.running) throw new Error("Agent 正在处理另一项任务。");
    this.running = true;
    const start = this.history.length;
    this.history.push({ type: "user", role: "user", content: prompt, timestamp: Date.now() });
    let turns = 0;
    let completed = false;
    const toolContext: ToolContext = { cwd: this.cwd, abortSignal: signal };

    try {
      const tools = this.toolRegistry.toApiTools();
      const { text, sections } = this.getSystemPrompt();
      const systemPrompt: SystemPromptInput = sections
        ? splitPromptForCache(sections).map(({ text, cacheScope }) => ({
          type: "text",
          text,
          ...(cacheScope ? { cache_control: { type: cacheScope } } : {}),
        }))
        : text;
      while (turns < this.maxTurns) {
        signal?.throwIfAborted();
        turns++;
        const response = await this.client.completeMessage(toApiMessages(this.history), signal, tools, {
          systemPrompt,
          onUsage: (cost) => onOutput?.({ type: "usage", content: cost.summary() }),
          onRetry: (content) => onOutput?.({ type: "retry", content }),
        });
        const { content, stop_reason: stopReason } = response;
        this.history.push({
          type: "assistant",
          role: "assistant",
          content,
          timestamp: Date.now(),
          usage: getTokenUsage(response),
          stopReason,
        });
        signal?.throwIfAborted();

        if (stopReason === "max_tokens" || stopReason === "model_context_window_exceeded") {
          throw new Error(`DeepSeek 输出未完成，已达到 token 限制（${stopReason}）。`);
        }
        if (stopReason === "pause_turn") {
          throw new Error("DeepSeek 暂停了本轮响应（pause_turn）。");
        }

        const toolCalls = content.filter((block) => block.type === "tool_use");
        if (toolCalls.length === 0) {
          if (stopReason === "tool_use") throw new Error("DeepSeek 请求调用工具，但未返回工具调用内容。");
          const reply = toChatReply(response).text;
          completed = true;
          onOutput?.({ type: "assistant", content: reply });
          return reply;
        }

        // 最后一轮若仍请求工具，下一轮已无法把结果发给模型。
        if (turns === this.maxTurns) break;

        for (const block of content) {
          if (block.type === "text" && block.text) {
            onOutput?.({ type: "assistant", content: block.text });
          }
        }
        const toolResults = [];
        for (const call of toolCalls) {
          signal?.throwIfAborted();
          onOutput?.({ type: "tool_call", name: call.name, input: call.input });
          const result = await this.toolRegistry.execute(call, toolContext);
          toolResults.push(result);
          onOutput?.({
            type: "tool_result",
            name: call.name,
            content: previewToolResult(result.content),
            isError: result.is_error === true,
          });
        }
        signal?.throwIfAborted();

        this.history.push({
          type: "tool_result",
          role: "user",
          content: limitToolResults(toolResults),
          timestamp: Date.now(),
        });
      }

      throw new Error(`Agent 已达到 ${this.maxTurns} 轮模型请求上限。`);
    } finally {
      const currentRun = this.history.slice(start);
      const stats = formatConversationStats(this.history);
      // 未完成的请求可能留下无法配对的工具调用，不能带入下一次运行。
      if (!completed) this.history.length = start;
      this.running = false;

      onOutput?.({ type: "transcript", messages: currentRun });
      onOutput?.({ type: "stats", content: stats });
    }
  }
}
