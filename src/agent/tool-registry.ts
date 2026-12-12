import type Anthropic from "@anthropic-ai/sdk";
import type { ToolResult } from "./messages.js";
import type { Tool, ToolContext } from "./tool.js";

export interface ToolRegistryOptions {
  readonly readOnly?: boolean;
}

export class ToolRegistry {
  readonly readOnly: boolean;
  private readonly active = new Set<string>();
  private readonly pending = new Set<string>();
  private readonly tools = new Map<string, Tool>();

  private discover(query: string) {
    const key = query.toLowerCase();
    const matches = this.getAll().filter((tool) => tool.isDeferredTool &&
      (key.startsWith("select:") ? key.slice(7).trim() === tool.name :
        `${tool.name} ${tool.schema.description}`.toLowerCase().includes(key)));
    for (const match of matches) this.pending.add(match.name);
    return matches;
  }

  activatePending() {
    const size = this.active.size;
    for (const name of this.pending) this.active.add(name);
    this.pending.clear();
    return this.active.size !== size;
  }

  constructor(tools: readonly Tool[], { readOnly = false }: ToolRegistryOptions = {}) {
    this.readOnly = readOnly;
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
    return this.getAll().filter(({ name }) => this.get(name)).sort((a, b) => {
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
    const tool = this.tools.get(name);
    return tool?.isDeferredTool && !this.active.has(name) ? undefined : tool;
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
      const content = await tool.call(input, { ...context, discover: this.discover.bind(this) });
      abortSignal?.throwIfAborted();
      return { ...result, content };
    } catch (error) {
      abortSignal?.throwIfAborted();
      return { ...result, content: error instanceof Error ? error.message : "工具执行失败。", is_error: true };
    }
  }
}
