import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const cli = fileURLToPath(new URL("../dist/cli.mjs", import.meta.url));
const cwd = realpathSync(fileURLToPath(new URL(".", import.meta.url)));
const mock = new URL("./fixtures/mock-deepseek.mjs", import.meta.url);
const prompt = "当前工作目录是什么？";
const textBlock = (text) => ({ type: "text", text });
const answer = (text) => ({ stop_reason: "end_turn", content: [textBlock(text)] });
const toolUse = (id, name = "get_working_directory", input = {}) => ({ type: "tool_use", id, name, input });

function runCLI(responses, args = ["agent", prompt], mockEnv = {}, input, workdir = cwd) {
  const result = spawnSync(process.execPath, ["--import", mock.href, cli, ...args], {
    cwd: workdir,
    encoding: "utf8",
    input,
    env: { ...process.env, DS_API_KEY: "test-key", MOCK_DEEPSEEK_RESPONSES: JSON.stringify(responses), ...mockEnv },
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

test("interactive /tools lists the tools advertised to the model in each mode", () => {
  for (const flags of [[], ["--read-only"]]) {
    const readOnly = flags.length > 0;
    const result = runCLI([answer("完成")], ["agent", ...flags], {}, "/tools\n检查\nexit\n");
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.requests.length, 1);
    assert.deepEqual(result.requests[0].messages, [{ role: "user", content: "检查" }]);
    const listed = [...result.stderr.matchAll(/^([a-z_]+) \[(只读|可写)\] (.+)$/gm)];
    assert.match(result.stderr, new RegExp(`可用工具 · ${readOnly ? 4 : 7} 个`));
    assert.deepEqual(
      listed.map(([, name, , description]) => ({ name, description })),
      result.requests[0].tools.map(({ name, description }) => ({ name, description })),
    );
    assert.equal(listed.filter(([, , access]) => access === "可写").length, readOnly ? 0 : 3);
  }
});

test("one-shot read-only agent rejects write and Bash requests before they reach the tools", (t) => {
  const workdir = realpathSync(mkdtempSync(join(tmpdir(), "jackcli-read-only-")));
  t.after(() => rmSync(workdir, { recursive: true, force: true }));
  const calls = [
    toolUse("write", "file_write", { path: "write.txt", content: "text" }),
    toolUse("shell", "bash", { command: "printf text > shell.txt" }),
    toolUse("cwd"),
  ];
  const result = runCLI([{ stop_reason: "tool_use", content: calls }, answer("完成")],
    ["agent", "--read-only", prompt], {}, undefined, workdir);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.requests.length, 2);
  for (const request of result.requests) {
    assert.deepEqual(request.tools.map(({ name }) => name), ["get_working_directory", "read_file", "glob", "grep"]);
  }
  const [write, shell, read] = result.requests[1].messages.at(-1).content;
  assert.deepEqual([write, shell].map(({ tool_use_id, is_error }) => [tool_use_id, is_error]), [
    ["write", true], ["shell", true],
  ]);
  assert.deepEqual(read, { type: "tool_result", tool_use_id: "cwd", content: workdir });
  assert.deepEqual(readdirSync(workdir), []);
});

test("chat /history reports text sizes without sending the command to the model", () => {
  const result = runCLI([answer("你好")], ["chat"], {}, "/history\n问\n/history\nexit\n");
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, "你好\n");
  assert.deepEqual(result.requests.map((request) => request.messages), [[{ role: "user", content: "问" }]]);
  assert.match(result.stderr, /\[消息历史 · 0 条\]/);
  assert.match(result.stderr, /\[消息历史 · 2 条\]\n1\. role=user content=string size=3 B\n2\. role=assistant content=string size=6 B/);
});

test("interactive agent /history reports each content block type and its message size", () => {
  const content = [textBlock("检查"), toolUse("cwd")];
  const final = answer("完成");
  const result = runCLI([{ stop_reason: "tool_use", content }, final], ["agent"], {}, "问\n/history\nexit\n");
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, "完成\n");
  assert.equal(result.requests.length, 2);
  const toolResults = result.requests[1].messages[2].content;
  const jsonSize = (blocks) => Buffer.byteLength(JSON.stringify(blocks));
  assert.ok(result.stderr.includes([
    "[消息历史 · 4 条]",
    "1. role=user content=string size=3 B",
    `2. role=assistant content=array[text, tool_use] size=${jsonSize(content)} B`,
    `3. role=user content=array[tool_result] size=${jsonSize(toolResults)} B`,
    `4. role=assistant content=array[text] size=${jsonSize(final.content)} B`,
  ].join("\n")), result.stderr);
});

test("chat /cost shows cached and uncached usage and CNY estimates across prompts", () => {
  const responses = [
    { ...answer("一"), usage: { input_tokens: 900000, cache_creation_input_tokens: 100000,
      cache_read_input_tokens: 1000000, output_tokens: 1000000 } },
    { ...answer("二"), usage: { input_tokens: 1000000, output_tokens: 0 } },
  ];
  const result = runCLI(responses, ["chat", "-m", "deepseek-flash"], {}, "/cost\n一\n二\n/cost\n/cost\nexit\n");
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, "一\n二\n");
  assert.equal(result.requests.length, 2);
  assert.deepEqual(result.requests[1].messages.map(({content}) => content), ["一", "一", "二"]);
  const [, empty, populated, repeated] = result.stderr.trim().split("[会话成本]");
  assert.match(empty, /已返回用量的 API 请求 0 次/);
  assert.match(empty, /预估总费用 ¥0/);
  assert.match(empty, /会话累计 · 输入 3000000 tokens \| 输出 1000000 tokens/);
  assert.match(populated, /已返回用量的 API 请求 2 次/);
  assert.match(populated, /输入 3000000 tokens（缓存命中 1000000，未命中 2000000，命中率 33.3%）/);
  assert.match(populated, /合计 4000000 tokens/);
  assert.match(populated, /预估输入费用 ¥2\.02000000–¥4\.04000000 \| 预估输出费用 ¥4\.00000000–¥8\.00000000/);
  assert.match(populated, /预估总费用 ¥6\.02000000–¥12\.04000000/);
  assert.equal(populated.trim(), repeated.trim());
});

test("agent /cost retains truncated and tool responses across rollback and counts a retry success once", () => {
  const result = runCLI([
    { stop_reason: "tool_use", content: [toolUse("cwd")] },
    { stop_reason: "max_tokens", content: [textBlock("截断")] },
    { status: 503 }, answer("完成"),
  ], ["agent", "-m", "custom-model"], {}, "任务\n/history\n重试\n/cost\nexit\n");
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.requests.length, 4);
  assert.match(result.stderr, /消息历史 · 0 条/);
  assert.match(result.stderr, /已返回用量的 API 请求 3 次/);
  assert.match(result.stderr, /输入 24 tokens（缓存命中 9，未命中 15，命中率 37.5%）/);
  assert.match(result.stderr, /输出 6 tokens \| 合计 30 tokens/);
  assert.match(result.stderr, /预估总费用 未知（缺少模型定价）/);
});

test("ask prints the Pro session estimate to stderr", () => {
  const result = runCLI([answer("完成")], ["ask", "-m", "deepseek-v4-pro", prompt]);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, "完成\n");
  assert.match(result.stderr, /会话累计 · 输入 8 tokens \| 输出 2 tokens \| 预估费用 ¥0\.00004995–¥0\.00009990/);
});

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
  assert.match(result.stderr, /输入 24 tokens \| 输出 6 tokens \| 最后响应停止原因 end_turn/);
  assert.match(result.stderr, /消息 6 条（用户 1，助手 3，工具 2，工具结果 3 个）/);
  assert.match(result.stderr, /\[\d{2}:\d{2}:\d{2}\] 用户 › 当前工作目录是什么？/);
  assert.match(result.stderr, /助手 › 我来检查。/);
  assert.match(result.stderr, /工具调用 › get_working_directory · call_1/);
  assert.match(result.stderr, /工具结果 › call_1 · /);
  assert.equal(result.requests.length, 3);
  const initial = { role: "user", content: prompt };
  assert.deepEqual(result.requests[0].messages, [initial]);
  for (const request of result.requests) {
    assert.equal(request.model, "test-model");
    assert.equal(request.system, "test-system");
    assert.deepEqual(request.tools.map(({ name }) => name), ["get_working_directory", "read_file", "bash", "file_write", "file_edit", "glob", "grep"]);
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

test("agent runs glob and grep through the bundled CLI", () => {
  const calls = [
    toolUse("files", "glob", { path: "fixtures", pattern: "*.mjs" }),
    toolUse("matches", "grep", { path: "fixtures", include: "mjs", pattern: "^let requestCount" }),
  ];
  const result = runCLI([{ stop_reason: "tool_use", content: calls }, answer("完成")]);
  assert.equal(result.status, 0, result.stderr);
  const [files, matches] = result.requests[1].messages.at(-1).content;
  assert.equal(files.is_error, undefined, files.content);
  assert.match(files.content, /fixtures\/mock-deepseek\.mjs/);
  assert.equal(matches.is_error, undefined, matches.content);
  assert.match(matches.content, /fixtures\/mock-deepseek\.mjs:\d+: let requestCount = 0/);
});

test("read_file returns text and reports a missing file in the same tool batch", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "jackcli-read-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const file = join(directory, "hello.txt");
  const content = "你好，世界\n";
  writeFileSync(file, content);
  const missing = join(directory, "nonexistent.txt");
  const result = runCLI([
    { stop_reason: "tool_use", content: [
      toolUse("read", "read_file", { path: relative(cwd, file) }),
      toolUse("missing", "read_file", { path: missing }),
    ] },
    answer("读取完成"),
  ]);

  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.requests.length, 2);
  const [read, failed] = result.requests[1].messages.at(-1).content;
  assert.deepEqual(read, { type: "tool_result", tool_use_id: "read", content });
  assert.equal(failed.tool_use_id, "missing");
  assert.equal(failed.is_error, true);
  assert.match(failed.content, /ENOENT/);
  assert.ok(failed.content.includes(missing));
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
    { type: "tool_result", tool_use_id: "invalid", content: "get_working_directory 的参数必须是空对象 {}。", is_error: true },
  ]);
});

test("agent keeps every tool result when multiple outputs exhaust the batch budget", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "jackcli-budget-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "output.txt");
  const output = "x".repeat(6_000);
  writeFileSync(path, output);
  const calls = ["first", "second", "third"].map((id) => toolUse(id, "read_file", { path }));
  calls.push(toolUse("unknown", "missing_tool"));
  const result = runCLI([
    { stop_reason: "tool_use", content: calls },
    answer("完成"),
  ]);

  assert.equal(result.status, 0, result.stderr);
  const { role, content } = result.requests[1].messages.at(-1);
  assert.equal(role, "user");
  assert.deepEqual(content.map((block) => block.tool_use_id), calls.map((call) => call.id));
  assert.equal(content[0].content, output);
  assert.equal(content[1].content.length, 4_000);
  assert.match(content[1].content, /^x+\n\[内容已截断，原始长度 6000 字符\]$/);
  assert.equal(content[2].content, "[本轮工具输出预算已用完]");
  assert.equal(content[3].content, "[本轮工具输出预算已用完]");
  assert.equal(content[3].is_error, true);
  assert.match(result.stderr, /工具结果 › first · x{200}…\n/);
  assert.doesNotMatch(result.stderr, /x{201}/);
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
  assert.match(limited.stderr, /输入 80 tokens \| 输出 20 tokens/);
  assert.match(limited.stderr, /消息 20 条（用户 1，助手 10，工具 9，工具结果 9 个）/);

  const completed = runCLI([...calls.slice(0, 9), answer("完成")]);
  assert.equal(completed.requests.length, 10);
  assert.equal(completed.status, 0, completed.stderr);
  assert.equal(completed.stdout, "完成\n");
});

test("agent includes usage from a truncated model response in the final stats", () => {
  const result = runCLI([
    { stop_reason: "tool_use", content: [toolUse("cwd")] },
    {
      stop_reason: "max_tokens",
      content: [textBlock("尚未完成"), toolUse("truncated_call")],
      usage: { input_tokens: 10, cache_read_input_tokens: 4, cache_creation_input_tokens: 3, output_tokens: 20 },
    },
  ]);

  assert.equal(result.status, 1);
  assert.equal(result.requests.length, 2);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /输入 25 tokens \| 输出 22 tokens \| 最后响应停止原因 max_tokens/);
  assert.match(result.stderr, /消息 4 条（用户 1，助手 2，工具 1，工具结果 1 个）/);
  assert.match(result.stderr, /已达到 token 限制/);
});

test("agent exits on truncation, an invalid tool response, or an API error", () => {
  for (const [response, expectedError] of [
    [{ stop_reason: "max_tokens", content: [toolUse("call_1")] }, /token 限制/],
    [{ stop_reason: "tool_use", content: [] }, /未返回工具调用内容/],
    [{ status: 400 }, /HTTP 400/],
  ]) {
    const result = runCLI([response]);
    assert.equal(result.status, 1);
    assert.equal(result.requests.length, 1);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, expectedError);
  }
});

test("a 503 retries the same model request after a mixed tool batch", () => {
  const result = runCLI([
    { stop_reason: "tool_use", content: [toolUse("failed", "unknown"), toolUse("ok")] },
    { status: 503, headers: { "retry-after": "2" } },
    answer("完成"),
  ]);

  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, "完成\n");
  assert.equal(result.requests.length, 3);
  assert.deepEqual(result.requests[1], result.requests[2]);
  assert.deepEqual(result.requests[2].messages.at(-1).content, [
    { type: "tool_result", tool_use_id: "failed", content: "未知工具：unknown。", is_error: true },
    { type: "tool_result", tool_use_id: "ok", content: cwd },
  ]);
  assert.match(result.stderr, /\[mock delay\] 2000\b/);
  assert.match(result.stderr, /输入 16 tokens \| 输出 4 tokens/);
});

test("ask fails immediately on 401", () => {
  const result = runCLI([{ status: 401 }], ["ask", prompt]);
  assert.equal(result.status, 1);
  assert.equal(result.requests.length, 1);
  assert.match(result.stderr, /HTTP 401.*DS_API_KEY/);
  assert.doesNotMatch(result.stderr, /\[mock delay\]/);
});

test("repeated 429 responses exhaust three retries with exponential backoff", () => {
  const result = runCLI(Array.from({ length: 4 }, () => ({ status: 429 })));
  assert.equal(result.status, 1);
  assert.equal(result.requests.length, 4);
  assert.match(result.stderr, /HTTP 429.*请稍后重试/);
  const delays = [...result.stderr.matchAll(/\[mock delay\] (\d+)/g)].map((match) => Number(match[1]));
  assert.equal(delays.length, 3);
  for (const [index, delay] of delays.entries()) {
    const base = 1000 * 2 ** index;
    assert.ok(delay >= base && delay < base + 1000, result.stderr);
  }
});

test("Retry-After above the waiting limit ends the request without retrying", () => {
  const result = runCLI([{ status: 429, headers: { "retry-after": "31" } }]);
  assert.equal(result.status, 1);
  assert.equal(result.requests.length, 1);
  assert.match(result.stderr, /超过 30 秒/);
  assert.doesNotMatch(result.stderr, /\[mock delay\]/);
});

test("ask cancels during backoff and exits with status 130", () => {
  const result = runCLI([{ status: 503 }], ["ask", prompt], { MOCK_INTERRUPT_BACKOFF: "1" });
  assert.equal(result.status, 130);
  assert.equal(result.requests.length, 1);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /\[mock delay\]/);
  assert.match(result.stderr, /请求已中断/);
});

test("interactive agent accepts another prompt after retry exhaustion and drops the failed turn", () => {
  const result = runCLI([
    answer("第一轮完成"),
    { stop_reason: "tool_use", content: [toolUse("discarded")] },
    ...Array.from({ length: 4 }, () => ({ status: 503 })),
    answer("第三轮完成"),
  ], ["agent"], {}, "第一轮\n失败轮\n第三轮\nexit\n");

  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, "第一轮完成\n第三轮完成\n");
  assert.match(result.stderr, /DeepSeek 请求失败（HTTP 503）/);
  assert.deepEqual(result.requests.at(-1).messages, [
    { role: "user", content: "第一轮" },
    { role: "assistant", content: [textBlock("第一轮完成")] },
    { role: "user", content: "第三轮" },
  ]);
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
