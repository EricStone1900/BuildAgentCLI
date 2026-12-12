import type { AgentMessage, ToolResult } from "../messages.js";

const eligible = new Set(["read_file", "bash", "grep", "glob"]);
const cleared = "[此工具结果已被微压缩清理，以释放上下文空间]";

export function microcompact(messages: AgentMessage[], keep: number,
  pathFor: (item: ToolResult) => string | undefined = () => undefined): AgentMessage[] {
  // Match IDs within the adjacent call group. Providers may reuse IDs across turns.
  let recent = 0;
  const next = messages.slice();
  for (let i = messages.length - 1; i > 0; i--) {
    const results = messages[i];
    const calls = messages[i - 1];
    if (results.type !== "tool_result" || calls.type !== "assistant") continue;
    const ids = new Set(calls.content.flatMap((block) =>
      block.type === "tool_use" && eligible.has(block.name) ? [block.id] : []));
    let content: ToolResult[] | undefined;
    for (let j = results.content.length - 1; j >= 0; j--) {
      const item = results.content[j];
      if (!ids.has(item.tool_use_id) || item.is_error || recent++ < keep) continue;
      const path = pathFor(item);
      const replacement = path ? `${cleared} 完整结果见 ${path}` : cleared;
      if (replacement.length >= item.content.length || item.content.startsWith(cleared)) continue;
      content ??= results.content.slice();
      content[j] = { ...item, content: replacement };
    }
    if (content) next[i] = { ...results, content };
  }
  return next;
}
