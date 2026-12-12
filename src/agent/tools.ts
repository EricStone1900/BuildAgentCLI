import type Anthropic from "@anthropic-ai/sdk";
import type { ToolResult } from "./messages.js";

const GET_WORKING_DIRECTORY = "get_working_directory";

export const tools: Anthropic.Tool[] = [
  {
    name: GET_WORKING_DIRECTORY,
    description: "Get the absolute path of the CLI's current working directory.",
    input_schema: { type: "object", properties: {}, additionalProperties: false },
  },
];

export function runTool({ id, name, input }: Anthropic.ToolUseBlock): ToolResult {
  const result = { type: "tool_result", tool_use_id: id } as const;

  try {
    if (name !== GET_WORKING_DIRECTORY) throw new Error(`未知工具：${name}。`);
    if (!input || typeof input !== "object" || Array.isArray(input) || Object.keys(input).length > 0) {
      throw new Error(`${name} 的参数必须是空对象。`);
    }

    return { ...result, content: process.cwd() };
  } catch (error) {
    return { ...result, content: error instanceof Error ? error.message : "工具执行失败。", is_error: true };
  }
}
