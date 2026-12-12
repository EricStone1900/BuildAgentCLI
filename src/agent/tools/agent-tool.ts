import { currentAgent } from "../runtime/agent-context.js";
import { buildTool, type ToolContext } from "../tool.js";
import { fields, flag, nonempty } from "./input.js";

export function delegate(context: ToolContext, task: string, readOnly: boolean, background = false, taskId?: string) {
  if (!context.runChild) throw new Error("当前环境不支持子 Agent。");
  return context.runChild(task, readOnly, background, context.abortSignal, taskId);
}

export const agentTool = buildTool({
  name: "agent",
  schema: {
    description: "Delegate a self-contained task. Separate history, shared files. Background jobs default to read-only and report via task-notification. In task mode supply taskId to claim pending work. Pass only cancelAgentId to stop a job.",
    input_schema: {
      type: "object", additionalProperties: false,
      properties: {
        task: { type: "string" }, readOnly: { type: "boolean" }, runInBackground: { type: "boolean" },
        taskId: { type: "string" }, cancelAgentId: { type: "string" },
      },
    },
  },
  async call(input, context) {
    const args = fields(input, ["task", "readOnly", "runInBackground", "taskId", "cancelAgentId"]);
    if (args.cancelAgentId !== undefined) {
      fields(input, ["cancelAgentId"]);
      return currentAgent().session.background.cancel(nonempty(args.cancelAgentId, "cancelAgentId"));
    }
    const taskId = args.taskId === undefined ? undefined : nonempty(args.taskId, "taskId");
    const background = flag(args.runInBackground);
    return delegate(context, nonempty(args.task, "task"), flag(args.readOnly, background), background, taskId);
  },
});
