import Anthropic from "@anthropic-ai/sdk";
import type { MessageStream } from "@anthropic-ai/sdk/lib/MessageStream";
import { StreamFailure, watchStream } from "./watchdog.js";

export type StreamEvent =
  | { type: "thinking_start"; index: number }
  | { type: "thinking_delta" | "thinking_done"; index: number; content: string }
  | { type: "tool_start"; index: number; name: string; id: string }
  | { type: "tool_input_delta"; index: number; content: string }
  | { type: "tool_input_done"; index: number }
  | { type: "fallback"; content: string };

export type StreamCallbacks = {
  onText?: (text: string) => void;
  onEvent?: (event: StreamEvent) => void;
};

export function emitThinking(message: Anthropic.Message, emit?: StreamCallbacks["onEvent"]) {
  message.content.forEach((block, index) => {
    if (block.type === "thinking") {
      emit?.({ type: "thinking_done", index, content: block.thinking });
    }
  });
}

type Block = { type: string; fragments: string[] };

export async function readStream(
  stream: MessageStream<unknown>,
  callbacks: StreamCallbacks,
  updateUsage: (usage: Anthropic.Usage) => void,
  signal?: AbortSignal,
  timeoutMs?: number,
): Promise<Anthropic.Message> {
  const blocks = new Map<number, Block>();
  let textBlocks = 0;
  let connected = false;
  let stopped = false;
  let closed = false;
  let invalid = false;
  const watchdog = watchStream(() => stream.abort(), timeoutMs);
  const emit = callbacks.onEvent;
  stream.on("connect", () => { connected = true; });
  stream.on("streamEvent", (event, snapshot) => {
    if (closed || signal?.aborted) return;
    if (stopped) {
      invalid = true;
      return;
    }
    watchdog.reset();
    switch (event.type) {
      case "message_start":
      case "message_delta":
        updateUsage(snapshot.usage);
        break;
      case "content_block_start": {
        const { index, content_block: block } = event;
        if (blocks.has(index) || index !== snapshot.content.length - 1) invalid = true;
        blocks.set(index, { type: block.type, fragments: [] });
        if (block.type === "text") {
          const prefix = textBlocks++ ? "\n" : "";
          if (prefix || block.text) callbacks.onText?.(prefix + block.text);
        } else if (block.type === "thinking") {
          emit?.({ type: "thinking_start", index });
          if (block.thinking) emit?.({ type: "thinking_delta", index, content: block.thinking });
        } else if (block.type === "tool_use") {
          emit?.({ type: "tool_start", index, id: block.id, name: block.name });
        }
        break;
      }
      case "content_block_delta": {
        const { index, delta } = event;
        const block = blocks.get(index);
        if (!block) {
          invalid = true;
          break;
        }
        if (delta.type === "text_delta" && block.type === "text") {
          callbacks.onText?.(delta.text);
        } else if (delta.type === "thinking_delta" && block.type === "thinking") {
          emit?.({ type: "thinking_delta", index, content: delta.thinking });
        } else if (delta.type === "input_json_delta" && block.type === "tool_use") {
          block.fragments.push(delta.partial_json);
          emit?.({ type: "tool_input_delta", index, content: delta.partial_json });
        } else if (["text_delta", "thinking_delta", "input_json_delta"].includes(delta.type)) {
          invalid = true;
        }
        break;
      }
      case "content_block_stop": {
        const { index } = event;
        const block = blocks.get(index);
        const content = snapshot.content[index];
        if (!block || block.type !== content?.type) invalid = true;
        else if (content.type === "thinking") {
          emit?.({ type: "thinking_done", index, content: content.thinking });
        } else if (content.type === "tool_use") {
          // The SDK tolerates partial JSON. Only accept a complete object for execution.
          const json = block.fragments.join("");
          try {
            const input = json ? JSON.parse(json) : content.input;
            if (!input || typeof input !== "object" || Array.isArray(input)) invalid = true;
          } catch {
            invalid = true;
          }
          emit?.({ type: "tool_input_done", index });
        }
        blocks.delete(index);
        break;
      }
      case "message_stop":
        stopped = true;
        break;
    }
  });

  try {
    await Promise.race([stream.done(), watchdog.timeout]);
    signal?.throwIfAborted();
    if (!stopped) throw new StreamFailure("流式响应提前结束");
    const message = await stream.finalMessage();
    if (message.stop_reason !== "max_tokens" && message.stop_reason !== "model_context_window_exceeded" &&
        (invalid || blocks.size || !message.stop_reason)) {
      throw new StreamFailure("流式内容块或工具参数不完整");
    }
    return message;
  } catch (error) {
    signal?.throwIfAborted();
    if (error instanceof StreamFailure) throw error;
    if (error instanceof Anthropic.APIError &&
        ["rate_limit_error", "authentication_error", "permission_error", "invalid_request_error"].includes(error.type ?? "") &&
        error.status === undefined) throw error;
    if (error instanceof Anthropic.APIError && error.status !== undefined) {
      if ([400, 422, 501].includes(error.status) &&
          /stream(?:ing)?.{0,40}(?:unsupported|not supported|not available)|(?:unsupported|does not support).{0,40}stream/i.test(error.message)) {
        throw new StreamFailure("服务端不支持流式请求", { cause: error });
      }
      throw error;
    }
    if (connected || error instanceof Anthropic.APIConnectionTimeoutError) {
      throw new StreamFailure("流式响应中断", { cause: error });
    }
    throw error;
  } finally {
    closed = true;
    watchdog.dispose();
  }
}
