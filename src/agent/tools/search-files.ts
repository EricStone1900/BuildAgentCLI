import { lstat, readdir, realpath } from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import type { ToolContext } from "../tool.js";

export function searchInput(input: unknown, allowInclude = false) {
  if (!input || typeof input !== "object" || Array.isArray(input) ||
      !("pattern" in input) || typeof input.pattern !== "string" || !input.pattern ||
      ("path" in input && (typeof input.path !== "string" || !input.path.trim())) ||
      ("include" in input && (!allowInclude || typeof input.include !== "string" || !input.include.trim())) ||
      Object.keys(input).some((key) => key !== "pattern" && key !== "path" && key !== "include")) {
    throw new Error("需要非空的 pattern 字符串，path 和 include（如适用）为可选字符串。");
  }
  const { path = ".", include } = input as { path?: string; include?: string };
  return { pattern: input.pattern, path, include };
}

export async function resolveSearchPath(path: string, { cwd, abortSignal }: ToolContext) {
  const segments = path.split("/");
  if (isAbsolute(path) || /[\\:\0]/.test(path) || segments.includes("..") ||
      (sep === "\\" && segments.some((part) => part !== "." && /[. ]$/.test(part)))) {
    throw new Error("搜索路径必须位于工作目录内，并使用 / 分隔目录。");
  }
  abortSignal?.throwIfAborted();
  const root = await realpath(cwd);
  const target = resolve(root, path);
  const fromRoot = relative(root, target);
  if (fromRoot === ".." || fromRoot.startsWith(`..${sep}`) || isAbsolute(fromRoot)) {
    throw new Error("搜索路径必须位于工作目录内。");
  }
  let current = root;
  let entry = await lstat(root);
  for (const segment of fromRoot.split(sep).filter(Boolean)) {
    abortSignal?.throwIfAborted();
    if (!entry.isDirectory()) throw new Error("搜索路径的父路径必须是普通目录。");
    current = join(current, segment);
    entry = await lstat(current);
  }
  if (!entry.isDirectory() && !entry.isFile()) throw new Error("搜索路径必须是普通文件或目录。");
  return { root, target, isDirectory: entry.isDirectory() };
}

export async function* walkSearchFiles(directory: string, signal?: AbortSignal): AsyncGenerator<string> {
  signal?.throwIfAborted();
  if (!(await lstat(directory)).isDirectory()) return;
  const entries = await readdir(directory, { withFileTypes: true });
  entries.sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
  for (const entry of entries) {
    signal?.throwIfAborted();
    if (entry.name.startsWith(".") || entry.name === "node_modules") continue;
    const path = join(directory, entry.name);
    if (entry.isDirectory()) yield* walkSearchFiles(path, signal);
    else if (entry.isFile()) yield path;
  }
}

export function searchRelativePath(root: string, path: string): string {
  return relative(root, path).split(sep).join("/");
}

export class SearchResults {
  private readonly lines: string[] = [];
  private length = 0;
  private truncated = false;

  constructor(private readonly limit: number) {}

  add(line: string): boolean {
    if (this.lines.length >= this.limit || this.length + line.length + 1 > 1024 * 1024) {
      this.truncated = true;
      return false;
    }
    this.lines.push(line);
    this.length += line.length + 1;
    return true;
  }

  format(unit: string, empty: string): string {
    if (!this.lines.length && !this.truncated) return empty;
    const header = this.truncated
      ? `返回 ${this.lines.length} ${unit}（结果已截断）`
      : `找到 ${this.lines.length} ${unit}`;
    return [header, ...this.lines].join("\n");
  }
}
