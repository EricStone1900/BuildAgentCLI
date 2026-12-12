import type Anthropic from "@anthropic-ai/sdk";

export interface ToolContext {
  readonly cwd: string;
  readonly abortSignal?: AbortSignal;
}

export interface Tool {
  readonly name: string;
  readonly schema: Readonly<Required<Pick<Anthropic.Tool, "description" | "input_schema">>>;
  call(input: unknown, context: ToolContext): Promise<string>;
}

export function buildTool(definition: Tool): Tool {
  return Object.freeze(definition);
}
