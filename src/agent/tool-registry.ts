import type Anthropic from "@anthropic-ai/sdk";
import type { ToolResult } from "./messages.js";
import type { Tool, ToolContext } from "./tool.js";

export class ToolRegistry {
  private readonly tools = new Map<string, Tool>();

  constructor(tools: readonly Tool[]) {
    for (const tool of tools) {
      if (this.tools.has(tool.name)) throw new Error(`工具重复注册：${tool.name}。`);
      this.tools.set(tool.name, tool);
    }
  }

  toApiTools(): Anthropic.Tool[] {
    return Array.from(this.tools.values(), ({ name, schema }) => ({
      name,
      description: schema.description,
      input_schema: schema.input_schema,
    }));
  }

  async execute({ id, name, input }: Anthropic.ToolUseBlock, context: ToolContext): Promise<ToolResult> {
    const result = { type: "tool_result", tool_use_id: id } as const;
    const { abortSignal } = context;
    abortSignal?.throwIfAborted();

    try {
      const tool = this.tools.get(name);
      if (!tool) throw new Error(`未知工具：${name}。`);
      const content = await tool.call(input, context);
      abortSignal?.throwIfAborted();
      return { ...result, content };
    } catch (error) {
      abortSignal?.throwIfAborted();
      return { ...result, content: error instanceof Error ? error.message : "工具执行失败。", is_error: true };
    }
  }
}
