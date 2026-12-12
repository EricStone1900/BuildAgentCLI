import { buildTool } from "../tool.js";
import { currentAgent } from "../runtime/agent-context.js";
import { statuses } from "../todo/todo-store.js";
import { fields, flag } from "./input.js";

export const todoWriteTool = buildTool({
  name: "todo_write",
  isReadOnly: true,
  schema: {
    description: "Plan work in memory. Replace the list or merge changes by id. Provide content for new items. Only one in_progress at a time.",
    input_schema: {
      type: "object", additionalProperties: false, required: ["todos"],
      properties: {
        merge: { type: "boolean", default: false },
        todos: {
          type: "array", minItems: 1,
          items: {
            type: "object", additionalProperties: false, required: ["id", "status"],
            properties: { id: { type: "string" }, content: { type: "string" }, status: { enum: statuses } },
          },
        },
      },
    },
  },
  async call(input) {
    const { todos, merge } = fields(input, ["todos", "merge"]);
    const { agentId, session, depth } = currentAgent();
    const items = session.todos.update(agentId, todos, flag(merge));
    const done = "所有任务已完成，清单已清空。";
    if (!depth) session.publish({ items }, items.length ? undefined : done);
    return items.length ? JSON.stringify(items) : done;
  },
});
