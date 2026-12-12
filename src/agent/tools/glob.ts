import { posix } from "node:path";
import { buildTool } from "../tool.js";
import { SearchResults, resolveSearchPath, searchInput, searchRelativePath, walkSearchFiles } from "./search-files.js";

export const glob = buildTool({
  name: "glob",
  isReadOnly: true,
  isConcurrencySafe: true,
  schema: {
    description: "Find files by glob pattern, such as **/*.ts. Returns workspace-relative paths.",
    input_schema: {
      type: "object",
      properties: {
        pattern: { type: "string", description: "Glob pattern relative to the search directory" },
        path: { type: "string", description: "Workspace-relative directory; defaults to the working directory" },
      },
      required: ["pattern"],
      additionalProperties: false,
    },
  },
  async call(input, context) {
    const { pattern, path } = searchInput(input);
    const { root, target, isDirectory } = await resolveSearchPath(path, context);
    if (!isDirectory) throw new Error("glob 的 path 必须是目录。");
    const results = new SearchResults(200);
    for await (const file of walkSearchFiles(target, context.abortSignal)) {
      if (posix.matchesGlob(searchRelativePath(target, file), pattern) && !results.add(searchRelativePath(root, file))) break;
    }
    return results.format("个文件", "没有匹配的文件。");
  },
});
