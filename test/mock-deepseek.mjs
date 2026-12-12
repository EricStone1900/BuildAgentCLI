const responses = JSON.parse(process.env.MOCK_DEEPSEEK_RESPONSES);
let requestCount = 0;

globalThis.fetch = async (_url, { body, signal }) => {
  const toolOutput = process.env.MOCK_TOOL_OUTPUT;
  if (toolOutput !== undefined) process.cwd = () => toolOutput;
  console.error(`[mock request] ${body}`);
  const response = responses[requestCount++];
  if (response === "interrupt") {
    return new Promise((_, reject) => {
      signal.addEventListener("abort", () => reject(signal.reason), { once: true });
      process.kill(process.pid, "SIGINT");
    });
  }

  if (response === "error" || response === undefined) {
    return Response.json({ error: { message: "Mock request failed" } }, { status: 500 });
  }

  return Response.json({
    id: `msg_${requestCount}`,
    role: "assistant",
    type: "message",
    usage: { input_tokens: 5, output_tokens: 2, cache_read_input_tokens: 3 },
    ...response,
  });
};
