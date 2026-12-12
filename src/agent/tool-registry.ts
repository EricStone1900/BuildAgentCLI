import type Anthropic from "@anthropic-ai/sdk";
import type { ToolResult } from "./messages.js";
import type { Tool, ToolContext } from "./tool.js";

export interface ToolRegistryOptions {
  readonly readOnly?: boolean;
}

export class ToolRegistry {
  private readonly tools = new Map<string, Tool>();

  constructor(tools: readonly Tool[], { readOnly = false }: ToolRegistryOptions = {}) {
    const registeredNames = new Set<string>();
    for (const tool of tools) {
      if (registeredNames.has(tool.name)) throw new Error(`工具重复注册：${tool.name}。`);
      registeredNames.add(tool.name);
      if (!readOnly || tool.isReadOnly === true) this.tools.set(tool.name, tool);
    }
  }

  getAll(): Tool[] {
    return Array.from(this.tools.values());
  }

  getSortedTools(): Tool[] {
    return this.getAll().sort((a, b) => {
      if (a.name < b.name) return -1;
      if (a.name > b.name) return 1;
      return 0;
    });
  }

  getReadOnly(): Tool[] {
    return this.getAll().filter((tool) => tool.isReadOnly === true);
  }

  getWritable(): Tool[] {
    return this.getAll().filter((tool) => tool.isReadOnly !== true);
  }

  get(name: string): Tool | undefined {
    return this.tools.get(name);
  }

  toApiTools(): Anthropic.Tool[] {
    return this.getSortedTools().map(({ name, schema }) => ({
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
      const tool = this.get(name);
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
