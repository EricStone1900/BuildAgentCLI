import { createBashTool, type BashSettings } from "./tools/bash.js";
import { getWorkingDirectory } from "./tools/get-working-directory.js";
import { readFile } from "./tools/read-file.js";

export function createDefaultTools(settings: BashSettings) {
  return [getWorkingDirectory, readFile, createBashTool(settings)];
}
