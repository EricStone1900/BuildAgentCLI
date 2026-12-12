import { isPromptTooLong, PromptTooLongError } from "./agent/context/reactive-compact.js";
import Anthropic from "@anthropic-ai/sdk";
import { readStream, emitThinking } from "./streaming/stream-handler.js";
import { StreamFailure } from "./streaming/watchdog.js";
import { withRetry } from "./retry.js";
import { getTokenUsage, mergeErrorUsage, type CostTracker } from "./cost.js";
import type { ClientSettings, RequestOptions, StreamOptions, SystemPromptInput } from "./deepseek.js";
import { profileCheckpoint } from "./perf.js";

profileCheckpoint("sdk_loaded");

export function createTransport(
  { model, systemPrompt, apiKey, thinking = false, streamTimeoutMs }: ClientSettings,
  cost: CostTracker,
  defaults: RequestOptions,
) {
  const client = new Anthropic({
    apiKey: apiKey ?? null,
    baseURL: "https://api.deepseek.com/anthropic",
    timeout: 60_000,
    maxRetries: 0,
  });

  function requestParams(
    messages: Anthropic.MessageParam[],
    tools?: Anthropic.Tool[],
    requestPrompt?: SystemPromptInput,
  ): Anthropic.MessageCreateParamsNonStreaming {
    return {
      model,
      max_tokens: thinking ? 16384 : 1024,
      thinking: thinking ? { type: "enabled", budget_tokens: 4096 } : { type: "disabled" },
      system: requestPrompt ?? systemPrompt,
      messages,
      tools,
    };
  }

  async function request(
    execute: () => Promise<Anthropic.Message>,
    signal?: AbortSignal,
    onRetry?: RequestOptions["onRetry"],
  ): Promise<Anthropic.Message> {
    try {
      return await withRetry(execute, signal, onRetry);
    } catch (error) {
      signal?.throwIfAborted();
      if (isPromptTooLong(error instanceof StreamFailure ? error.cause : error)) throw new PromptTooLongError();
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

  async function completeMessage(
    messages: Anthropic.MessageParam[],
    signal?: AbortSignal,
    tools?: Anthropic.Tool[],
    { onUsage, onRetry, systemPrompt: requestPrompt, summaryMaxTokens }: RequestOptions = defaults,
  ): Promise<Anthropic.Message> {
    const params = requestParams(messages, tools, requestPrompt);
    if (summaryMaxTokens) {
      params.max_tokens = summaryMaxTokens;
      params.thinking = { type: "disabled" };
    }
    const response = await request(() => client.messages.create(params, { signal }), signal, onRetry);
    if (response.usage) {
      cost.record(getTokenUsage(response));
      onUsage?.(cost);
    }
    if (!response.usage || !Array.isArray(response.content) || "error" in response) {
      throw new Error("DeepSeek 未返回完整的模型响应。");
    }
    return response;
  }

  async function streamMessage(
    messages: Anthropic.MessageParam[],
    signal?: AbortSignal,
    tools?: Anthropic.Tool[],
    options: StreamOptions = defaults,
  ): Promise<Anthropic.Message> {
    const { onEvent, onUsageDelta, onUsage, onRetry } = options;
    const params = requestParams(messages, tools, options.systemPrompt);
    try {
      return await request(async () => {
        let usage: Parameters<typeof getTokenUsage>[0]["usage"] | undefined;
        try {
          const stream = client.messages.stream(params, { signal });
          return await readStream(stream, options, (snapshot) => {
            usage = { ...snapshot };
            onUsageDelta?.(cost.summary(getTokenUsage({ usage })));
          }, signal, streamTimeoutMs);
        } catch (error) {
          const cause = error instanceof StreamFailure ? error.cause : error;
          if (cause instanceof Anthropic.APIError) usage = mergeErrorUsage(cause.error, usage) ?? usage;
          throw error;
        } finally {
          if (usage) {
            cost.record(getTokenUsage({ usage }));
            onUsage?.(cost);
          }
        }
      }, signal, onRetry);
    } catch (error) {
      signal?.throwIfAborted();
      if (!(error instanceof StreamFailure)) throw error;
      onEvent?.({ type: "fallback", content: error.message + "，正在切换至非流式模式。" });
      const response = await completeMessage(messages, signal, tools, options);
      signal?.throwIfAborted();
      emitThinking(response, onEvent);
      return response;
    }
  }

  profileCheckpoint("client_ready");
  return { completeMessage, streamMessage };
}
