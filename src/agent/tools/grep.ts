import { constants } from "node:fs";
import { lstat, open } from "node:fs/promises";
import { Worker } from "node:worker_threads";
import { buildTool } from "../tool.js";
import { SearchResults, resolveSearchPath, searchInput, searchRelativePath, walkSearchFiles } from "./search-files.js";

const MAX_FILE_BYTES = 1024 * 1024;
const MAX_MATCHES = 500;
const REGEX_TIMEOUT_MS = 2_000;

// Keep the evaluator in the CLI bundle. Only this fixed source runs as code.
const MATCH_WORKER = String.raw`
  const { parentPort, workerData } = require("node:worker_threads");
  const regex = new RegExp(workerData.pattern, "i");
  parentPort.on("message", (text) => {
    const lines = text.split(/\r?\n/);
    if (lines.at(-1) === "") lines.pop();
    const matches = [];
    for (const [index, line] of lines.entries()) {
      const match = regex.exec(line);
      if (match) {
        const start = match.index < 900 ? 0 : match.index - 100;
        const snippet = line.slice(start, start + 1_000).replace(/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/g, "");
        const preview = (start ? "…" : "") + snippet + (start + 1_000 < line.length ? "…" : "");
        matches.push({ number: index + 1, preview });
        if (matches.length > workerData.limit) break;
      }
    }
    parentPort.postMessage(matches);
  });
`;

type Match = { number: number; preview: string };

function matchLines(worker: Worker, text: string, signal?: AbortSignal): Promise<Match[]> {
  signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    function cleanup() {
      clearTimeout(timer);
      worker.off("message", succeed);
      worker.off("error", fail);
      worker.off("exit", exited);
      signal?.removeEventListener("abort", cancel);
    }
    function succeed(matches: Match[]) {
      cleanup();
      resolve(matches);
    }
    function fail(error: unknown) {
      cleanup();
      reject(error);
    }
    function exited(code: number) {
      fail(new Error(`grep 正则线程提前退出（${code}）。`));
    }
    function cancel() {
      fail(signal?.reason);
    }

    const timer = setTimeout(() => fail(new Error("grep 正则匹配超时，请简化表达式或缩小搜索范围。")), REGEX_TIMEOUT_MS);
    worker.once("message", succeed);
    worker.once("error", fail);
    worker.once("exit", exited);
    signal?.addEventListener("abort", cancel, { once: true });
    worker.postMessage(text);
  });
}

async function readSearchText(path: string, signal?: AbortSignal): Promise<string | undefined> {
  signal?.throwIfAborted();
  if (!(await lstat(path)).isFile()) return;
  const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK | (constants.O_NOFOLLOW ?? 0));
  try {
    const entry = await file.stat();
    if (!entry.isFile() || entry.size > MAX_FILE_BYTES) return;
    const buffer = Buffer.alloc(entry.size + 1);
    let length = 0;
    while (length < buffer.length) {
      signal?.throwIfAborted();
      const { bytesRead } = await file.read(buffer, length, buffer.length - length, length);
      if (!bytesRead) break;
      length += bytesRead;
    }
    if (length === buffer.length) return;
    const bytes = buffer.subarray(0, length);
    if (bytes.includes(0)) return;
    try {
      return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } catch {
      return;
    }
  } finally {
    await file.close();
  }
}

async function* singleFile(path: string) {
  yield path;
}

export const grep = buildTool({
  name: "grep",
  isReadOnly: true,
  isConcurrencySafe: true,
  schema: {
    description: "Search UTF-8 files for a case-insensitive regular expression. Returns paths, line numbers, and matching lines.",
    input_schema: {
      type: "object",
      properties: {
        pattern: { type: "string", description: "JavaScript regular expression to match against each line" },
        path: { type: "string", description: "Workspace-relative directory or file; defaults to the working directory" },
        include: { type: "string", description: "Optional extension filter, for example ts" },
      },
      required: ["pattern"],
      additionalProperties: false,
    },
  },
  async call(input, context) {
    const { pattern, path, include } = searchInput(input, true);
    try {
      new RegExp(pattern, "i");
    } catch {
      throw new Error("无效的正则表达式。");
    }
    const { root, target, isDirectory } = await resolveSearchPath(path, context);
    const { abortSignal } = context;
    const files = isDirectory ? walkSearchFiles(target, abortSignal) : singleFile(target);
    const suffix = include?.startsWith(".") ? include : include && `.${include}`;
    const results = new SearchResults(MAX_MATCHES);
    const worker = new Worker(MATCH_WORKER, { eval: true, execArgv: [], workerData: { pattern, limit: MAX_MATCHES } });
    // An error can arrive while the caller is reading a file between requests.
    worker.on("error", () => {});
    let skipped = 0;
    try {
      search: for await (const file of files) {
        if (suffix && !file.endsWith(suffix)) continue;
        const text = await readSearchText(file, abortSignal);
        if (text === undefined) {
          skipped++;
          continue;
        }
        const displayPath = searchRelativePath(root, file);
        for (const { number, preview } of await matchLines(worker, text, abortSignal)) {
          if (!results.add(`${displayPath}:${number}: ${preview}`)) break search;
        }
      }
    } finally {
      await worker.terminate();
    }
    abortSignal?.throwIfAborted();
    const output = results.format("条匹配行", "没有匹配的内容。");
    return skipped ? `${output}\n[跳过 ${skipped} 个非文本、超限或读取期间变化的文件]` : output;
  },
});
