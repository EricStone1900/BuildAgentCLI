import { createRequire, syncBuiltinESMExports } from "node:module";

const require = createRequire(import.meta.url);
const timers = require("node:timers/promises");
if (process.env.MOCK_CONFIG_HOME) require("node:os").homedir = () => process.env.MOCK_CONFIG_HOME;
const realDelay = timers.setTimeout;
timers.setTimeout = async (milliseconds, value, options) => {
  console.error(`[mock delay] ${milliseconds}`);
  if (process.env.MOCK_INTERRUPT_BACKOFF === "1") {
    const pending = realDelay(milliseconds, value, options);
    process.kill(process.pid, "SIGINT");
    return pending;
  }
  options?.signal?.throwIfAborted();
  return value;
};
syncBuiltinESMExports();

const responses = JSON.parse(process.env.MOCK_DEEPSEEK_RESPONSES);
let requestCount = 0;

globalThis.fetch = async (_url, { body, signal }) => {
  const toolOutput = process.env.MOCK_TOOL_OUTPUT;
  if (toolOutput !== undefined) {
    process.cwd = () => {
      if (process.env.MOCK_TRACE_TOOL === "1") console.error("[mock tool] cwd");
      return toolOutput;
    };
  }
  console.error(`[mock request] ${body}`);
  const response = responses[requestCount++];
  if (response === "interrupt") {
    return new Promise((_, reject) => {
      signal.addEventListener("abort", () => reject(signal.reason), { once: true });
      process.kill(process.pid, "SIGINT");
    });
  }

  if (response?.status || response === undefined) {
    return Response.json({ error: { message: "Mock request failed" } }, {
      status: response?.status ?? 500,
      headers: response?.headers,
    });
  }

  return Response.json({
    id: `msg_${requestCount}`,
    role: "assistant",
    type: "message",
    usage: { input_tokens: 5, output_tokens: 2, cache_read_input_tokens: 3 },
    ...response,
  });
};
