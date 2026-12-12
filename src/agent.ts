import type Anthropic from "@anthropic-ai/sdk";
import { getTokenUsage, toChatReply, type createDeepSeekClient } from "./deepseek.js";
import {
  formatConversationStats,
  formatMessage,
  limitToolResults,
  toApiMessages,
  type AgentMessage,
  type ToolResult,
} from "./messages.js";

const MAX_TURNS = 10;
const GET_WORKING_DIRECTORY = "get_working_directory";

const tools: Anthropic.Tool[] = [
  {
    name: GET_WORKING_DIRECTORY,
    description: "Get the absolute path of the CLI's current working directory.",
    input_schema: { type: "object", properties: {}, additionalProperties: false },
  },
];

function runTool({ id, name, input }: Anthropic.ToolUseBlock): ToolResult {
  const result = { type: "tool_result", tool_use_id: id } as const;

  try {
    if (name !== GET_WORKING_DIRECTORY) throw new Error(`未知工具：${name}。`);
    if (!input || typeof input !== "object" || Array.isArray(input) || Object.keys(input).length > 0) {
      throw new Error(`${name} 的参数必须是空对象。`);
    }

    return { ...result, content: process.cwd() };
  } catch (error) {
    return { ...result, content: error instanceof Error ? error.message : "工具执行失败。", is_error: true };
  }
}

export class Agent {
  private readonly history: AgentMessage[] = [];
  private running = false;

  constructor(private readonly client: Pick<ReturnType<typeof createDeepSeekClient>, "completeMessage">) {}

  async run(prompt: string, signal?: AbortSignal): Promise<string> {
    if (this.running) throw new Error("Agent 正在处理另一项任务。");
    this.running = true;
    const start = this.history.length;
    this.history.push({ type: "user", role: "user", content: prompt, timestamp: Date.now() });
    let turns = 0;
    let completed = false;

    try {
      while (turns < MAX_TURNS) {
        signal?.throwIfAborted();
        turns++;
        const response = await this.client.completeMessage(toApiMessages(this.history), signal, tools);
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
          return reply;
        }

        // 最后一轮若仍请求工具，下一轮已无法把结果发给模型。
        if (turns === MAX_TURNS) break;

        this.history.push({
          type: "tool_result",
          role: "user",
          content: limitToolResults(toolCalls.map(runTool)),
          timestamp: Date.now(),
        });
      }

      throw new Error(`Agent 已达到 ${MAX_TURNS} 轮模型请求上限。`);
    } finally {
      const currentRun = this.history.slice(start);
      const stats = formatConversationStats(this.history);
      // 未完成的请求可能留下无法配对的工具调用，不能带入下一次运行。
      if (!completed) this.history.length = start;
      this.running = false;

      for (const message of currentRun) {
        const formatted = formatMessage(message);
        if (formatted) console.error(formatted);
      }
      console.error(stats);
    }
  }
}
