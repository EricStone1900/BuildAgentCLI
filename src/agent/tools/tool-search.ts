import { buildTool } from "../tool.js";
import { fields, nonempty } from "./input.js";

export const toolSearchTool = buildTool({
  name: "tool_search",
  isReadOnly: true,
  schema: {
    description: "Discover deferred tools by keyword or select:name. Use select:skill for specialized instructions. Matches become callable next turn.",
    input_schema: {
      type: "object", required: ["query"], additionalProperties: false,
      properties: { query: { type: "string" } },
    },
  },
  async call(input, context) {
    const query = nonempty(fields(input, ["query"]).query, "query");
    const matches = context.discover?.(query) ?? [];
    return matches.map((tool) => `${tool.name} · ${tool.schema.description}`).join("\n") || "没有匹配的延迟工具。";
  },
});
