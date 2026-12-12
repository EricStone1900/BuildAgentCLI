import type Anthropic from "@anthropic-ai/sdk";

export interface ToolContext {
  readonly discover?: (query: string) => Tool[];
  readonly runChild?: (task: string, readOnly: boolean, background: boolean, signal?: AbortSignal, taskId?: string) => Promise<string>;
  readonly cwd: string;
  readonly abortSignal?: AbortSignal;
}

export interface Tool {
  readonly name: string;
  readonly schema: Readonly<Required<Pick<Anthropic.Tool, "description" | "input_schema">>>;
  readonly isDeferredTool?: boolean;
  readonly isReadOnly?: boolean;
  /** Opt in when this tool can run alongside other concurrent tools. */
  readonly isConcurrencySafe?: boolean;
  call(input: unknown, context: ToolContext): Promise<string>;
}

export function buildTool(definition: Tool): Tool {
  return Object.freeze({
    ...definition,
    isReadOnly: definition.isReadOnly ?? false,
    isConcurrencySafe: definition.isConcurrencySafe ?? false,
  });
}
