import { buildTool } from "../tool.js";
import { prepareWorkspaceFile, writeWorkspaceFile } from "./workspace-file.js";

export const fileWrite = buildTool({
  name: "file_write",
  schema: {
    description: "Write UTF-8 text to a file inside the working directory, creating parent directories as needed.",
    input_schema: {
      type: "object",
      properties: {
        path: { type: "string", description: "Working-directory-relative file path, with / as the separator" },
        content: { type: "string", description: "Complete text to write. An empty string writes an empty file." },
      },
      required: ["path", "content"],
      additionalProperties: false,
    },
  },
  async call(input, context) {
    if (!input || typeof input !== "object" || Array.isArray(input) ||
        !("path" in input) || typeof input.path !== "string" ||
        !("content" in input) || typeof input.content !== "string" || Object.keys(input).length !== 2) {
      throw new Error("file_write 需要 path 和 content 两个字符串参数。");
    }

    const file = await prepareWorkspaceFile(input.path, context, true);
    await writeWorkspaceFile(file, input.content, context.abortSignal);
    return `已写入 ${file.relativePath}（${Buffer.byteLength(input.content, "utf8")} 字节）。`;
  },
});
