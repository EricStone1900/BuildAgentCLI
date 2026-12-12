import { constants } from "node:fs";
import { open } from "node:fs/promises";
import type Anthropic from "@anthropic-ai/sdk";
import type { ToolResult } from "./messages.js";

const GET_WORKING_DIRECTORY = "get_working_directory";
const READ_FILE = "read_file";
const MAX_FILE_BYTES = 10_000;

export const tools: Anthropic.Tool[] = [
  {
    name: GET_WORKING_DIRECTORY,
    description: "Get the absolute path of the CLI's current working directory.",
    input_schema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: READ_FILE,
    description: "Read a local UTF-8 text file. Relative paths use the current working directory. Long files are truncated.",
    input_schema: {
      type: "object",
      properties: { path: { type: "string", description: "Absolute or relative file path" } },
      required: ["path"],
      additionalProperties: false,
    },
  },
];

async function readTextFile(path: string): Promise<string> {
  // Nonblocking open lets us reject FIFOs without waiting for a writer.
  const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    if (!(await file.stat()).isFile()) throw new Error(`路径不是普通文件：${path}`);

    const buffer = Buffer.alloc(MAX_FILE_BYTES + 1);
    let length = 0;
    while (length < buffer.length) {
      const { bytesRead } = await file.read(buffer, length, buffer.length - length, length);
      if (bytesRead === 0) break;
      length += bytesRead;
    }

    const decoder = new TextDecoder("utf-8", { fatal: true });
    if (length <= MAX_FILE_BYTES) return decoder.decode(buffer.subarray(0, length));

    const notice = `\n[文件过长，已截断]`;
    const prefix = buffer.subarray(0, MAX_FILE_BYTES - Buffer.byteLength(notice));
    return decoder.decode(prefix, { stream: true }) + notice;
  } finally {
    await file.close();
  }
}

export async function runTool({ id, name, input }: Anthropic.ToolUseBlock): Promise<ToolResult> {
  const result = { type: "tool_result", tool_use_id: id } as const;

  try {
    if (name === READ_FILE) {
      if (!input || typeof input !== "object" || Array.isArray(input) || !("path" in input) ||
          typeof input.path !== "string" || !input.path.trim() || Object.keys(input).length !== 1) {
        throw new Error('read_file 只接受一个非空字符串参数，例如 {"path":"/tmp/example.txt"}。');
      }
      return { ...result, content: await readTextFile(input.path) };
    }
    if (name !== GET_WORKING_DIRECTORY) throw new Error(`未知工具：${name}。`);
    if (!input || typeof input !== "object" || Array.isArray(input) || Object.keys(input).length > 0) {
      throw new Error(`${name} 的参数必须是空对象 {}。`);
    }

    return { ...result, content: process.cwd() };
  } catch (error) {
    return { ...result, content: error instanceof Error ? error.message : "工具执行失败。", is_error: true };
  }
}
