import { currentAgent } from "../runtime/agent-context.js";
import { parseStatus, statuses } from "../todo/todo-store.js";
import { createTask, getTask, taskId, updateTask } from "../tasks/task-graph.js";
import { buildTool } from "../tool.js";
import { fields } from "./input.js";

const text = { type: "string" };
const edges = { type: "array", items: text, uniqueItems: true };
const details = { title: text, description: text, blockedBy: edges, blocks: edges, assignee: text };
const status = { enum: statuses };

export const taskCreateTool = buildTool({
  name: "task_create",
  schema: {
    description: "Create a persistent pending task. blockedBy lists prerequisites and blocks lists dependents.",
    input_schema: {
      type: "object", additionalProperties: false, properties: details, required: ["title", "description"],
    },
  },
  async call(input, { abortSignal }) {
    const { taskStore } = await import("../tasks/task-session.js");
    const task = await taskStore(currentAgent()).change((tasks, id) => createTask(tasks, id, input), abortSignal);
    return JSON.stringify(task);
  },
});

export const taskUpdateTool = buildTool({
  name: "task_update",
  schema: {
    description: "Update a task or replace either dependency list. Claim pending work with in_progress, then complete or release to pending.",
    input_schema: {
      type: "object", additionalProperties: false, properties: { ...details, id: text, status }, required: ["id"],
    },
  },
  async call(input, { abortSignal }) {
    const { taskStore, trackClaim } = await import("../tasks/task-session.js");
    const agent = currentAgent();
    const task = await taskStore(agent).change((tasks) => updateTask(tasks, input, agent.agentId), abortSignal);
    trackClaim(agent, task);
    return JSON.stringify(task);
  },
});

export const taskListTool = buildTool({
  name: "task_list",
  isReadOnly: true,
  schema: {
    description: "List persistent tasks by optional status. For full details select:task_get via tool_search.",
    input_schema: { type: "object", additionalProperties: false, properties: { status } },
  },
  async call(input) {
    const { taskStore } = await import("../tasks/task-session.js");
    const args = fields(input, ["status"]);
    const filter = args.status === undefined ? undefined : parseStatus(args.status);
    const tasks = await taskStore(currentAgent()).list();
    return JSON.stringify(tasks.filter((t) => !filter || t.status === filter)
      .map(({ id, title, status, blocks, blockedBy, assignee }) => ({ id, title, status, blocks, blockedBy, assignee })));
  },
});

export const taskGetTool = buildTool({
  name: "task_get",
  isReadOnly: true,
  isDeferredTool: true,
  schema: {
    description: "Get a persistent task including its full description and dependencies.",
    input_schema: { type: "object", additionalProperties: false, properties: { id: text }, required: ["id"] },
  },
  async call(input) {
    const id = taskId(fields(input, ["id"]).id);
    const { taskStore } = await import("../tasks/task-session.js");
    return JSON.stringify(getTask(await taskStore(currentAgent()).list(), id));
  },
});
