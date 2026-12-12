import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { isAbsolute, resolve, sep } from "node:path";
import { buildTool } from "../tool.js";

const MAX_FILE_BYTES = 10_000;

export const readFile = buildTool({
  name: "read_file",
  isReadOnly: true,
  isConcurrencySafe: true,
  schema: {
    description: "Read a local UTF-8 text file. Relative paths use the current working directory. Long files are truncated.",
    input_schema: {
      type: "object",
      properties: { path: { type: "string", description: "Absolute or relative file path" } },
      required: ["path"],
      additionalProperties: false,
    },
  },
  async call(input, { cwd, abortSignal }) {
    if (!input || typeof input !== "object" || Array.isArray(input) || !("path" in input) ||
        typeof input.path !== "string" || !input.path.trim() || Object.keys(input).length !== 1) {
      throw new Error('read_file 只接受一个非空字符串参数，例如 {"path":"/tmp/example.txt"}。');
    }
    if (isAbsolute(input.path)) return readTextFile(input.path, abortSignal);
    if (sep === "\\") return readTextFile(resolve(cwd, input.path), abortSignal);

    // On POSIX, let the filesystem resolve ".." after following any symlinks.
    const prefix = cwd.endsWith(sep) ? cwd : cwd + sep;
    return readTextFile(prefix + input.path, abortSignal);
  },
});

async function readTextFile(path: string, signal?: AbortSignal): Promise<string> {
  signal?.throwIfAborted();
  // Nonblocking open lets us reject FIFOs without waiting for a writer.
  const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    signal?.throwIfAborted();
    if (!(await file.stat()).isFile()) throw new Error(`路径不是普通文件：${path}`);

    const buffer = Buffer.alloc(MAX_FILE_BYTES + 1);
    let length = 0;
    while (length < buffer.length) {
      signal?.throwIfAborted();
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
