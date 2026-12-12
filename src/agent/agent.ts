import { ContextManager, type AgentClient } from "./context/context-manager.js";
import { estimate } from "./context/token-estimator.js";
import { isPromptTooLong } from "./context/reactive-compact.js";
import { toChatReply, type RequestOptions, type SystemPromptInput } from "../deepseek.js";
import { getTokenUsage } from "../cost.js";
import { DEFAULT_CONFIG } from "../config.js";
import { formatHistory } from "../history.js";
import {
  formatConversationStats,
  toApiMessages,
  type AgentMessage,
} from "./messages.js";
import type { ToolRegistry } from "./tool-registry.js";
import { StreamingToolExecutor } from "./tool-executor.js";
import type { OnOutput } from "./output.js";
import { buildSystemPrompt, sectionsToString, splitPromptForCache, type SystemPrompt } from "./prompt.js";
import { describeRules, loadRules } from "./rules.js";

export class Agent {
  private readonly context: ContextManager;
  private history: AgentMessage[] = [];
  private running = false;

  constructor(
    private readonly client: AgentClient,
    private readonly toolRegistry: ToolRegistry,
    private readonly cwd: string,
    private readonly maxTurns = DEFAULT_CONFIG.maxTurns,
    private readonly customSystemPrompt?: string,
    config = DEFAULT_CONFIG,
    thinking = true,
  ) {
    this.context = new ContextManager(config, thinking ? 16384 : 1024);
  }

  async describeContext() {
    const prompt = await this.getSystemPrompt();
    return this.context.describe(this.history, estimate(this.requestPrompt(prompt)) + estimate(this.toolRegistry.toApiTools()));
  }

  private requestPrompt({ text, sections }: SystemPrompt): SystemPromptInput {
    return sections ? splitPromptForCache(sections).map(({ text, cacheScope }) => ({
      type: "text",
      text,
      ...(cacheScope ? { cache_control: { type: cacheScope } } : {}),
    })) : text;
  }

  describeHistory(): string {
    return formatHistory(this.history);
  }

  async describeRules(): Promise<string> {
    if (this.customSystemPrompt !== undefined) return "自定义系统提示词已启用，当前未加载 RULES.md。";
    return describeRules(await loadRules(this.cwd));
  }

  async getSystemPrompt(now?: Date): Promise<SystemPrompt> {
    if (this.customSystemPrompt !== undefined) {
      return { text: this.customSystemPrompt, sections: null };
    }
    const sections = buildSystemPrompt({
      tools: this.toolRegistry.getSortedTools(),
      cwd: this.cwd,
      now,
      rules: await loadRules(this.cwd),
    });
    return { text: sectionsToString(sections), sections };
  }

  async run(prompt: string, signal?: AbortSignal, onOutput?: OnOutput): Promise<string> {
    if (this.running) throw new Error("Agent 正在处理另一项任务。");
    this.running = true;
    const currentRun: AgentMessage[] = [{ type: "user", role: "user", content: prompt, timestamp: Date.now() }];
    let history = [...this.history, ...currentRun];
    let turns = 0;
    let completed = false;

    try {
      const tools = this.toolRegistry.toApiTools();
      const systemPrompt = this.requestPrompt(await this.getSystemPrompt());
      const overhead = estimate(systemPrompt) + estimate(tools);
      const options: RequestOptions = {
        onUsage: (cost) => onOutput?.({ type: "usage", content: cost.summary() }),
        onRetry: (content) => onOutput?.({ type: "retry", content }),
      };
      const prepare = (reactive: boolean) =>
        this.context.prepare(history, overhead, this.client, options, reactive, signal, onOutput);
      const stream = () => {
        signal?.throwIfAborted();
        onOutput?.({ type: "stream_start" });
        return this.client.streamMessage(toApiMessages(history), signal, tools, {
          ...options,
          systemPrompt,
          onEvent: onOutput,
          onText: (content) => onOutput?.({ type: "text_delta", content }),
          onUsageDelta: (content) => onOutput?.({ type: "usage_delta", content }),
        });
      };
      while (turns < this.maxTurns) {
        signal?.throwIfAborted();
        turns++;
        history = await prepare(false);
        const response = await stream().catch(async (error) => {
          signal?.throwIfAborted();
          if (!isPromptTooLong(error)) throw error;
          onOutput?.({ type: "compact_status", content: "[响应式压缩] 输入超过上下文窗口，尝试恢复。" });
          history = await prepare(true);
          return stream();
        });
        const { content, stop_reason: stopReason } = response;
        const assistant: AgentMessage = {
          type: "assistant",
          role: "assistant",
          content,
          timestamp: Date.now(),
          usage: getTokenUsage(response),
          stopReason,
        };
        this.context.calibrate(assistant, assistant.usage.inputTokens, history, overhead);
        history.push(assistant);
        currentRun.push(assistant);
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
          onOutput?.({ type: "text_done", content: reply });
          return reply;
        }

        const text = content.flatMap((block) => block.type === "text" ? [block.text] : []).join("\n");
        onOutput?.({ type: "text_done", content: text });

        // 最后一轮若仍请求工具，下一轮已无法把结果发给模型。
        if (turns === this.maxTurns) break;
        const executor = new StreamingToolExecutor(this.toolRegistry, { cwd: this.cwd, abortSignal: signal }, onOutput);
        for (const call of toolCalls) executor.addTool(call);
        const toolResults = await executor.executeAll();

        const group: AgentMessage = {
          type: "tool_result",
          role: "user",
          content: await this.context.budget.apply(toolResults, this.context.config,
            (content) => onOutput?.({ type: "budget_status", content }), signal),
          timestamp: Date.now(),
        };
        history.push(group);
        currentRun.push(group);
      }

      throw new Error(`Agent 已达到 ${this.maxTurns} 轮模型请求上限。`);
    } finally {
      const stats = formatConversationStats(history);
      if (completed) this.history = history;
      this.running = false;

      onOutput?.({ type: "transcript", messages: currentRun });
      onOutput?.({ type: "stats", content: stats });
    }
  }
}
