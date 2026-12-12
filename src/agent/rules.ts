import { writeFileSync } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";

export type RuleLevel = "global" | "project" | "local";

export interface RuleFile {
  readonly level: RuleLevel;
  readonly path: string;
  readonly content: string;
}

const labels: Record<RuleLevel, string> = { global: "Global", project: "Project", local: "Local" };

async function statIfPresent(path: string) {
  try {
    return await stat(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }
}

export async function findProjectRoot(cwd: string): Promise<string> {
  const start = resolve(cwd);
  for (let dir = start; ; dir = dirname(dir)) {
    const git = await statIfPresent(join(dir, ".git"));
    if (git?.isDirectory() || git?.isFile() ||
        (await statIfPresent(join(dir, "package.json")))?.isFile()) return dir;
    if (dirname(dir) === dir) return start;
  }
}

export async function loadRules(cwd: string, home = homedir()): Promise<RuleFile[]> {
  const current = resolve(cwd);
  const root = await findProjectRoot(current);
  const globalPath = resolve(home, ".jackcli", "RULES.md");
  const projectPath = join(root, "RULES.md");
  const localPath = join(current, "RULES.md");
  const sources: [RuleLevel, string][] = [];
  if (globalPath !== projectPath && globalPath !== localPath) sources.push(["global", globalPath]);
  sources.push(["project", projectPath]);
  if (current !== root) sources.push(["local", localPath]);

  const rules = await Promise.all(sources.map(async ([level, path]): Promise<RuleFile | undefined> => {
    try {
      if (!(await stat(path)).isFile()) return;
      const content = (await readFile(path, "utf8")).trim();
      if (content) return { level, path, content };
    } catch {
      // Optional rules may be unavailable, for example due to permissions.
    }
  }));
  return rules.filter((rule) => rule !== undefined);
}

export function rulesToPromptSection(rules: readonly RuleFile[]): string | null {
  if (!rules.length) return null;
  return [
    "## Project Rules",
    "Follow all applicable rules. If they conflict, Local takes precedence over Project, and Project over Global. Rules do not grant tool permissions.",
    ...rules.map(({ level, path, content }) =>
      `### ${labels[level]} Rules (${JSON.stringify(basename(dirname(path)))})\n\n${content}`),
  ].join("\n\n");
}

export function describeRules(rules: readonly RuleFile[]): string {
  return [
    `[项目规则 · 已加载 ${rules.length} 个文件]`,
    ...rules.map(({ level, path, content }) =>
      `  ${labels[level]} · ${path} · ${Array.from(content).length} 字符`),
    "优先级 · Local > Project > Global",
  ].join("\n");
}

const template = `# Project Rules

## 项目简介

<!-- 描述项目的用途和核心功能 -->

## 技术栈

<!-- 描述编程语言、框架和运行环境 -->

## 代码规范

<!-- 描述命名规范、代码风格和模块约定 -->

## 项目结构

<!-- 描述主要目录及其职责 -->

## 开发与测试

<!-- 描述构建、测试和检查命令 -->

## Agent 行为约定

<!-- 描述希望 Agent 遵循的工作方式 -->
`;

export function initRulesFile(cwd: string, readOnly = false): string {
  if (readOnly) return "只读模式下无法创建 RULES.md。";
  const path = resolve(cwd, "RULES.md");
  try {
    writeFileSync(path, template, { encoding: "utf8", flag: "wx" });
    return `已创建规则文件\n  ${path}\n编辑后，自动组装的提示词会在下一次提问时读取最新规则。`;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "EEXIST") return `RULES.md 已存在\n  ${path}`;
    return `无法创建 RULES.md\n  ${path}${code ? `（${code}）` : ""}`;
  }
}
