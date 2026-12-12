import { lstat, readdir, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { parse } from "yaml";
import { nonempty } from "../tools/input.js";

const MAX_BYTES = 128 * 1024;

export function parseSkillFile(source: string, fallback: string) {
  const text = source.replace(/^\uFEFF/, "").replaceAll("\r\n", "\n");
  const header = /^---\n([\s\S]*?)\n---(?:\n|$)/.exec(text);
  if (!header && text.startsWith("---\n")) throw new Error("SKILL.md 缺少 frontmatter 结束标记。");
  const meta = header ? parse(header[1], { maxAliasCount: 0 }) : {};
  if (!meta || typeof meta !== "object" || Array.isArray(meta)) throw new Error("技能元数据必须为对象。");
  const content = nonempty(text.slice(header?.[0].length ?? 0), "SKILL.md");
  const title = /^#\s+(.+)$/m.exec(content)?.[1];
  const name = nonempty(meta.name ?? title ?? fallback, "name");
  const description = nonempty(meta.description ?? content.split("\n").find((s) => s.trim() && !s.startsWith("#")) ?? name, "description");
  const mode: unknown = meta.mode ?? "inline";
  if (mode !== "inline" && mode !== "fork" && mode !== "remote") throw new Error("未知技能模式。");
  return { name, description, mode, content };
}

async function entry(path: string) {
  return lstat(path).catch((error) => {
    if (error.code !== "ENOENT") throw error;
    return undefined;
  });
}

export async function discoverSkills(cwd: string, signal?: AbortSignal) {
  const skills: (ReturnType<typeof parseSkillFile> & { path: string; key: string })[] = [];
  const warnings: string[] = [];
  async function load(path: string, key: string) {
    signal?.throwIfAborted();
    try {
      const info = await entry(path);
      if (!info?.isFile()) return;
      if (info.size > MAX_BYTES) throw new Error("技能超过 128 KiB。");
      const skill = parseSkillFile(await readFile(path, { encoding: "utf8", signal }), key);
      skills.push({ ...skill, key, path });
    } catch (error) {
      signal?.throwIfAborted();
      warnings.push(`${path} ${String(error)}`);
    }
  }
  await load(join(cwd, "SKILL.md"), "project");
  for (const [root, ...parts] of [[cwd, ".skills"], [cwd, ".jackcli", "skills"], [homedir(), ".jackcli", "skills"]]) {
    let dir = root;
    for (const part of parts) {
      dir = join(dir, part);
      if (!(await entry(dir))?.isDirectory()) {
        dir = "";
        break;
      }
    }
    if (!dir) continue;
    for (const item of await readdir(dir, { withFileTypes: true })) {
      if (item.isDirectory()) await load(join(dir, item.name, "SKILL.md"), item.name);
    }
  }
  return { skills, warnings };
}

// Only explicit process-level mappings are trusted. Neither project files nor model input can specify a URL.
export async function remoteSkill(name: string, signal?: AbortSignal) {
  const sources = JSON.parse(process.env.JACKCLI_REMOTE_SKILLS ?? "{}");
  if (!sources || !Object.hasOwn(sources, name)) throw new Error("未配置可信远程技能。");
  const url = new URL(nonempty(sources[name], "URL"));
  if (url.protocol !== "https:" || url.username || url.password) throw new Error("远程技能必须使用可信 HTTPS 来源。");
  const timeout = AbortSignal.timeout(10_000);
  const response = await fetch(url, {
    redirect: "error", signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  });
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    throw new Error(`远程技能读取失败 HTTP ${response.status}`);
  }
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > MAX_BYTES) throw new Error("远程技能超过 128 KiB。");
    chunks.push(chunk);
  }
  return parseSkillFile(Buffer.concat(chunks).toString("utf8"), name).content;
}
