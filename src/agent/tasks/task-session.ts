import type { AgentContext } from "../runtime/agent-context.js";
import { TaskStore } from "./task-store.js";
import { createTask, updateTask, type Task } from "./task-graph.js";

export function taskStore(context: AgentContext) {
  return new TaskStore(context.cwd, (tasks) => {
    const items = tasks.map(({ id, title, status, blockedBy, assignee }) => {
      const deps = blockedBy.filter((key) => tasks[Number(key) - 1].status !== "completed");
      const blocked = deps.length ? ` · 等待 #${deps.join(", #")}` : "";
      const owner = assignee ? ` · ${assignee.slice(0, 14)}` : "";
      return { id, status, content: `#${id} ${title}${blocked}${owner}` };
    });
    context.session.publish({ items });
  });
}

export function trackClaim(context: AgentContext, task: Task) {
  if (task.runner?.agentId !== context.agentId || context.releaseClaimsOnExit) return;
  context.releaseClaimsOnExit = true;
  context.registerCleanup(async () => {
    await taskStore(context).change((tasks) => {
      for (const item of tasks) {
        if (item.runner?.agentId === context.agentId) {
          updateTask(tasks, { id: item.id, status: "pending" }, context.agentId);
        }
      }
    });
  });
}

// The delegating Agent owns lifecycle writes even when the worker has only read tools.
export async function claimBackgroundTask(child: AgentContext, prompt: string, taskId?: string, signal?: AbortSignal) {
  const store = taskStore(child);
  const task = await store.change((tasks, nextId) => {
    const id = taskId ?? createTask(tasks, nextId, { title: prompt.slice(0, 80), description: prompt }).id;
    return updateTask(tasks, { id, assignee: child.agentId, status: "in_progress" }, child.agentId);
  }, signal);
  trackClaim(child, task);
  return task.id;
}

export async function completeBackgroundTask(child: AgentContext, id: string) {
  await taskStore(child).change((tasks) => {
    updateTask(tasks, { id, status: "completed" }, child.agentId);
  }, child.abortController.signal);
}
