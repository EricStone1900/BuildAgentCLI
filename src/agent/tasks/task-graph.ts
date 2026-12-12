import { checkTransition, parseStatus, type Status } from "../todo/todo-store.js";
import { fields, nonempty } from "../tools/input.js";

export interface Task {
  id: string;
  title: string;
  description: string;
  status: Status;
  assignee?: string;
  blocks: string[];
  blockedBy: string[];
  createdAt: string;
  updatedAt: string;
  runner?: { agentId: string; pid: number };
}

export function taskId(value: unknown) {
  const id = nonempty(value, "id");
  if (!/^[1-9]\d*$/.test(id) || !Number.isSafeInteger(Number(id))) throw new Error("非法任务 ID。");
  return id;
}

function ids(value: unknown): string[] {
  if (!Array.isArray(value)) throw new Error("依赖必须为 ID 数组。");
  return [...new Set(value.map(taskId))];
}

export function getTask(tasks: Task[], id: string) {
  const task = tasks.find((item) => item.id === id);
  if (!task) throw new Error(`任务 #${id} 不存在。`);
  return task;
}

export function validateGraph(tasks: Task[]) {
  const graph = new Map(tasks.map((t) => [taskId(t.id), t]));
  if (graph.size !== tasks.length) throw new Error("存在重复任务。");
  const remaining = new Map<string, number>();
  const ready: Task[] = [];
  for (const t of tasks) {
    parseStatus(t.status);
    nonempty(t.title, "title");
    nonempty(t.description, "description");
    if (t.assignee !== undefined) nonempty(t.assignee, "assignee");
    if (t.runner && (!Number.isSafeInteger(t.runner.pid) || t.runner.pid <= 0 || !t.runner.agentId)) {
      throw new Error("无效的运行记录。");
    }
    for (const key of ["blocks", "blockedBy"] as const) {
      if (ids(t[key]).length !== t[key].length) throw new Error("重复的依赖。");
      for (const id of t[key]) {
        const other = graph.get(id);
        if (!other || !other[key === "blocks" ? "blockedBy" : "blocks"].includes(t.id)) {
          throw new Error(`依赖 #${id} 不存在或不一致。`);
        }
        if (key === "blockedBy" && t.status !== "pending" && other.status !== "completed") {
          throw new Error(`任务 #${t.id} 被 #${id} 阻塞。`);
        }
      }
    }
    remaining.set(t.id, t.blockedBy.length);
    if (!t.blockedBy.length) ready.push(t);
  }
  for (const t of ready) {
    for (const id of t.blocks) {
      const count = remaining.get(id)! - 1;
      remaining.set(id, count);
      if (!count) ready.push(graph.get(id)!);
    }
  }
  if (ready.length !== tasks.length) throw new Error("检测到循环依赖。");
}

function applyEdges(tasks: Task[], task: Task, args: Record<string, unknown>, now: string) {
  for (const key of ["blockedBy", "blocks"] as const) {
    if (args[key] === undefined) continue;
    const reverse = key === "blocks" ? "blockedBy" : "blocks";
    const next = ids(args[key]);
    for (const id of new Set([...task[key], ...next])) {
      if (id === task.id) throw new Error("不能依赖自身。");
      const other = getTask(tasks, id);
      if (next.includes(id) === task[key].includes(id)) continue;
      other[reverse] = next.includes(id) ? [...other[reverse], task.id] : other[reverse].filter((v) => v !== task.id);
      other.updatedAt = now;
    }
    task[key] = next;
  }
}

// Mutate only a private transaction snapshot. Validate both directions before committing.
export function createTask(tasks: Task[], id: string, input: unknown) {
  const args = fields(input, ["title", "description", "blocks", "blockedBy", "assignee"]);
  const now = new Date().toISOString();
  const task: Task = {
    id, title: nonempty(args.title, "title"), description: nonempty(args.description, "description"),
    status: "pending", blocks: [], blockedBy: [], createdAt: now, updatedAt: now,
  };
  if (args.assignee !== undefined) task.assignee = nonempty(args.assignee, "assignee");
  tasks.push(task);
  applyEdges(tasks, task, args, now);
  return task;
}

export function updateTask(tasks: Task[], input: unknown, agentId: string) {
  const args = fields(input, ["id", "title", "description", "status", "assignee", "blocks", "blockedBy"]);
  const task = getTask(tasks, taskId(args.id));
  if (task.runner && task.runner.agentId !== agentId) throw new Error("任务已被其他 Agent 领取。");
  for (const key of ["title", "description", "assignee"] as const) {
    if (args[key] !== undefined) task[key] = nonempty(args[key], key);
  }
  if (args.status !== undefined) {
    const status = parseStatus(args.status);
    checkTransition(task.status, status);
    task.status = status;
    if (status === "in_progress") {
      task.runner = { agentId, pid: process.pid };
      task.assignee ??= agentId;
    } else {
      delete task.runner;
      if (status === "pending" && task.assignee === agentId) delete task.assignee;
    }
  }
  task.updatedAt = new Date().toISOString();
  applyEdges(tasks, task, args, task.updatedAt);
  return task;
}
