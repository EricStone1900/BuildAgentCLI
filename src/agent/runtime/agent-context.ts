import { BackgroundManager } from "../subagent/background-manager.js";
import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { TodoStore, type TodoItem } from "../todo/todo-store.js";

export type Board = { items: readonly TodoItem[]; jobs: string[] };
export type Listener = (board: Board, notice?: string) => void;

export class AgentSession {
  readonly sessionId = randomUUID();
  readonly background = new BackgroundManager((jobs, notice) => this.publish({ jobs }, notice));
  readonly todos = new TodoStore();
  private readonly listeners = new Set<Listener>();
  board: Board = { items: [], jobs: [] };

  subscribe(listener: Listener) {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  publish(change: Partial<Board>, notice?: string) {
    this.board = { ...this.board, ...change };
    for (const listener of this.listeners) listener(this.board, notice);
  }
}

export class AgentContext {
  readonly agentId = `agent_${randomUUID()}`;
  releaseClaimsOnExit = false;
  readonly resources = new Set<() => void | Promise<void>>();
  readonly session: AgentSession;
  readonly depth: number;
  readonly parentAgentId?: string;

  constructor(readonly cwd: string, readonly readOnly: boolean, parent?: AgentContext,
    readonly isAsync = false, readonly abortController = new AbortController()) {
    this.parentAgentId = parent?.agentId;
    this.session = parent?.session ?? new AgentSession();
    this.depth = parent ? parent.depth + 1 : 0;
  }

  // MCP clients can register their own close callback without coupling the loop to a transport.
  registerCleanup(cleanup: () => void | Promise<void>) {
    this.resources.add(cleanup);
    return () => { this.resources.delete(cleanup); };
  }

  dispose() {
    return agentScope.run(this, () => this.cleanup());
  }

  private async cleanup() {
    this.abortController.abort();
    if (!this.depth) await this.session.background.close();
    this.session.todos.clear(this.agentId);
    const results = await Promise.allSettled([...this.resources].map(async (cleanup) => cleanup()));
    this.resources.clear();
    for (const result of results) {
      if (result.status === "rejected") this.session.publish({}, `资源回收失败 ${String(result.reason)}`);
    }
  }
}

export const agentScope = new AsyncLocalStorage<AgentContext>();

export function currentAgent() {
  const context = agentScope.getStore();
  if (!context) throw new Error("缺少 Agent 上下文。");
  return context;
}
