import type Anthropic from "@anthropic-ai/sdk";
import { getTokenUsage, toChatReply, type ChatReply, type createDeepSeekClient } from "./deepseek.js";

const MAX_TURNS = 10;
const GET_WORKING_DIRECTORY = "get_working_directory";

const tools: Anthropic.Tool[] = [
  {
    name: GET_WORKING_DIRECTORY,
    description: "Get the absolute path of the CLI's current working directory.",
    input_schema: { type: "object", properties: {}, additionalProperties: false },
  },
];

function runTool({ id, name, input }: Anthropic.ToolUseBlock): Anthropic.ToolResultBlockParam {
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

export async function runAgent(
  client: Pick<ReturnType<typeof createDeepSeekClient>, "completeMessage">,
  prompt: string,
  signal?: AbortSignal,
): Promise<ChatReply> {
  const messages: Anthropic.MessageParam[] = [{ role: "user", content: prompt }];
  let turns = 0;
  let inputTokens = 0;
  let outputTokens = 0;

  while (turns < MAX_TURNS) {
    signal?.throwIfAborted();
    turns++;
    const response = await client.completeMessage(messages, signal, tools);
    signal?.throwIfAborted();

    const { content, stop_reason: stopReason } = response;
    if (stopReason === "max_tokens" || stopReason === "model_context_window_exceeded") {
      throw new Error(`DeepSeek 输出未完成，已达到 token 限制（${stopReason}）。`);
    }
    if (stopReason === "pause_turn") {
      throw new Error("DeepSeek 暂停了本轮响应（pause_turn）。");
    }

    const toolCalls = content.filter((block) => block.type === "tool_use");
    if (toolCalls.length === 0) {
      if (stopReason === "tool_use") throw new Error("DeepSeek 请求调用工具，但未返回工具调用内容。");
      const reply = toChatReply(response);
      return { ...reply, inputTokens: inputTokens + reply.inputTokens, outputTokens: outputTokens + reply.outputTokens };
    }

    // 最后一轮若仍请求工具，下一轮已无法把结果发给模型。
    if (turns === MAX_TURNS) break;

    const usage = getTokenUsage(response);
    inputTokens += usage.inputTokens;
    outputTokens += usage.outputTokens;
    messages.push({ role: "assistant", content });
    messages.push({ role: "user", content: toolCalls.map(runTool) });
  }

  throw new Error(`Agent 已达到 ${MAX_TURNS} 轮模型请求上限。`);
}
