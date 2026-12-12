import Anthropic from "@anthropic-ai/sdk";
import { withRetry } from "./retry.js";
import { CostTracker, getTokenUsage } from "./cost.js";

export type ChatMessage = {
  role: "user" | "assistant";
  content: string;
};

export type ChatReply = {
  text: string;
  inputTokens: number;
  outputTokens: number;
  stopReason: string | null;
};

export function toChatReply(response: Anthropic.Message): ChatReply {
  const text = response.content
    .flatMap((block) => (block.type === "text" ? [block.text] : []))
    .join("\n");
  if (!text.trim()) {
    throw new Error(`DeepSeek 未返回文本。停止原因：${response.stop_reason ?? "未知"}。`);
  }

  return { text, ...getTokenUsage(response), stopReason: response.stop_reason };
}

export type SystemPromptInput = string | Anthropic.TextBlockParam[];

type RequestOptions = {
  onUsage?: (cost: CostTracker) => void;
  onRetry?: (message: string) => void;
  systemPrompt?: SystemPromptInput;
};

export function createDeepSeekClient(
  { model, systemPrompt, apiKey }: { model: string; systemPrompt?: string; apiKey?: string },
  defaults: RequestOptions = {},
) {
  const cost = new CostTracker(model);
  const client = new Anthropic({
    apiKey: apiKey ?? null,
    baseURL: "https://api.deepseek.com/anthropic",
    timeout: 60_000,
    maxRetries: 0,
  });

  async function completeMessage(
    messages: Anthropic.MessageParam[],
    signal?: AbortSignal,
    tools?: Anthropic.Tool[],
    { onUsage, onRetry, systemPrompt: requestPrompt }: RequestOptions = defaults,
  ): Promise<Anthropic.Message> {
    if (!apiKey) throw new Error("请在环境变量或当前目录的 .env 中设置 DS_API_KEY。");

    try {
      const response = await withRetry(() => client.messages.create(
        {
          model,
          max_tokens: 1024,
          thinking: { type: "disabled" },
          system: requestPrompt ?? systemPrompt,
          messages,
          tools,
        },
        { signal },
      ), signal, onRetry);
      cost.record(getTokenUsage(response));
      onUsage?.(cost);
      return response;
    } catch (error) {
      signal?.throwIfAborted();
      if (error instanceof Anthropic.APIConnectionTimeoutError) {
        throw new Error("DeepSeek 请求超时，请重试。");
      }
      if (error instanceof Anthropic.APIConnectionError) {
        throw new Error("无法连接 DeepSeek，请检查网络后重试。");
      }
      if (error instanceof Anthropic.APIError && error.status !== undefined) {
        let hint = "请检查 DeepSeek 配置或稍后重试。";
        if (error.status === 401 || error.status === 403) hint = "请检查 DS_API_KEY 和 API 访问权限。";
        if (error.status === 429) hint = "请求过于频繁，请稍后重试。";
        if (error.status === 404) hint = "请检查模型名称和 API 地址。";
        if (error.status === 400 || error.status === 422) hint = "请检查模型名称及请求参数。";
        throw new Error(`DeepSeek 请求失败（HTTP ${error.status}）。${hint}`);
      }
      throw error;
    }
  }

  return {
    cost,
    completeMessage,
    async complete(messages: ChatMessage[], signal?: AbortSignal): Promise<ChatReply> {
      return toChatReply(await completeMessage(messages, signal));
    },
  };
}
