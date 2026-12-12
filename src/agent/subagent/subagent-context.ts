import { AgentContext } from "../runtime/agent-context.js";
import type { Tool } from "../tool.js";

export const MAX_DEPTH = 3;
const DISALLOWED_TOOLS = new Set(["agent", "help"]);

export function canCreateSubagent(depth: number) {
  return depth < MAX_DEPTH;
}

export function createSubagentContext(parent: AgentContext, readOnly = false, background = false, signal?: AbortSignal) {
  if (!canCreateSubagent(parent.depth)) throw new Error(`已达到最大递归深度 ${MAX_DEPTH}。`);
  const child = new AgentContext(parent.cwd, parent.readOnly || readOnly, parent, background);
  if (!background) {
    const lifetime = parent.abortController.signal;
    const source = signal ? AbortSignal.any([lifetime, signal]) : lifetime;
    const cancel = () => child.abortController.abort(source.reason);
    if (source.aborted) cancel();
    else {
      source.addEventListener("abort", cancel, { once: true });
      child.registerCleanup(() => source.removeEventListener("abort", cancel));
    }
  }
  return child;
}

export function filterToolsForAgent(tools: Tool[], child: AgentContext) {
  return tools.filter((tool) => !DISALLOWED_TOOLS.has(tool.name) && (!child.readOnly || tool.isReadOnly));
}
