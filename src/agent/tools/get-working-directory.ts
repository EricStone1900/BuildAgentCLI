import { buildTool } from "../tool.js";

export const getWorkingDirectory = buildTool({
  name: "get_working_directory",
  isReadOnly: true,
  isConcurrencySafe: true,
  schema: {
    description: "Get the absolute path of the CLI's current working directory.",
    input_schema: { type: "object", properties: {}, additionalProperties: false },
  },
  async call(input, { cwd }) {
    if (!input || typeof input !== "object" || Array.isArray(input) || Object.keys(input).length > 0) {
      throw new Error("get_working_directory 的参数必须是空对象 {}。");
    }
    return cwd;
  },
});
