import { randomUUID } from "node:crypto";
import { lstat, readdir, readFile, unlink } from "node:fs/promises";
import { dirname } from "node:path";
import lockfile from "proper-lockfile";
import { prepareWorkspaceFile, writeWorkspaceFile } from "../tools/workspace-file.js";
import { validateGraph, type Task } from "./task-graph.js";

interface Snapshot {
  nextId: number;
  revision: string;
  tasks: Task[];
}

function validate(snapshot: Snapshot) {
  if (!Number.isSafeInteger(snapshot.nextId) || snapshot.nextId < 1 ||
      !Array.isArray(snapshot.tasks) || snapshot.tasks.length !== snapshot.nextId - 1 ||
      snapshot.tasks.some((t, index) => t.id !== String(index + 1))) {
    throw new Error("任务存储损坏，无法还原任务编号。");
  }
  validateGraph(snapshot.tasks);
  return snapshot;
}

function recoverAbandoned(tasks: Task[]) {
  for (const task of tasks) {
    if (task.status !== "in_progress") continue;
    if (task.runner) {
      try {
        process.kill(task.runner.pid, 0);
        continue;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ESRCH") continue;
      }
    }
    if (task.assignee === task.runner?.agentId) delete task.assignee;
    delete task.runner;
    task.status = "pending";
    task.updatedAt = new Date().toISOString();
  }
}

const directory = ".jackcli/tasks";
const metadata = "metadata.json";
const journal = "pending.json";

export class TaskStore {
  constructor(private readonly cwd: string, private readonly changed: (tasks: Task[]) => void = () => {}) {}

  private file(name: string, create = false) {
    return prepareWorkspaceFile(`${directory}/${name}`, { cwd: this.cwd }, create);
  }

  private async read(name: string) {
    const file = await this.file(name);
    if (!file.existing) return;
    const data = await readFile(file.target, "utf8").catch((error) => {
      if (error.code !== "ENOENT" || name !== journal) throw error;
    });
    return data === undefined ? undefined : JSON.parse(data);
  }

  private async write(name: string, value: unknown) {
    await writeWorkspaceFile(await this.file(name), JSON.stringify(value, null, 2) + "\n");
  }

  // Commit point is the atomic journal rename. Readers can use it immediately,
  // including in read-only mode. The next writer finishes an interrupted commit.
  private async install(snapshot: Snapshot, previous?: Map<string, string>) {
    for (const task of snapshot.tasks) {
      if (previous?.get(task.id) !== JSON.stringify(task)) await this.write(`${task.id}.json`, task);
    }
    await this.write(metadata, { nextId: snapshot.nextId, revision: snapshot.revision });
    await unlink((await this.file(journal)).target);
  }

  private async snapshot(): Promise<Snapshot> {
    for (let attempt = 0; attempt < 5; attempt++) {
      const pending = await this.read(journal);
      if (pending !== undefined) return validate(pending);
      const header = await this.read(metadata);
      if (header === undefined) {
        const files = await readdir(dirname((await this.file(metadata)).target));
        if (!files.some((name) => /^\d+\.json$/.test(name))) return { nextId: 1, revision: "", tasks: [] };
        if (await this.read(journal) || await this.read(metadata)) continue;
        throw new Error("缺少任务元数据，已保留现有任务文件。");
      }
      if (!Number.isSafeInteger(header.nextId) || header.nextId < 1) throw new Error("非法任务编号。");
      const tasks: Task[] = [];
      for (let id = 1; id < header.nextId; id++) {
        const task = await this.read(`${id}.json`);
        if (!task) throw new Error(`缺少任务 #${id}。`);
        tasks.push(task);
      }
      if (await this.read(journal) === undefined && (await this.read(metadata))?.revision === header.revision) {
        return validate({ ...header, tasks });
      }
    }
    throw new Error("任务列表正在更新，请重试。");
  }

  async list() {
    for (const name of [".jackcli", directory]) {
      const dir = await lstat(`${this.cwd}/${name}`).catch((error) => {
        if (error.code !== "ENOENT") throw error;
      });
      if (!dir) return [];
      if (!dir.isDirectory()) throw new Error("任务目录必须是普通目录。");
    }
    const { tasks } = await this.snapshot();
    recoverAbandoned(tasks);
    this.changed(tasks);
    return tasks;
  }

  async change<T>(mutate: (tasks: Task[], nextId: string) => T, signal?: AbortSignal): Promise<T> {
    signal?.throwIfAborted();
    const dir = dirname((await this.file(metadata, true)).target);
    const release = await lockfile.lock(dir, {
      lockfilePath: `${dir}/.lock`, stale: 5000, retries: { retries: 70, minTimeout: 20, maxTimeout: 100, randomize: true },
    });
    try {
      signal?.throwIfAborted();
      const pending = await this.read(journal);
      if (pending !== undefined) await this.install(validate(pending));
      const { tasks, nextId } = await this.snapshot();
      const previous = new Map(tasks.map((t) => [t.id, JSON.stringify(t)]));
      recoverAbandoned(tasks);
      const value = mutate(tasks, String(nextId));
      const next = validate({ tasks, revision: randomUUID(), nextId: tasks.length + 1 });
      signal?.throwIfAborted();
      if (tasks.every((task) => previous.get(task.id) === JSON.stringify(task))) return value;
      await this.write(journal, next);
      await this.install(next, previous);
      this.changed(tasks);
      return value;
    } finally {
      await release();
    }
  }
}
