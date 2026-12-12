import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { buildTool } from "../tool.js";
import { assertFileUnchanged, prepareWorkspaceFile, writeWorkspaceFile } from "./workspace-file.js";

const PREVIEW_LINES = 20;
const PREVIEW_CHARS = 2_000;

function previewStart(content: string): string {
  if (!content) return "（空文件）";
  const lines = content.slice(0, PREVIEW_CHARS).split(/\r?\n/);
  const preview = lines.slice(0, PREVIEW_LINES).map((line, index) => `${index + 1}|${line}`).join("\n");
  if (lines.length > PREVIEW_LINES || content.length > PREVIEW_CHARS || preview.length > PREVIEW_CHARS) {
    const notice = "\n[预览已截断]";
    const prefix = preview.slice(0, PREVIEW_CHARS - notice.length).replace(/[\uD800-\uDBFF]$/, "");
    return prefix + notice;
  }
  return preview;
}

export const fileEdit = buildTool({
  name: "file_edit",
  schema: {
    description: "Replace one exact, unique text fragment in an existing UTF-8 file inside the working directory.",
    input_schema: {
      type: "object",
      properties: {
        path: { type: "string", description: "Working-directory-relative file path, with / as the separator" },
        old_string: { type: "string", minLength: 1, description: "Exact text to find. It must occur once in the file." },
        new_string: { type: "string", description: "Literal replacement. An empty string deletes the matching text." },
      },
      required: ["path", "old_string", "new_string"],
      additionalProperties: false,
    },
  },
  async call(input, context) {
    if (!input || typeof input !== "object" || Array.isArray(input) || Object.keys(input).length !== 3 ||
        !("path" in input) || typeof input.path !== "string" ||
        !("old_string" in input) || typeof input.old_string !== "string" || !input.old_string ||
        !("new_string" in input) || typeof input.new_string !== "string") {
      throw new Error("file_edit 需要 path、old_string 和 new_string 三个字符串参数，old_string 不能为空。");
    }
    const { old_string: oldText, new_string: newText } = input;
    if (!oldText.isWellFormed() || !newText.isWellFormed()) {
      throw new Error("old_string 和 new_string 必须是有效的 Unicode 文本。");
    }

    const file = await prepareWorkspaceFile(input.path, context, false);
    if (!file.existing) throw new Error(`文件不存在：${file.relativePath}。`);
    const { abortSignal } = context;
    abortSignal?.throwIfAborted();
    const handle = await open(file.target, constants.O_RDONLY | constants.O_NONBLOCK | (constants.O_NOFOLLOW ?? 0));
    let bytes: Buffer;
    try {
      assertFileUnchanged(file.existing, await handle.stat({ bigint: true }));
      bytes = await handle.readFile({ signal: abortSignal });
      assertFileUnchanged(file.existing, await handle.stat({ bigint: true }));
    } finally {
      await handle.close();
    }
    const content = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);

    const first = content.indexOf(oldText);
    if (first === -1) {
      throw new Error(`未找到 old_string。文件开头预览（最多 ${PREVIEW_LINES} 行）\n${previewStart(content)}`);
    }
    let count = 1;
    // Start one code unit after each match so overlapping occurrences count as ambiguous.
    for (let next = content.indexOf(oldText, first + 1); next !== -1; next = content.indexOf(oldText, next + 1)) {
      count++;
    }
    if (count > 1) {
      throw new Error(`old_string 在文件中出现了 ${count} 次。请增加上下文使片段唯一。`);
    }

    const updated = content.slice(0, first) + newText + content.slice(first + oldText.length);
    await writeWorkspaceFile(file, updated, abortSignal, file.existing);
    return `已编辑 ${file.relativePath}（替换 1 处）。`;
  },
});
