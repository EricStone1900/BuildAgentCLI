import { ToolRegistry, type ToolRegistryOptions } from "./tool-registry.js";
import { agentTool } from "./tools/agent-tool.js";
import { createBashTool, type BashSettings } from "./tools/bash.js";
import { fileEdit } from "./tools/file-edit.js";
import { fileWrite } from "./tools/file-write.js";
import { getWorkingDirectory } from "./tools/get-working-directory.js";
import { glob } from "./tools/glob.js";
import { grep } from "./tools/grep.js";
import { readFile } from "./tools/read-file.js";
import { skillTool } from "./tools/skill.js";
import { taskCreateTool, taskGetTool, taskListTool, taskUpdateTool } from "./tools/task.js";
import { todoWriteTool } from "./tools/todo-write.js";
import { toolSearchTool } from "./tools/tool-search.js";

export function createToolRegistry(
  settings: BashSettings & { taskMode?: "task" | "todo" },
  options?: ToolRegistryOptions,
): ToolRegistry {
  return new ToolRegistry([
    getWorkingDirectory, readFile, createBashTool(settings), fileWrite, fileEdit, glob, grep,
    ...(settings.taskMode === "task" ? [taskCreateTool, taskGetTool, taskListTool, taskUpdateTool] : [todoWriteTool]),
    agentTool, toolSearchTool, skillTool,
  ], options);
}
