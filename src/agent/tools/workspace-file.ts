import { randomUUID } from "node:crypto";
import type { BigIntStats } from "node:fs";
import { lstat, mkdir, open, realpath, rename, unlink } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { ToolContext } from "../tool.js";

function validatePath(path: string): void {
  const segments = path.split("/");
  if (!path.trim() || /[\\:\0]/.test(path) || isAbsolute(path) || segments.includes("..") ||
      !segments.at(-1) || segments.at(-1) === ".") {
    throw new Error("需要工作目录内的相对文件路径，并使用 / 分隔目录。");
  }
  if (sep === "\\" && segments.some((segment) => segment && segment !== "." &&
      (/[<>"|?*\u0001-\u001f]|[. ]$/.test(segment) ||
        /^(?:con|prn|aux|nul|conin\$|conout\$|(?:com|lpt)[1-9¹²³]) *(?:\.|$)/i.test(segment)))) {
    throw new Error("路径包含 Windows 保留名称或字符。");
  }
}

async function directoryEntry(path: string) {
  try {
    return await lstat(path, { bigint: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return undefined;
  }
}

async function checkParents(root: string, segments: string[], create: boolean, signal?: AbortSignal) {
  const parents = [root];
  for (const segment of segments) parents.push(join(parents[parents.length - 1], segment));

  for (const [index, parent] of parents.entries()) {
    signal?.throwIfAborted();
    let entry = await directoryEntry(parent);
    if (!entry && index > 0 && create) {
      signal?.throwIfAborted();
      try {
        await mkdir(parent);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      }
      entry = await directoryEntry(parent);
    }
    if (!entry?.isDirectory()) {
      throw new Error(`父路径必须是普通目录：${relative(root, parent) || "."}。`);
    }
  }
}

async function checkTarget(target: string) {
  const entry = await directoryEntry(target);
  if (entry && !entry.isFile()) throw new Error("目标必须是普通文件。");
  return entry;
}

export async function prepareWorkspaceFile(path: string, { cwd, abortSignal }: ToolContext, createParents: boolean) {
  validatePath(path);
  abortSignal?.throwIfAborted();
  const root = await realpath(cwd);
  const target = resolve(root, path);
  const relativePath = relative(root, target);
  if (!relativePath || relativePath === ".." || relativePath.startsWith(`..${sep}`) || isAbsolute(relativePath)) {
    throw new Error("目标必须位于工作目录内。");
  }
  const parents = relativePath.split(sep).slice(0, -1);
  await checkParents(root, parents, createParents, abortSignal);
  const existing = await checkTarget(target);
  return { root, target, relativePath, parents, existing };
}

export function assertFileUnchanged(expected: BigIntStats, current?: BigIntStats): void {
  if (!current?.isFile() || current.dev !== expected.dev || current.ino !== expected.ino ||
      current.size !== expected.size || current.mtimeNs !== expected.mtimeNs || current.ctimeNs !== expected.ctimeNs) {
    throw new Error("文件在编辑期间已变化，请重新读取后再编辑。");
  }
}

export async function writeWorkspaceFile(
  { root, target, parents, existing }: Awaited<ReturnType<typeof prepareWorkspaceFile>>,
  content: string,
  abortSignal?: AbortSignal,
  expected?: BigIntStats,
): Promise<void> {
  abortSignal?.throwIfAborted();
  const temporary = join(dirname(target), `.jackcli-write-${randomUUID()}.tmp`);
  const file = await open(temporary, "wx", 0o600);
  let committed = false;
  try {
    try {
      await file.writeFile(content, { encoding: "utf8", signal: abortSignal });
      if (existing) await file.chmod(Number(existing.mode & 0o777n));
      await file.sync();
    } finally {
      await file.close();
    }

    await checkParents(root, parents, false, abortSignal);
    const current = await checkTarget(target);
    if (expected) assertFileUnchanged(expected, current);
    abortSignal?.throwIfAborted();
    await rename(temporary, target);
    committed = true;
  } finally {
    if (!committed) await unlink(temporary);
  }
}
