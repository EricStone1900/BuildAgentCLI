import type { AgentContext } from "../runtime/agent-context.js";

type Job = { label: string; controller: AbortController; done: Promise<void> };

export class BackgroundManager {
  private readonly running = new Map<string, Job>();
  readonly notifications: string[] = [];

  constructor(private readonly report: (jobs: string[], notice?: string) => void) {}

  assertCapacity() {
    if (this.running.size >= 3) throw new Error("后台 Agent 已达并发上限 3。");
  }

  start(child: AgentContext, task: string, run: () => Promise<string>, taskId?: string) {
    this.assertCapacity();
    const { agentId, abortController } = child;
    const label = `${agentId} · ${taskId ? `#${taskId} ` : ""}${task.slice(0, 80)}`;
    const states = { completed: "已完成", failed: "失败", cancelled: "已取消" };
    const finish = (status: keyof typeof states, result: string) => {
      this.running.delete(agentId);
      const data = JSON.stringify({ agentId, taskId, status, result: result.slice(0, 4096) });
      const notice = `<task-notification>${data.replaceAll("<", "\\u003c")}</task-notification>`;
      this.notifications.push(notice);
      this.refresh(`后台任务 ${label} ${states[status]}\n${result.slice(0, 4096)}`);
    };
    const done = Promise.resolve().then(run).then(
      (result) => finish("completed", result),
      (error) => finish(error?.name === "AbortError" ? "cancelled" : "failed", String(error)),
    );
    this.running.set(agentId, { label, controller: abortController, done });
    this.refresh();
    return JSON.stringify({ agentId, taskId });
  }

  private refresh(notice?: string) {
    this.report([...this.running.values()].map((job) => job.label), notice);
  }

  cancel(id: string) {
    const job = this.running.get(id);
    if (!job) throw new Error("未找到运行中的后台 Agent。");
    job.controller.abort();
    return `正在取消 ${id}`;
  }

  async wait(signal: AbortSignal) {
    const cancel = () => { for (const job of this.running.values()) job.controller.abort(); };
    signal.addEventListener("abort", cancel, { once: true });
    try {
      signal.throwIfAborted();
      await Promise.all([...this.running.values()].map((job) => job.done));
      signal.throwIfAborted();
    } finally {
      signal.removeEventListener("abort", cancel);
    }
  }

  async close() {
    for (const job of this.running.values()) job.controller.abort();
    await Promise.allSettled([...this.running.values()].map((job) => job.done));
  }
}
