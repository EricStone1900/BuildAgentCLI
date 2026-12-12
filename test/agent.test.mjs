import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { messageEvents } from "./fixtures/sse.mjs";

const cli = fileURLToPath(new URL("../dist/cli.mjs", import.meta.url));
const cwd = realpathSync(fileURLToPath(new URL(".", import.meta.url)));
const mock = new URL("./fixtures/mock-deepseek.mjs", import.meta.url);
const prompt = "当前工作目录是什么？";
const textBlock = (text) => ({ type: "text", text });
const answer = (text) => ({ stop_reason: "end_turn", content: [textBlock(text)] });
const toolUse = (id, name = "get_working_directory", input = {}) => ({ type: "tool_use", id, name, input });

function streamedAnswer() {
  return messageEvents({
    ...answer("你好"),
    id: "msg_stream",
    type: "message",
    role: "assistant",
    usage: { input_tokens: 5, cache_read_input_tokens: 3, output_tokens: 7 },
  });
}

test("Agent streams text blocks and settles cumulative usage once", () => {
  const [start, block, delta, stop, usage, done] = streamedAnswer();
  const result = runCLI([{ events: [
    start, block, { ...delta, delta: { type: "text_delta", text: "你" } },
    { ...delta, delta: { type: "text_delta", text: "好" } }, stop,
    { ...usage, usage: { output_tokens: 3 } },
    { ...block, index: 1, content_block: { type: "text", text: "世界" } },
    { ...stop, index: 1 }, usage, done,
  ] }], ["agent"], {}, "开始\n/cost\nexit\n");
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.requests[0].stream, true);
  assert.equal(result.stdout, "你好\n世界\n");
  assert.match(result.stderr, /已返回用量的 API 请求 1 次/);
  assert.match(result.stderr, /会话累计 · 输入 8 tokens \| 输出 7 tokens/);
});

test("a stream without message_stop falls back once and retains reported usage", () => {
  const result = runCLI([{ events: streamedAnswer().slice(0, -1) }, answer("继续")],
    ["agent"], {}, "开始\n/cost\nexit\n");
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, "继续\n");
  assert.equal(result.requests.length, 2);
  assert.deepEqual(result.requests[1].messages, result.requests[0].messages);
  assert.ok(!result.requests[1].stream);
  assert.deepEqual(result.requests[1].thinking, result.requests[0].thinking);
  assert.match(result.stderr, /流式响应提前结束/);
  assert.match(result.stderr, /会话累计 · 输入 16 tokens \| 输出 9 tokens/);
});

test("a terminal SSE error can update usage without finalizing the response", () => {
  const events = streamedAnswer().slice(0, -2);
  events.push({
    type: "error",
    error: { type: "api_error", message: "generation failed" },
    usage: { output_tokens: 4 },
  });
  const result = runCLI([{ events }, { status: 401 }]);
  assert.equal(result.status, 1, result.stderr);
  assert.equal(result.stdout, "");
  assert.equal(result.requests.length, 2);
  assert.match(result.stderr, /会话累计 · 输入 8 tokens \| 输出 4 tokens/);
});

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
    const listed = [...result.stderr.matchAll(/^([a-z_]+) \[(只读|可写)\] \[(并行|串行)\] (.+)$/gm)];
    assert.match(result.stderr, new RegExp(`可用工具 · ${readOnly ? 6 : 10} 个`));
    assert.deepEqual(
      listed.map(([, name, , , description]) => ({ name, description })),
      result.requests[0].tools.map(({ name, description }) => ({ name, description })),
    );
    assert.equal(listed.filter(([, , access]) => access === "可写").length, readOnly ? 0 : 4);
    assert.deepEqual(listed.filter(([, , , mode]) => mode === "并行").map(([, name]) => name),
      ["get_working_directory", "glob", "grep", "read_file"]);
  }
});

test("Bash failure cancels queued writes, pairs every ID, and allows a new tool round", (t) => {
  const workdir = realpathSync(mkdtempSync(join(tmpdir(), "jackcli-sibling-abort-")));
  t.after(() => rmSync(workdir, { recursive: true, force: true }));
  const calls = [
    toolUse("before"),
    toolUse("failed", "bash", { command: "exit 7" }),
    toolUse("write", "file_write", { path: "cancelled.txt", content: "unexpected" }),
    toolUse("after"),
  ];
  const result = runCLI([
    { stop_reason: "tool_use", content: calls },
    { stop_reason: "tool_use", content: [toolUse("next")] },
    answer("完成"),
  ], ["agent", prompt], {}, undefined, workdir);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.requests.length, 3);
  assert.equal(result.stdout, "完成\n");
  const results = result.requests[1].messages.at(-1).content;
  assert.deepEqual(results.map(({ tool_use_id, is_error }) => [tool_use_id, is_error]), [
    ["before", undefined], ["failed", true], ["write", true], ["after", true],
  ]);
  assert.equal(results[0].content, workdir);
  assert.match(results[1].content, /exit code: 7/);
  assert.match(results[2].content, /已取消.*同轮 Bash/);
  assert.equal(results[3].content, results[2].content);
  assert.match(result.stderr, /已取消剩余 2 个工具/);
  assert.deepEqual(readdirSync(workdir), []);
  assert.deepEqual(result.requests[2].messages.at(-1).content, [
    { type: "tool_result", tool_use_id: "next", content: workdir },
  ]);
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
    assert.deepEqual(request.tools.map(({ name }) => name), ["get_working_directory", "glob", "grep", "read_file", "todo_write", "tool_search"]);
  }
  const [write, shell, read] = result.requests[1].messages.at(-1).content;
  assert.deepEqual([write, shell].map(({ tool_use_id, is_error }) => [tool_use_id, is_error]), [
    ["write", true], ["shell", true],
  ]);
  assert.deepEqual(read, { type: "tool_result", tool_use_id: "cwd", content: workdir });
  assert.deepEqual(readdirSync(workdir), []);
});

test("default Agent system prompt tracks API tools and remains identical through a retry", (t) => {
  const workdir = realpathSync(mkdtempSync(join(tmpdir(), "jackcli-prompt-")));
  t.after(() => rmSync(workdir, { recursive: true, force: true }));
  const env = { MOCK_CONFIG_HOME: workdir, JACKCLI_SYSTEM_PROMPT: undefined, S17_SECRET: "never-send-this-value" };

  for (const flags of [[], ["--read-only"]]) {
    const result = runCLI([
      { stop_reason: "tool_use", content: [toolUse("cwd")] },
      { status: 503, headers: { "retry-after": "0" } },
      answer("完成"),
    ], ["agent", ...flags, prompt], env, undefined, workdir);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.requests.length, 3);
    const first = result.requests[0];
    const [prefix, suffix] = first.system;
    assert.equal(first.system.length, 2);
    assert.equal(prefix.type, "text");
    assert.equal(suffix.type, "text");
    assert.deepEqual(prefix.cache_control, { type: "ephemeral" });
    assert.equal(Object.hasOwn(suffix, "cache_control"), false);
    assert.match(prefix.text, /## Identity[\s\S]*## Response style/);
    assert.match(suffix.text, /^## Environment/);
    const listed = [...prefix.text.matchAll(/^- ([a-z_]+) \[(?:read-only|writable)\]: (.+)$/gm)];
    assert.deepEqual(listed.map(([, name, description]) => ({ name, description })),
      first.tools.map(({ name, description }) => ({ name, description })));
    assert.ok(suffix.text.includes(`- Working directory: ${JSON.stringify(workdir)}`));
    const text = first.system.map((block) => block.text).join("\n\n");
    assert.doesNotMatch(text, /never-send-this-value|test-key|__DYNAMIC_BOUNDARY__/);
    if (flags.length) assert.doesNotMatch(text, /\bbash\b|file_write|file_edit/);
    for (const request of result.requests) {
      assert.deepEqual(request.system, first.system);
      assert.deepEqual(request.tools, first.tools);
      assert.ok(request.messages.every(({ role }) => role === "user" || role === "assistant"));
    }
  }

  const empty = runCLI([answer("完成")], ["agent", "--system", "", prompt], env, undefined, workdir);
  assert.equal(empty.status, 0, empty.stderr);
  assert.equal(empty.requests[0].system, "");
});

test("Agent commands are local and rule changes take effect on the next task", (t) => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "jackcli-s18-")));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const cwd = join(base, "test");
  mkdirSync(cwd);
  mkdirSync(join(base, ".jackcli"));
  writeFileSync(join(base, "package.json"), "{}");
  writeFileSync(join(base, "RULES.md"), "fixture project rule");
  writeFileSync(join(base, ".jackcli", "RULES.md"), "fixture global rule");
  const env = { MOCK_CONFIG_HOME: base, JACKCLI_SYSTEM_PROMPT: undefined };

  const readOnly = runCLI([], ["agent", "--read-only"], env, "/init\n/rules\nexit\n", cwd);
  assert.equal(readOnly.status, 0, readOnly.stderr);
  assert.equal(readOnly.requests.length, 0);
  assert.match(readOnly.stderr, /只读模式下无法创建[\s\S]*已加载 2 个文件/);
  assert.deepEqual(readdirSync(cwd), []);

  const result = runCLI([
    { stop_reason: "tool_use", content: [
      toolUse("write", "file_write", { path: "RULES.md", content: "fixture updated local rule" }),
    ] },
    answer("first"),
    answer("second"),
  ], ["agent"], env, "/init\n/init\n/rules\n/prompt\n/prompt full\nfirst\nsecond\nexit\n", cwd);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stderr, /已创建规则文件[\s\S]*RULES.md 已存在[\s\S]*已加载 3 个文件/);
  assert.match(result.stderr, /Global · .*\.jackcli\/RULES.md[\s\S]*Project · .*\/RULES.md[\s\S]*Local · .*test\/RULES.md/);
  assert.match(result.stderr, /rules · \d+ 字符 · 动态[\s\S]*缓存标记 · ephemeral[\s\S]*__DYNAMIC_BOUNDARY__[\s\S]*## Project Rules[\s\S]*### Local Rules/);
  assert.equal(result.requests.length, 3);
  assert.deepEqual(result.requests[0].messages, [{ role: "user", content: "first" }]);
  assert.match(result.requests[0].system[1].text, /Local takes precedence over Project[\s\S]*fixture global rule[\s\S]*fixture project rule[\s\S]*### Local Rules[\s\S]*## 项目简介/);
  assert.deepEqual(result.requests[1].system, result.requests[0].system);
  assert.deepEqual(result.requests[2].system[0], result.requests[0].system[0]);
  assert.match(result.requests[2].system[1].text, /fixture updated local rule/);
  assert.doesNotMatch(result.requests[2].system[1].text, /## 项目简介/);

  const custom = runCLI([answer("done")], ["agent", "--system", "custom"], env, "/rules\nask\nexit\n", cwd);
  assert.equal(custom.status, 0, custom.stderr);
  assert.match(custom.stderr, /自定义系统提示词已启用/);
  assert.deepEqual(custom.requests.map(({ system }) => system), ["custom"]);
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
    assert.deepEqual(request.tools.map(({ name }) => name), ["agent", "bash", "file_edit", "file_write", "get_working_directory", "glob", "grep", "read_file", "todo_write", "tool_search"]);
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

test("agent keeps every tool result when multiple outputs fit the new budget", (t) => {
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
  assert.equal(content[1].content, output);
  assert.equal(content[2].content, output);
  assert.match(content[3].content, /未知工具/);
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

test("Agent preserves thinking and signatures across a tool turn and supports --no-thinking", () => {
  const thinking = { type: "thinking", thinking: "模拟思考文本", signature: "mock-signature" };
  const content = [thinking, toolUse("cwd")];
  const result = runCLI([{ content, stop_reason: "tool_use" }, answer("完成")]);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.requests[0].thinking.type, "enabled");
  assert.equal(result.requests[0].max_tokens, 16384);
  assert.deepEqual(result.requests[1].messages[1].content, content);
  assert.equal(result.stdout, "完成\n");
  assert.doesNotMatch(result.stderr, /模拟思考文本|mock-signature/);
  const disabled = runCLI([answer("完成")], ["agent", "--no-thinking", prompt]);
  assert.equal(disabled.requests[0].thinking.type, "disabled");
  assert.equal(disabled.requests[0].max_tokens, 1024);
});

test("malformed tool JSON triggers one fallback and executes only the confirmed tool", () => {
  const events = messageEvents({
    ...answer(""), role: "assistant", usage: { input_tokens: 2, output_tokens: 3 },
    content: [toolUse("discarded")], stop_reason: "tool_use",
  });
  events.splice(2, 2, { type: "content_block_delta", index: 0,
    delta: { type: "input_json_delta", partial_json: '{"path":"unfinished' } });
  const result = runCLI([{ events }, { stop_reason: "tool_use", content: [toolUse("confirmed")] }, answer("成功")]);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(result.requests.map((r) => Boolean(r.stream)), [true, false, true]);
  assert.equal(result.stdout, "成功\n");
  assert.doesNotMatch(result.stderr, /discarded/);
  assert.equal(result.requests[2].messages.at(-1).content[0].tool_use_id, "confirmed");
  assert.match(result.stderr, /会话累计 · 输入 18 tokens \| 输出 7 tokens/);
});

test("auto compact preserves the active prompt, bills the summary and exposes local state", () => {
  const result = runCLI([answer("旧回复".repeat(3000)), answer("已检查文件"), answer("完成")],
    ["agent", "--max-turns", "1"], { JACKCLI_CONTEXT_WINDOW_TOKENS: "34000" },
    "/context\n旧任务\n继续\n/context\n/history\n/cost\nexit\n");
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.requests.length, 3);
  const [, summary, main] = result.requests;
  assert.equal(summary.tools, undefined);
  assert.equal(summary.thinking.type, "disabled");
  assert.equal(summary.max_tokens, 8192);
  assert.equal(summary.stream, undefined);
  assert.match(summary.messages[0].content, /旧回复/);
  assert.match(main.messages[0].content, /已检查文件/);
  assert.deepEqual(main.messages.at(-1), { role: "user", content: "继续" });
  assert.match(result.stderr, /compact_boundary/);
  assert.match(result.stderr, /摘要压缩 1 次/);
  assert.match(result.stderr, /已返回用量的 API 请求 3 次/);
  assert.doesNotMatch(result.stdout, /已检查文件/);
});

for (const [name, failure] of [
  ["HTTP", { status: 400, message: "prompt is too long" }],
  ["SSE", { events: [{ type: "error", error: { type: "invalid_request_error", message: "prompt_too_long" } }] }],
]) {
  test(`${name} prompt overflow retries only the model and preserves tool pairs`, () => {
    const result = runCLI([
      answer("旧回答".repeat(300)), { stop_reason: "tool_use", content: [toolUse("a")] },
      failure, answer("摘要"), answer("成功"),
    ], ["agent", "--max-turns", "2"], {}, "旧任务\n新任务\nexit\n");
    assert.equal(result.requests.length, 5, result.stderr);
    assert.match(result.stdout, /成功/);
    assert.match(result.stderr, /响应式压缩/);
    assert.equal(result.stderr.match(/工具调用 ›/g).length, 1);
    const messages = result.requests.at(-1).messages;
    assert.match(messages[0].content, /摘要/);
    assert.equal(messages.at(-3).content, "新任务");
    assert.equal(messages.at(-2).content[0].id, "a");
    assert.equal(messages.at(-1).content[0].tool_use_id, "a");
  });
}

test("repeated overflow stops after one replay and rolls back the compacted working history", () => {
  const failure = { status: 400, message: "context_length_exceeded" };
  const result = runCLI([answer("旧回答".repeat(300)), failure, answer("摘要"), failure, answer("恢复")],
    ["agent"], {}, "旧任务\n新任务\n/history\n恢复\nexit\n");
  assert.equal(result.requests.length, 5);
  assert.match(result.stderr, /消息历史 · 2 条/);
  assert.deepEqual(result.requests.at(-1).messages.map((m) => m.content).filter((x) => typeof x === "string"),
    ["旧任务", "恢复"]);
});

test("overflow on the first tool group can persist its result without a second tool execution", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "jackcli-emergency-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "source.txt");
  writeFileSync(path, "y".repeat(12000));
  const result = runCLI([
    { stop_reason: "tool_use", content: [toolUse("r", "read_file", { path })] },
    { status: 400, message: "prompt is too long" }, answer("成功"),
  ], ["agent", "--read-only", prompt], { MOCK_CONFIG_HOME: dir });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.requests.length, 3);
  assert.equal(result.requests[1].messages.at(-1).content[0].content.length, 12000);
  assert.match(result.requests[2].messages.at(-1).content[0].content, /persisted_tool_result/);
  assert.equal(result.stderr.match(/工具调用 ›/g).length, 1);
  assert.equal(result.stdout, "成功\n");
});

test("a rejected summary retries with less history and then resumes the main request", () => {
  const result = runCLI([answer("历史".repeat(3000)), { status: 400, message: "prompt_too_long" },
    answer("摘要"), answer("完成")], ["agent"], { JACKCLI_CONTEXT_WINDOW_TOKENS: "34000" },
    "过去的目标\n继续\nexit\n");
  const [, first, second, main] = result.requests;
  assert.ok(first.messages[0].content.length > second.messages[0].content.length);
  assert.match(second.messages[0].content, /过去的目标/);
  assert.match(main.messages[0].content, /摘要/);
});

test("subagent runs the full loop with isolated messages and restricted tools", () => {
  const result = runCLI([
    { stop_reason: "tool_use", content: [toolUse("a", "agent", { task: "inspect", readOnly: true })] },
    { stop_reason: "tool_use", content: [toolUse("b"), toolUse("c", "bash", { command: "echo bad" })] },
    answer("child result"), answer("parent result"),
  ]);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, "parent result\n");
  const [, child, follow, parent] = result.requests;
  assert.deepEqual(child.messages, [{ role: "user", content: "inspect" }]);
  assert.ok(!child.tools.some((tool) => ["agent", "bash", "file_edit"].includes(tool.name)));
  assert.equal(follow.messages.at(-1).content[0].content, cwd);
  assert.equal(follow.messages.at(-1).content[1].is_error, true);
  assert.equal(parent.messages.at(-1).content[0].content, "child result");
  assert.equal(parent.messages.length, 3);
});

test("deferred skills activate next turn and inject knowledge only in tool results", (t) => {
  const root = mkdtempSync(join(tmpdir(), "skill-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(join(root, "SKILL.md"), "---\nname: test\n---\n# Hidden knowledge\nsecret sentence");
  const load = toolUse("load", "skill", { name: "test" });
  const result = runCLI([
    { stop_reason: "tool_use", content: [toolUse("search", "tool_search", { query: "select:skill" }), load] },
    { stop_reason: "tool_use", content: [load] },
    answer("ok"),
  ], ["agent", "--read-only", "read skill"], {}, undefined, root);
  assert.equal(result.status, 0, result.stderr);
  const [first, second, third] = result.requests;
  assert.ok(!first.tools.some((tool) => tool.name === "skill"));
  assert.equal(second.messages.at(-1).content[1].is_error, true);
  assert.ok(second.tools.some((tool) => tool.name === "skill"));
  assert.match(third.messages.at(-1).content[0].content, /secret sentence/);
  for (const request of result.requests) assert.doesNotMatch(JSON.stringify(request.system), /secret sentence/);
});

test("task mode persists a graph, recovers across sessions and hides writes under read-only", (t) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "jackcli-task-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const request = (...content) => ({ stop_reason: "tool_use", content });
  const create = (n, blockedBy) => toolUse("c" + n, "task_create", { title: "T" + n, description: "D", blockedBy });
  const first = runCLI([
    request(create(1, []), create(2, ["1"])),
    request(toolUse("blocked", "task_update", { id: "2", status: "in_progress" })),
    answer("ok"),
  ], ["agent", "--task-mode", "task", "plan"], { JACKCLI_TASK_MODE: "todo" }, undefined, root);
  assert.equal(first.status, 0, first.stderr);
  assert.ok(!first.requests[0].tools.some((tool) => tool.name === "todo_write"));
  assert.match(first.requests[2].messages.at(-1).content[0].content, /阻塞/);
  const second = runCLI([
    request(toolUse("list", "task_list"), toolUse("discover", "tool_search", { query: "select:task_get" })),
    request(toolUse("get", "task_get", { id: "2" }), create(3, [])),
    answer("done"),
  ], ["agent", "--read-only", "inspect"], { JACKCLI_TASK_MODE: "task" }, undefined, root);
  assert.equal(second.status, 0, second.stderr);
  assert.deepEqual(JSON.parse(second.requests[1].messages.at(-1).content[0].content)[0].blocks, ["2"]);
  const results = second.requests[2].messages.at(-1).content;
  assert.deepEqual(JSON.parse(results[0].content).blockedBy, ["1"]);
  assert.equal(results[1].is_error, true);
  const third = runCLI([request(create(3, [])), answer("ok")],
    ["agent", "--task-mode", "task", "continue"], {}, undefined, root);
  assert.equal(third.status, 0, third.stderr);
  assert.equal(JSON.parse(third.requests[1].messages.at(-1).content[0].content).id, "3");
});

test("fork skill respects parent read-only and returns only its final answer", (t) => {
  const root = mkdtempSync(join(tmpdir(), "jackcli-fork-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, ".skills", "review"), { recursive: true });
  writeFileSync(join(root, ".skills", "review", "SKILL.md"), "---\nmode: fork\n---\n# Review\nReview this code.");
  const result = runCLI([
    { stop_reason: "tool_use", content: [toolUse("s", "tool_search", { query: "skill" })] },
    { stop_reason: "tool_use", content: [toolUse("f", "skill", { name: "review" })] },
    answer("reviewed"), answer("done"),
  ], ["agent", "--read-only", "use skill"], {}, undefined, root);
  assert.equal(result.status, 0, result.stderr);
  const [, , child, parent] = result.requests;
  assert.match(child.messages[0].content, /Review this code/);
  assert.ok(!child.tools.some((t) => ["bash", "agent", "file_write"].includes(t.name)));
  assert.doesNotMatch(JSON.stringify(parent.messages), /Review this code/);
  assert.equal(parent.messages.at(-1).content[0].content, "reviewed");
});

test("plain todo progress never mixes with the final response", () => {
  const update = (id, todos, merge) => ({
    stop_reason: "tool_use", content: [toolUse(id, "todo_write", { todos, merge })],
  });
  const result = runCLI([
    update("plan", [{ id: "a", content: "inspect code", status: "in_progress" }], false),
    update("done", [{ id: "a", status: "completed" }], true),
    answer("ok"),
  ], ["agent", "--read-only", "plan"]);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, "ok\n");
  assert.match(result.stderr, /任务 0\/1\n◉ inspect code/);
  assert.match(result.stderr, /清单已清空/);
});
