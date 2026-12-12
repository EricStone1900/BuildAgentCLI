import { ToolRegistry, type ToolRegistryOptions } from "./tool-registry.js";
import { createBashTool, type BashSettings } from "./tools/bash.js";
import { fileEdit } from "./tools/file-edit.js";
import { fileWrite } from "./tools/file-write.js";
import { getWorkingDirectory } from "./tools/get-working-directory.js";
import { glob } from "./tools/glob.js";
import { grep } from "./tools/grep.js";
import { readFile } from "./tools/read-file.js";

export function createToolRegistry(settings: BashSettings, options?: ToolRegistryOptions): ToolRegistry {
  return new ToolRegistry([getWorkingDirectory, readFile, createBashTool(settings), fileWrite, fileEdit, glob, grep], options);
}
