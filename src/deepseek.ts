import Anthropic from "@anthropic-ai/sdk";
import { withRetry } from "./retry.js";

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

export function getTokenUsage({ usage }: Anthropic.Message) {
  return {
    inputTokens: usage.input_tokens +
      (usage.cache_read_input_tokens ?? 0) +
      (usage.cache_creation_input_tokens ?? 0),
    outputTokens: usage.output_tokens,
  };
}

export function toChatReply(response: Anthropic.Message): ChatReply {
  const text = response.content
    .flatMap((block) => (block.type === "text" ? [block.text] : []))
    .join("\n");
  if (!text.trim()) {
    throw new Error(`DeepSeek 未返回文本。停止原因：${response.stop_reason ?? "未知"}。`);
  }

  return { text, ...getTokenUsage(response), stopReason: response.stop_reason };
}

export function createDeepSeekClient(
  { model, systemPrompt }: { model?: string; systemPrompt?: string } = {},
) {
  const apiKey = process.env.DS_API_KEY?.trim();
  if (!apiKey) {
    throw new Error("请在环境变量或当前目录的 .env 中设置 DS_API_KEY。");
  }

  const modelName = model ?? (process.env.MODEL_NAME?.trim() || "deepseek-flash");
  const client = new Anthropic({
    apiKey,
    baseURL: "https://api.deepseek.com/anthropic",
    timeout: 60_000,
    maxRetries: 0,
  });

  async function completeMessage(
    messages: Anthropic.MessageParam[],
    signal?: AbortSignal,
    tools?: Anthropic.Tool[],
  ): Promise<Anthropic.Message> {
    try {
      return await withRetry(() => client.messages.create(
        {
          model: modelName,
          max_tokens: 1024,
          thinking: { type: "disabled" },
          system: systemPrompt,
          messages,
          tools,
        },
        { signal },
      ), signal);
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
    completeMessage,
    async complete(messages: ChatMessage[], signal?: AbortSignal): Promise<ChatReply> {
      return toChatReply(await completeMessage(messages, signal));
    },
  };
}
