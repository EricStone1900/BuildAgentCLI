import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { isAbsolute, resolve, sep } from "node:path";
import { buildTool } from "../tool.js";

const MAX_FILE_BYTES = 1024 * 1024;

export const readFile = buildTool({
  name: "read_file",
  isReadOnly: true,
  isConcurrencySafe: true,
  schema: {
    description: "Read a local UTF-8 text file. Relative paths use the current working directory. Read up to 1 MiB. Use offset and limit in UTF-8 bytes for smaller pages.",
    input_schema: {
      type: "object",
      properties: {
        path: { type: "string", description: "Absolute or relative file path" },
        offset: { type: "integer", minimum: 0 },
        limit: { type: "integer", minimum: 4, maximum: MAX_FILE_BYTES },
      },
      required: ["path"],
      additionalProperties: false,
    },
  },
  async call(input, { cwd, abortSignal }) {
    if (!input || typeof input !== "object" || Array.isArray(input) || !("path" in input) ||
        typeof input.path !== "string" || !input.path.trim() || Object.keys(input).some((key) => !["path", "limit", "offset"].includes(key))) {
      throw new Error('read_file 需要 path，可选 offset 和 limit，例如 {"path":"/tmp/example.txt"}。');
    }
    const { offset = 0, limit = MAX_FILE_BYTES } = input as { offset?: number; limit?: number };
    if (!Number.isSafeInteger(offset) || offset < 0 || offset > Number.MAX_SAFE_INTEGER - MAX_FILE_BYTES ||
        !Number.isInteger(limit) || limit < 4 || limit > MAX_FILE_BYTES) {
      throw new Error("offset 必须为非负安全整数，limit 范围为 4 到 1048576 字节。");
    }
    if (isAbsolute(input.path)) return readTextFile(input.path, offset, limit, abortSignal);
    if (sep === "\\") return readTextFile(resolve(cwd, input.path), offset, limit, abortSignal);

    // On POSIX, let the filesystem resolve ".." after following any symlinks.
    const prefix = cwd.endsWith(sep) ? cwd : cwd + sep;
    return readTextFile(prefix + input.path, offset, limit, abortSignal);
  },
});

async function readTextFile(path: string, offset: number, limit: number, signal?: AbortSignal): Promise<string> {
  signal?.throwIfAborted();
  // Nonblocking open lets us reject FIFOs without waiting for a writer.
  const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    signal?.throwIfAborted();
    if (!(await file.stat()).isFile()) throw new Error(`路径不是普通文件：${path}`);

    const buffer = Buffer.alloc(limit + 1);
    let length = 0;
    while (length < buffer.length) {
      signal?.throwIfAborted();
      const { bytesRead } = await file.read(buffer, length, buffer.length - length, offset + length);
      if (bytesRead === 0) break;
      length += bytesRead;
    }

    const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: offset > 0 });
    if (length <= limit) return decoder.decode(buffer.subarray(0, length));

    const page = decoder.decode(buffer.subarray(0, limit), { stream: true });
    const next = offset + Buffer.byteLength(page) + (offset === 0 && buffer.subarray(0, 3).toString() === "\uFEFF" ? 3 : 0);
    return page + `\n[文件过长，已截断。继续读取请使用 offset=${next}]`;
  } finally {
    await file.close();
  }
}
