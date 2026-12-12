import { fields, nonempty } from "../tools/input.js";

export const statuses = ["pending", "in_progress", "completed"] as const;
export type Status = typeof statuses[number];
export type TodoItem = { id: string; content: string; status: Status };

export function parseStatus(value: unknown): Status {
  if (value === "pending" || value === "in_progress" || value === "completed") return value;
  throw new Error("status 必须是 pending、in_progress 或 completed。");
}

export function checkTransition(from: Status, to: Status) {
  if (from !== to && from !== "in_progress" && !(from === "pending" && to === "in_progress")) {
    throw new Error(`不允许从 ${from} 转为 ${to}。`);
  }
}

export class TodoStore {
  private readonly lists = new Map<string, TodoItem[]>();

  get(agentId: string): readonly TodoItem[] {
    return this.lists.get(agentId) ?? [];
  }

  clear(agentId: string) {
    this.lists.delete(agentId);
  }

  update(agentId: string, todos: unknown, merge = false) {
    if (!Array.isArray(todos) || !todos.length) throw new Error("todos 必须是非空数组。");
    const previous = new Map(this.get(agentId).map((item) => [item.id, item]));
    const next = merge ? new Map(previous) : new Map<string, TodoItem>();
    const seen = new Set<string>();
    for (const input of todos) {
      const item = fields(input, ["id", "content", "status"]);
      const id = nonempty(item.id, "id");
      if (seen.has(id)) throw new Error(`重复的任务 ID ${id}。`);
      seen.add(id);
      const old = previous.get(id);
      const content = nonempty(item.content === undefined && merge ? old?.content : item.content, "content");
      const status = parseStatus(item.status);
      checkTransition(old?.status ?? "pending", status);
      next.set(id, { id, content, status });
    }
    const result = [...next.values()];
    if (result.filter((item) => item.status === "in_progress").length > 1) {
      throw new Error("同一时间最多一个任务进行中。");
    }
    if (result.every((item) => item.status === "completed")) this.clear(agentId);
    else this.lists.set(agentId, result);
    return this.get(agentId);
  }
}
