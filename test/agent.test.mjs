import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const cli = fileURLToPath(new URL("../dist/cli.mjs", import.meta.url));
const cwd = realpathSync(fileURLToPath(new URL(".", import.meta.url)));
const mock = new URL("./mock-deepseek.mjs", import.meta.url);
const prompt = "当前工作目录是什么？";
const textBlock = (text) => ({ type: "text", text });
const answer = (text) => ({ stop_reason: "end_turn", content: [textBlock(text)] });
const toolUse = (id, name = "get_working_directory", input = {}) => ({ type: "tool_use", id, name, input });

function runCLI(responses, args = ["agent", prompt]) {
  const result = spawnSync(process.execPath, ["--import", mock.href, cli, ...args], {
    cwd,
    encoding: "utf8",
    env: { ...process.env, DS_API_KEY: "test-key", MOCK_DEEPSEEK_RESPONSES: JSON.stringify(responses) },
    timeout: 10_000,
  });
  assert.ifError(result.error);
  const requestPrefix = "[mock request] ";
  const lines = result.stderr.split("\n");
  const requests = lines.filter((line) => line.startsWith(requestPrefix))
    .map((line) => JSON.parse(line.slice(requestPrefix.length)));
  const stderr = lines.filter((line) => !line.startsWith(requestPrefix)).join("\n");
  return { status: result.status, stdout: result.stdout, stderr, requests };
}

test("agent can finish in one request", () => {
  const result = runCLI([answer("你好")]);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, "你好\n");
  assert.equal(result.requests.length, 1);
});

test("agent sends the full assistant turn and ordered tool results back to the model", () => {
  const content = [textBlock("我来检查。"), toolUse("call_1"), toolUse("call_2")];
  const result = runCLI([
    { stop_reason: "tool_use", content },
    { stop_reason: "tool_use", content: [toolUse("call_3")] },
    answer(cwd),
  ], ["agent", "--model", "test-model", "--system", "test-system", prompt]);

  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, `${cwd}\n`);
  assert.match(result.stderr, /输入 24 tokens \| 输出 6 tokens \| 停止原因 end_turn/);
  assert.equal(result.requests.length, 3);
  const initial = { role: "user", content: prompt };
  assert.deepEqual(result.requests[0].messages, [initial]);
  for (const request of result.requests) {
    assert.equal(request.model, "test-model");
    assert.equal(request.system, "test-system");
    assert.deepEqual(request.tools.map(({ name }) => name), ["get_working_directory"]);
  }
  const firstResults = [initial, { role: "assistant", content }, {
    role: "user",
    content: ["call_1", "call_2"].map((id) => ({ type: "tool_result", tool_use_id: id, content: cwd })),
  }];
  assert.deepEqual(result.requests[1].messages, firstResults);
  assert.deepEqual(result.requests[2].messages, [
    ...firstResults,
    { role: "assistant", content: [toolUse("call_3")] },
    { role: "user", content: [{ type: "tool_result", tool_use_id: "call_3", content: cwd }] },
  ]);
});

test("agent reports unknown tools and invalid inputs as tool results", () => {
  const result = runCLI([
    {
      stop_reason: "tool_use",
      content: [toolUse("unknown", "missing_tool"), toolUse("invalid", "get_working_directory", { path: "/" })],
    },
    answer("已收到工具错误。"),
  ]);

  assert.equal(result.status, 0, result.stderr);
  const results = result.requests[1].messages.at(-1).content;
  assert.deepEqual(results, [
    { type: "tool_result", tool_use_id: "unknown", content: "未知工具：missing_tool。", is_error: true },
    { type: "tool_result", tool_use_id: "invalid", content: "get_working_directory 的参数必须是空对象。", is_error: true },
  ]);
});

test("agent stops after ten requests and can still accept a final answer on request ten", () => {
  const calls = Array.from({ length: 10 }, (_, index) => ({
    stop_reason: "tool_use",
    content: [toolUse(`call_${index}`)],
  }));
  const limited = runCLI(calls);
  assert.equal(limited.requests.length, 10);
  assert.equal(limited.stdout, "");
  assert.equal(limited.status, 1);
  assert.match(limited.stderr, /10 轮模型请求上限/);

  const completed = runCLI([...calls.slice(0, 9), answer("完成")]);
  assert.equal(completed.requests.length, 10);
  assert.equal(completed.status, 0, completed.stderr);
  assert.equal(completed.stdout, "完成\n");
});

test("agent exits on truncation, an invalid tool response, or an API error", () => {
  for (const [response, expectedError] of [
    [{ stop_reason: "max_tokens", content: [toolUse("call_1")] }, /token 限制/],
    [{ stop_reason: "tool_use", content: [] }, /未返回工具调用内容/],
    ["error", /HTTP 500/],
  ]) {
    const result = runCLI([response]);
    assert.equal(result.status, 1);
    assert.equal(result.requests.length, 1);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, expectedError);
  }
});

test("agent cancels the request on SIGINT and exits with status 130", () => {
  const result = runCLI(["interrupt"]);
  assert.equal(result.status, 130, result.stderr);
  assert.equal(result.requests.length, 1);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /Agent 已中断/);
});

test("ask continues to send a single request without tools", () => {
  const result = runCLI([answer("你好")], ["ask", prompt]);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, "你好\n");
  assert.equal(result.requests.length, 1);
  assert.equal(result.requests[0].tools, undefined);
});
