import { buildTool } from "../tool.js";
import { currentAgent } from "../runtime/agent-context.js";
import { delegate } from "./agent-tool.js";
import { fields, nonempty } from "./input.js";

export const skillTool = buildTool({
  name: "skill",
  isDeferredTool: true,
  isReadOnly: true,
  schema: {
    description: "List local skills without a name, or load SKILL.md by name. Fork runs in an isolated child. Remote requires a trusted name.",
    input_schema: {
      type: "object", additionalProperties: false,
      properties: { name: { type: "string" }, mode: { enum: ["inline", "fork", "remote"] }, task: { type: "string" } },
    },
  },
  async call(input, context) {
    const args = fields(input, ["name", "mode", "task"]);
    const { discoverSkills, remoteSkill } = await import("../skills/skill-loader.js");
    if (args.mode === "remote") return remoteSkill(nonempty(args.name, "name"), context.abortSignal);
    const { skills, warnings } = await discoverSkills(context.cwd, context.abortSignal);
    const list = [...skills.map((s) => `${s.name} (${s.key}) · ${s.description}`), ...warnings].join("\n");
    if (args.name === undefined) return list || "未找到本地技能。";
    const name = nonempty(args.name, "name").toLowerCase();
    const skill = skills.find((s) => [s.name, s.key].some((v) => v.toLowerCase() === name));
    if (!skill) throw new Error(`未找到技能 ${name}。\n${list}`);
    const mode = args.mode ?? skill.mode;
    if (mode === "remote") return remoteSkill(skill.name, context.abortSignal);
    const content = `技能 ${skill.name} · ${skill.path}\n${skill.content}`;
    if (mode === "inline") return content;
    if (mode !== "fork") throw new Error("未知技能模式。");
    const task = args.task === undefined ? "执行以下技能。" : nonempty(args.task, "task");
    return delegate(context, `${task}\n\n${content}`, currentAgent().readOnly);
  },
});
