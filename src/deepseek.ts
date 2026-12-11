import Anthropic from "@anthropic-ai/sdk";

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

  return {
    async complete(messages: ChatMessage[], signal?: AbortSignal): Promise<ChatReply> {
      try {
        const response = await client.messages.create(
          {
            model: modelName,
            max_tokens: 1024,
            thinking: { type: "disabled" },
            system: systemPrompt,
            messages,
          },
          { signal },
        );
        const text = response.content
          .flatMap((block) => (block.type === "text" ? [block.text] : []))
          .join("\n");
        if (!text.trim()) {
          throw new Error(`DeepSeek 未返回文本。停止原因：${response.stop_reason ?? "未知"}。`);
        }

        return {
          text,
          inputTokens:
            response.usage.input_tokens +
            (response.usage.cache_read_input_tokens ?? 0) +
            (response.usage.cache_creation_input_tokens ?? 0),
          outputTokens: response.usage.output_tokens,
          stopReason: response.stop_reason,
        };
      } catch (error) {
        if (error instanceof Anthropic.APIConnectionTimeoutError) {
          throw new Error("DeepSeek 请求超时，请重试。");
        }
        if (error instanceof Anthropic.APIConnectionError) {
          throw new Error("无法连接 DeepSeek，请检查网络后重试。");
        }
        if (error instanceof Anthropic.APIError && error.status !== undefined) {
          const hint =
            error.status === 401 || error.status === 403
              ? "请检查 DS_API_KEY 和 API 访问权限。"
              : error.status === 429
                ? "请求过于频繁，请稍后重试。"
                : "请检查 DeepSeek 配置或稍后重试。";
          throw new Error(`DeepSeek 请求失败（HTTP ${error.status}）。${hint}`);
        }
        throw error;
      }
    },
  };
}
