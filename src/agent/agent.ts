import { createSubagentContext, filterToolsForAgent } from "./subagent/subagent-context.js";
import { AgentContext, agentScope } from "./runtime/agent-context.js";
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
import { ToolRegistry } from "./tool-registry.js";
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
    private readonly thinking = true,
    readonly runtime = new AgentContext(cwd, toolRegistry.readOnly),
  ) {
    this.context = new ContextManager(config, thinking ? 16384 : 1024);
  }

  get toolCount() {
    return this.toolRegistry.getSortedTools().length;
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

  private async runChild(task: string, readOnly: boolean, background: boolean, signal?: AbortSignal, taskId?: string) {
    const manager = this.runtime.session.background;
    const persist = background && this.context.config.taskMode === "task";
    if (taskId && !persist) throw new Error("taskId 仅适用于 task 模式下的后台任务。");
    if (background) manager.assertCapacity();
    const child = createSubagentContext(this.runtime, readOnly, background, signal);
    if (persist) {
      const { claimBackgroundTask } = await import("./tasks/task-session.js");
      taskId = await claimBackgroundTask(child, task, taskId, signal);
    }
    const run = async () => {
      try {
        const tools = filterToolsForAgent(this.toolRegistry.getAll(), child);
        const registry = new ToolRegistry(tools, { readOnly: child.readOnly });
        const agent = new Agent(this.client, registry, child.cwd, Math.min(8, this.maxTurns),
          this.customSystemPrompt, this.context.config, this.thinking, child);
        const result = await agent.run(task);
        if (taskId) {
          const { completeBackgroundTask } = await import("./tasks/task-session.js");
          await completeBackgroundTask(child, taskId);
        }
        return result;
      } finally {
        await child.dispose();
      }
    };
    if (background) return manager.start(child, task, run, taskId);
    return run();
  }

  async run(prompt: string, signal?: AbortSignal, onOutput?: OnOutput): Promise<string> {
    const lifetime = this.runtime.abortController.signal;
    return agentScope.run(this.runtime, () =>
      this.runLoop(prompt, signal ? AbortSignal.any([signal, lifetime]) : lifetime, onOutput));
  }

  private async runLoop(prompt: string, signal: AbortSignal, onOutput?: OnOutput): Promise<string> {
    if (this.running) throw new Error("Agent 正在处理另一项任务。");
    this.running = true;
    const currentRun: AgentMessage[] = [{ type: "user", role: "user", content: prompt, timestamp: Date.now() }];
    let history = [...this.history, ...currentRun];
    let turns = 0;
    let completed = false;
    const notices = this.runtime.depth ? [] : this.runtime.session.background.notifications;
    let delivered = 0;

    try {
      let tools = this.toolRegistry.toApiTools();
      let systemPrompt = this.requestPrompt(await this.getSystemPrompt());
      let overhead = estimate(systemPrompt) + estimate(tools);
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
        if (this.toolRegistry.activatePending()) {
          tools = this.toolRegistry.toApiTools();
          systemPrompt = this.requestPrompt(await this.getSystemPrompt());
          overhead = estimate(systemPrompt) + estimate(tools);
        }
        if (delivered < notices.length) {
          const content = notices.slice(delivered).join("\n");
          history.push({ type: "task_notification", role: "user", content, timestamp: Date.now() });
          delivered = notices.length;
        }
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
        const executor = new StreamingToolExecutor(this.toolRegistry, {
          cwd: this.cwd, abortSignal: signal, runChild: this.runChild.bind(this),
        }, onOutput);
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
      if (completed) {
        this.history = history;
        notices.splice(0, delivered);
      }
      this.running = false;

      onOutput?.({ type: "transcript", messages: currentRun });
      onOutput?.({ type: "stats", content: stats });
    }
  }
}
