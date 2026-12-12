import type Anthropic from "@anthropic-ai/sdk";
import type { StreamCallbacks } from "./streaming/stream-handler.js";
import { CostTracker, getTokenUsage } from "./cost.js";
import { beginFirstRequest, finishFirstRequest } from "./perf.js";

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

export type RequestOptions = {
  summaryMaxTokens?: number;
  onUsage?: (cost: CostTracker) => void;
  onRetry?: (message: string) => void;
  systemPrompt?: SystemPromptInput;
};

export type StreamOptions = RequestOptions & StreamCallbacks & {
  onUsageDelta?: (summary: string) => void;
};

export type ClientSettings = {
  model: string;
  systemPrompt?: string;
  apiKey?: string;
  thinking?: boolean;
  streamTimeoutMs?: number;
};

export function createDeepSeekClient(settings: ClientSettings, defaults: RequestOptions = {}) {
  const cost = new CostTracker(settings.model);
  let transport: Promise<ReturnType<typeof import("./deepseek-transport.js")["createTransport"]>> | undefined;

  async function getTransport(signal?: AbortSignal) {
    signal?.throwIfAborted();
    if (!settings.apiKey) throw new Error("请在环境变量或当前目录的 .env 中设置 DS_API_KEY。");
    beginFirstRequest();
    transport ??= import("./deepseek-transport.js").then(({ createTransport }) =>
      createTransport(settings, cost, defaults));
    const ready = await transport;
    signal?.throwIfAborted();
    finishFirstRequest();
    return ready;
  }

  async function completeMessage(
    messages: Anthropic.MessageParam[], signal?: AbortSignal, tools?: Anthropic.Tool[], options?: RequestOptions,
  ) {
    return (await getTransport(signal)).completeMessage(messages, signal, tools, options);
  }

  return {
    cost,
    completeMessage,
    async streamMessage(
      messages: Anthropic.MessageParam[], signal?: AbortSignal, tools?: Anthropic.Tool[], options?: StreamOptions,
    ) {
      return (await getTransport(signal)).streamMessage(messages, signal, tools, options);
    },
    async complete(messages: ChatMessage[], signal?: AbortSignal): Promise<ChatReply> {
      return toChatReply(await completeMessage(messages, signal));
    },
  };
}
