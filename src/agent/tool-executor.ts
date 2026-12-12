import type Anthropic from "@anthropic-ai/sdk";
import { previewToolResult, type ToolResult } from "./messages.js";
import type { OnOutput } from "./output.js";
import type { ToolContext } from "./tool.js";
import type { ToolRegistry } from "./tool-registry.js";

const MAX_TOOL_CONCURRENCY = 4;
const BASH_SIBLING_CANCELLED = "已取消：同轮 Bash 工具执行失败。";

type QueuedTool = {
  call: Anthropic.ToolUseBlock;
  isConcurrencySafe: boolean;
  abortSiblingsOnError: boolean;
};

export class StreamingToolExecutor {
  private readonly queue: QueuedTool[] = [];
  private readonly ids = new Set<string>();

  constructor(
    private readonly registry: ToolRegistry,
    private readonly context: ToolContext,
    private readonly onOutput?: OnOutput,
  ) {}

  addTool(call: Anthropic.ToolUseBlock): void {
    if (typeof call.id !== "string" || !call.id.trim()) {
      throw new Error("工具调用缺少 tool_use_id。");
    }
    if (this.ids.has(call.id)) throw new Error("模型返回了重复的 tool_use_id。");
    this.ids.add(call.id);
    const tool = this.registry.get(call.name);
    this.queue.push({
      call,
      isConcurrencySafe: tool?.isConcurrencySafe === true && call.name !== "bash",
      abortSiblingsOnError: tool !== undefined && call.name === "bash",
    });
  }

  async executeAll(): Promise<ToolResult[]> {
    const { abortSignal: parentSignal } = this.context;
    const siblingController = new AbortController();
    const abortSignal = parentSignal
      ? AbortSignal.any([parentSignal, siblingController.signal])
      : siblingController.signal;
    const context = { ...this.context, abortSignal };
    const results: ToolResult[] = [];

    for (let start = 0; start < this.queue.length;) {
      parentSignal?.throwIfAborted();
      const batch = this.collectBatch(start);
      const batchResults = await this.executeBatch(batch, context, siblingController);
      for (const [{ call, abortSiblingsOnError }, result] of batchResults) {
        parentSignal?.throwIfAborted();
        results.push(result);
        this.onOutput?.({
          type: "tool_result", toolUseId: call.id, name: call.name,
          content: previewToolResult(result.content), isError: result.is_error === true,
        });
        if (abortSiblingsOnError && result.is_error) {
          siblingController.abort(new Error(BASH_SIBLING_CANCELLED));
        }
      }

      start += batch.length;
      if (siblingController.signal.aborted) {
        parentSignal?.throwIfAborted();
        const remaining = this.queue.slice(start);
        if (remaining.length) this.onOutput?.({ type: "sibling_abort", cancelled: remaining.length });
        for (const { call } of remaining) {
          parentSignal?.throwIfAborted();
          const content = BASH_SIBLING_CANCELLED;
          results.push({ type: "tool_result", tool_use_id: call.id, is_error: true, content });
          this.onOutput?.({ type: "tool_cancelled", toolUseId: call.id, name: call.name, content });
        }
        break;
      }
    }

    parentSignal?.throwIfAborted();
    return results;
  }

  private collectBatch(start: number): QueuedTool[] {
    let end = start + 1;
    if (this.queue[start].isConcurrencySafe) {
      while (end < this.queue.length && end - start < MAX_TOOL_CONCURRENCY &&
          this.queue[end].isConcurrencySafe) {
        end++;
      }
    }
    return this.queue.slice(start, end);
  }

  private async executeBatch(batch: QueuedTool[], context: ToolContext, abort: AbortController) {
    const total = batch.length;
    let completed = 0;
    if (total > 1) this.onOutput?.({ type: "parallel_info", total });
    const running = batch.map(async (tool) => {
      const { call } = tool;
      context.abortSignal?.throwIfAborted();
      this.onOutput?.({ type: "tool_call", toolUseId: call.id, name: call.name, input: call.input });
      const result = await this.registry.execute(call, context);
      if (result.tool_use_id !== call.id) throw new Error("工具结果的 tool_use_id 与调用不匹配。");
      if (total > 1) this.onOutput?.({ type: "tool_progress", toolUseId: call.id, completed: ++completed, total });
      return [tool, result] as const;
    });
    try {
      // Promise.all preserves the original call order, regardless of tool completion order.
      return await Promise.all(running);
    } catch (error) {
      abort.abort(error);
      // Drain siblings before the Agent clears its running state.
      await Promise.allSettled(running);
      throw error;
    }
  }
}
