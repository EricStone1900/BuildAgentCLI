import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import fsPromises from "node:fs/promises";
import { registerHooks, syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setImmediate, setTimeout as delay } from "node:timers/promises";
import { Worker } from "node:worker_threads";
import { transformSync } from "esbuild";
import { messageEvents, sse } from "./fixtures/sse.mjs";

// Source imports use the emitted .js paths. Resolve them to TypeScript in this test.
const sourceUrl = new URL("../src/", import.meta.url).href;
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.startsWith(sourceUrl) && specifier.startsWith(".") && specifier.endsWith(".js")) {
      return nextResolve(specifier.slice(0, -3) + ".ts", context);
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url.startsWith(sourceUrl) && url.endsWith(".ts")) {
      const { code } = transformSync(readFileSync(new URL(url), "utf8"), { loader: "ts" });
      return { format: "module", source: code, shortCircuit: true };
    }
    return nextLoad(url, context);
  },
});
const [{ Agent }, { ToolRegistry }, { buildTool }, { createToolRegistry }, { createDeepSeekClient }, { DEFAULT_CONFIG }] = await Promise.all([
  import("../src/agent/agent.ts"),
  import("../src/agent/tool-registry.ts"),
  import("../src/agent/tool.ts"),
  import("../src/agent/tools.ts"),
  import("../src/deepseek.ts"),
  import("../src/config.ts"),
]);
const { StreamingToolExecutor } = await import("../src/agent/tool-executor.ts");
// Keep the TypeScript resolver active for transport imports during tests.

const answer = {
  stop_reason: "end_turn",
  content: [{ type: "text", text: "完成" }],
  usage: { input_tokens: 5, output_tokens: 2 },
};
const makeCall = (name, input = {}) => ({ type: "tool_use", id: "call_1", name, input });
const schema = { description: "Test tool.", input_schema: { type: "object", properties: {} } };

test("glob matches root and nested files and scopes patterns to the requested directory", async (t) => {
  const cwd = mkdtempSync(join(tmpdir(), "jackcli-glob-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  for (const dir of ["src/deep", ".hidden", "node_modules"]) mkdirSync(join(cwd, dir), { recursive: true });
  for (const path of ["root.ts", "src/a.ts", "src/deep/b.ts", ".hidden/x.ts", "node_modules/x.ts"]) {
    writeFileSync(join(cwd, path), "data");
  }
  const registry = createToolRegistry(DEFAULT_CONFIG);
  const run = (input) => registry.execute(makeCall("glob", input), { cwd });
  const all = await run({ pattern: "**/*.ts" });
  assert.equal(all.content, "找到 3 个文件\nroot.ts\nsrc/a.ts\nsrc/deep/b.ts");
  assert.equal((await run({ path: "src", pattern: "?.ts" })).content, "找到 1 个文件\nsrc/a.ts");
  assert.equal((await run({ path: "src", pattern: "*.go" })).content, "没有匹配的文件。");
  for (const path of ["../outside", "root.ts", "missing", cwd]) {
    assert.equal((await run({ path, pattern: "**" })).is_error, true);
  }
  if (process.platform !== "win32") {
    symlinkSync("src", join(cwd, "linked"));
    symlinkSync("root.ts", join(cwd, "alias.ts"));
    assert.equal((await run({ path: "linked/deep", pattern: "**" })).is_error, true);
    assert.equal((await run({ pattern: "**/*.ts" })).content, all.content);
  }
});

test("grep searches a single file or directory and filters by extension and text type", async (t) => {
  const cwd = mkdtempSync(join(tmpdir(), "jackcli-grep-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  writeFileSync(join(cwd, "a.ts"), "first\r\n  TODO: test\r\nlast");
  writeFileSync(join(cwd, "README"), "todo: docs\n");
  writeFileSync(join(cwd, "binary.ts"), "todo\0");
  writeFileSync(join(cwd, "large.ts"), "x".repeat(1024 * 1024) + "todo");
  const registry = createToolRegistry(DEFAULT_CONFIG);
  const run = (input) => registry.execute(makeCall("grep", input), { cwd });
  const result = await run({ pattern: "^\\s*(todo):", include: "ts" });
  assert.equal(result.content, "找到 1 条匹配行\na.ts:2:   TODO: test\n[跳过 2 个非文本、超限或读取期间变化的文件]");
  assert.equal((await run({ pattern: "todo", path: "README" })).content, "找到 1 条匹配行\nREADME:1: todo: docs");
  assert.equal((await run({ pattern: "todo", path: "README", include: "ts" })).content, "没有匹配的内容。");
  assert.match((await run({ pattern: "[" })).content, /无效的正则/);
  assert.equal((await run({ pattern: ".", path: "../outside" })).is_error, true);
  if (process.platform !== "win32") {
    symlinkSync("README", join(cwd, "linked"));
    assert.equal((await run({ pattern: "todo", path: "linked" })).is_error, true);
  }
});

test("glob and grep label results when their limits are reached", async (t) => {
  const cwd = mkdtempSync(join(tmpdir(), "jackcli-search-limit-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  for (let index = 0; index < 201; index++) writeFileSync(join(cwd, `${index}.txt`), "");
  writeFileSync(join(cwd, "many.log"), "x\n".repeat(501));
  writeFileSync(join(cwd, "long.log"), ("a".repeat(1_500) + "needle" + "b".repeat(1_000) + "\n").repeat(10));
  const registry = createToolRegistry(DEFAULT_CONFIG);
  const glob = await registry.execute(makeCall("glob", { pattern: "*.txt" }), { cwd });
  assert.match(glob.content, /^返回 200 个文件（结果已截断）/);
  const grep = await registry.execute(makeCall("grep", { pattern: "^x", path: "many.log" }), { cwd });
  assert.match(grep.content, /^返回 500 条匹配行（结果已截断）/);
  const long = await registry.execute(makeCall("grep", { pattern: "needle", path: "long.log" }), { cwd });
  assert.doesNotMatch(long.content, /结果已截断/);
  assert.match(long.content, /needle/);
  assert.ok(long.content.length > 10_000);
});

test("grep cancellation terminates the regex worker and glob honors cancellation", async (t) => {
  const cwd = mkdtempSync(join(tmpdir(), "jackcli-search-abort-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  writeFileSync(join(cwd, "target"), "match");
  const controller = new AbortController();
  const reason = new Error("cancelled");
  const registry = createToolRegistry(DEFAULT_CONFIG);
  const postMessage = Worker.prototype.postMessage;
  const terminate = t.mock.method(Worker.prototype, "terminate");
  t.mock.method(Worker.prototype, "postMessage", function (...args) {
    postMessage.apply(this, args);
    controller.abort(reason);
  });
  const context = { cwd, abortSignal: controller.signal };
  await assert.rejects(registry.execute(makeCall("grep", { pattern: "." }), context), (error) => error === reason);
  assert.equal(terminate.mock.callCount(), 1);
  await assert.rejects(registry.execute(makeCall("glob", { pattern: "*" }), context), (error) => error === reason);
});

test("agent advertises and calls an injected tool once even when the next model request retries", async (t) => {
  const output = "x".repeat(10_000) + "😀";
  const controller = new AbortController();
  const cwd = tmpdir();
  const call = t.mock.fn(async () => output);
  const tool = buildTool({ name: "custom_tool", schema, call });
  const requests = [];
  const responses = [
    sse(messageEvents({ ...answer, stop_reason: "tool_use", content: [makeCall(tool.name)] })),
    Response.json({ error: { message: "unavailable" } }, { status: 503, headers: { "retry-after": "0" } }),
    sse(messageEvents(answer)),
  ];
  t.mock.method(globalThis, "fetch", async (_url, { body }) => {
    requests.push(JSON.parse(body));
    return responses.shift();
  });

  const client = createDeepSeekClient({ model: "deepseek-chat", apiKey: "test-key" });
  const agent = new Agent(client, new ToolRegistry([tool]), cwd);
  assert.equal(await agent.run("检查", controller.signal), "完成");
  assert.equal(call.mock.callCount(), 1);
  const [input, context] = call.mock.calls[0].arguments;
  assert.deepEqual(input, {});
  assert.equal(context.cwd, cwd);
  assert.equal(context.abortSignal.aborted, false);
  const reason = new Error("parent cancellation");
  controller.abort(reason);
  assert.equal(context.abortSignal.reason, reason);
  assert.deepEqual(requests[0].tools, [{ name: tool.name, ...schema }]);
  assert.deepEqual(requests[1], requests[2]);
  assert.deepEqual(requests[2].messages.at(-1), {
    role: "user",
    content: [{ type: "tool_result", tool_use_id: "call_1", content: output }],
  });
});

test("read_file resolves the same relative path against each injected working directory", async (t) => {
  const registry = createToolRegistry(DEFAULT_CONFIG);
  const call = makeCall("read_file", { path: "example.txt" });
  const contents = await Promise.all(["first", "second"].map(async (text) => {
    const cwd = mkdtempSync(join(tmpdir(), "jackcli-context-"));
    t.after(() => rmSync(cwd, { recursive: true, force: true }));
    writeFileSync(join(cwd, "example.txt"), text);
    return (await registry.execute(call, { cwd })).content;
  }));
  assert.deepEqual(contents, ["first", "second"]);
});

test("tool registry rejects duplicate names", () => {
  const registry = createToolRegistry(DEFAULT_CONFIG);
  const readOnly = registry.get("get_working_directory");
  const writable = registry.get("bash");
  assert.throws(() => new ToolRegistry([readOnly, readOnly]), /工具重复注册：get_working_directory/);
  assert.throws(() => new ToolRegistry([writable, writable], { readOnly: true }), /工具重复注册：bash/);
});

test("registry preserves registration order and sorts API declarations by name", async () => {
  const readOnlyNames = ["get_working_directory", "read_file", "glob", "grep", "todo_write", "tool_search", "skill"];
  const writableNames = ["bash", "file_write", "file_edit"];
  const names = (tools) => tools.map(({ name }) => name);
  const full = createToolRegistry(DEFAULT_CONFIG);
  const restricted = createToolRegistry(DEFAULT_CONFIG, { readOnly: true });
  assert.deepEqual(names(full.getAll()), ["get_working_directory", "read_file", ...writableNames, "glob", "grep", "todo_write", "agent", "tool_search", "skill"]);
  assert.deepEqual(names(full.getReadOnly()), readOnlyNames);
  assert.deepEqual(names(full.getWritable()), [...writableNames, "agent"]);
  assert.deepEqual(names(restricted.getAll()), readOnlyNames);
  assert.deepEqual(names(restricted.getReadOnly()), readOnlyNames);
  assert.deepEqual(restricted.getWritable(), []);
  assert.deepEqual(names(restricted.toApiTools()), readOnlyNames.filter((name) => name !== "skill").sort());
  const reversed = new ToolRegistry(full.getAll().reverse());
  assert.deepEqual(reversed.toApiTools(), full.toApiTools());
  assert.deepEqual((await new Agent({}, reversed, "/workspace").getSystemPrompt()).sections[1],
    (await new Agent({}, full, "/workspace").getSystemPrompt()).sections[1]);
  assert.equal(restricted.get("file_edit"), undefined);
  assert.equal(restricted.get("grep"), full.get("grep"));

  const custom = buildTool({ name: "custom", schema, async call() { return "ok"; } });
  assert.equal(custom.isReadOnly, false);
  assert.equal(new ToolRegistry([custom], { readOnly: true }).get(custom.name), undefined);
});

test("read_file follows symlinks before resolving parent path segments on POSIX", {
  skip: process.platform === "win32",
}, async (t) => {
  const cwd = mkdtempSync(join(tmpdir(), "jackcli-symlink-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  mkdirSync(join(cwd, "target", "nested"), { recursive: true });
  symlinkSync("target/nested", join(cwd, "link"));
  writeFileSync(join(cwd, "example.txt"), "local file");
  writeFileSync(join(cwd, "target", "example.txt"), "target file");

  const registry = createToolRegistry(DEFAULT_CONFIG);
  const result = await registry.execute(makeCall("read_file", { path: "link/../example.txt" }), { cwd });
  assert.equal(result.content, "target file");
});

test("file_write creates parent directories, writes UTF-8, and can overwrite with empty content", async (t) => {
  const cwd = mkdtempSync(join(tmpdir(), "jackcli-write-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const registry = createToolRegistry(DEFAULT_CONFIG);
  const path = "docs/nested/example.txt";
  const target = join(cwd, path);

  const created = await registry.execute(makeCall("file_write", { path, content: "你好" }), { cwd });
  assert.equal(created.is_error, undefined, created.content);
  assert.match(created.content, /6 字节/);
  assert.equal(readFileSync(target, "utf8"), "你好");
  const overwritten = await registry.execute(makeCall("file_write", { path, content: "" }), { cwd });
  assert.equal(overwritten.is_error, undefined, overwritten.content);
  assert.equal(readFileSync(target, "utf8"), "");
  assert.deepEqual(readdirSync(join(cwd, "docs", "nested")), ["example.txt"]);
});

test("file_write rejects traversal, absolute paths, and non-file targets", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "jackcli-write-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const cwd = join(root, "project");
  const sibling = join(root, "project-other");
  mkdirSync(cwd);
  mkdirSync(sibling);
  mkdirSync(join(cwd, "directory"));
  writeFileSync(join(cwd, "file"), "original");
  const registry = createToolRegistry(DEFAULT_CONFIG);

  for (const path of [
    "../project-other/result.txt", join(sibling, "result.txt"), "nested/../result.txt",
    "C:/result.txt", "C:result.txt", "\\\\server\\share\\result.txt", "file\0.txt",
    "directory", "file/child.txt", "trailing/",
  ]) {
    const result = await registry.execute(makeCall("file_write", { path, content: "unexpected" }), { cwd });
    assert.equal(result.is_error, true, JSON.stringify(path));
  }
  assert.deepEqual(readdirSync(sibling), []);
  assert.deepEqual(readdirSync(cwd).sort(), ["directory", "file"]);
  assert.equal(readFileSync(join(cwd, "file"), "utf8"), "original");
});

test("file_write rejects linked directories and file targets", {
  skip: process.platform === "win32",
}, async (t) => {
  const root = mkdtempSync(join(tmpdir(), "jackcli-write-link-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const cwd = join(root, "project");
  const outside = join(root, "outside");
  mkdirSync(cwd);
  mkdirSync(outside);
  writeFileSync(join(outside, "target"), "original");
  symlinkSync(outside, join(cwd, "dir-link"));
  symlinkSync(join(outside, "target"), join(cwd, "file-link"));
  symlinkSync(join(outside, "missing"), join(cwd, "dangling"));
  const registry = createToolRegistry(DEFAULT_CONFIG);
  for (const path of ["dir-link/nested/result.txt", "file-link", "dangling"]) {
    const result = await registry.execute(makeCall("file_write", { path, content: "unexpected" }), { cwd });
    assert.equal(result.is_error, true, path);
  }
  assert.deepEqual(readdirSync(outside), ["target"]);
  assert.equal(readFileSync(join(outside, "target"), "utf8"), "original");
});

test("file_write preserves the original file and cleans up on failure or cancellation", async (t) => {
  const cwd = mkdtempSync(join(tmpdir(), "jackcli-write-abort-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  writeFileSync(join(cwd, "target"), "original");
  const registry = createToolRegistry(DEFAULT_CONFIG);
  const call = makeCall("file_write", { path: "target", content: "replacement" });
  const controller = new AbortController();
  const reason = new Error("cancelled");
  const open = fsPromises.open;
  const mock = t.mock.method(fsPromises, "open", async (...args) => {
    const file = await open(...args);
    const sync = file.sync.bind(file);
    file.sync = async () => {
      if (mock.mock.callCount() === 1) throw new Error("sync failed");
      await sync();
      controller.abort(reason);
    };
    return file;
  });
  syncBuiltinESMExports();
  t.after(() => {
    mock.mock.restore();
    syncBuiltinESMExports();
  });

  const failed = await registry.execute(call, { cwd });
  assert.equal(failed.is_error, true);
  assert.equal(failed.content, "sync failed");
  assert.deepEqual(readdirSync(cwd), ["target"]);
  assert.equal(readFileSync(join(cwd, "target"), "utf8"), "original");
  await assert.rejects(registry.execute(call, { cwd, abortSignal: controller.signal }), (error) => error === reason);
  assert.deepEqual(readdirSync(cwd), ["target"]);
  assert.equal(readFileSync(join(cwd, "target"), "utf8"), "original");
});

test("file_edit replaces one fragment literally and preserves the BOM and CRLF", async (t) => {
  const cwd = mkdtempSync(join(tmpdir(), "jackcli-edit-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const target = join(cwd, "target");
  writeFileSync(target, "\uFEFFstart\r\nold\r\nend\r\n");
  const registry = createToolRegistry(DEFAULT_CONFIG);
  const edit = (old_string, new_string) =>
    registry.execute(makeCall("file_edit", { path: "target", old_string, new_string }), { cwd });

  const result = await edit("old", "$&");
  assert.equal(result.is_error, undefined, result.content);
  assert.equal(readFileSync(target, "utf8"), "\uFEFFstart\r\n$&\r\nend\r\n");
  const deleted = await edit("$&\r\n", "");
  assert.equal(deleted.is_error, undefined, deleted.content);
  assert.equal(readFileSync(target, "utf8"), "\uFEFFstart\r\nend\r\n");
});

test("file_edit reports a bounded numbered preview or an exact count for ambiguous matches", async (t) => {
  const cwd = mkdtempSync(join(tmpdir(), "jackcli-edit-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const target = join(cwd, "target");
  const registry = createToolRegistry(DEFAULT_CONFIG);
  const edit = (old_string) =>
    registry.execute(makeCall("file_edit", { path: "target", old_string, new_string: "new" }), { cwd });

  const original = "aaaa\n" + Array.from({ length: 20 }, (_, i) => `line ${i + 2}`).join("\n");
  writeFileSync(target, original);
  const missing = await edit("missing");
  assert.equal(missing.is_error, true);
  assert.match(missing.content, /1\|aaaa\n2\|line 2/);
  assert.match(missing.content, /20\|line 20/);
  assert.doesNotMatch(missing.content, /21\|line 21/);
  for (const [fragment, count] of [["aa", 3], ["a", 4]]) {
    const ambiguous = await edit(fragment);
    assert.equal(ambiguous.is_error, true);
    assert.match(ambiguous.content, new RegExp(`出现了 ${count} 次.*增加上下文`));
  }
  assert.equal((await edit("")).is_error, true);
  assert.equal(readFileSync(target, "utf8"), original);

  writeFileSync(target, "x".repeat(5_000));
  const longPreview = await edit("missing");
  assert.ok(longPreview.content.slice(longPreview.content.indexOf("\n") + 1).length <= 2_000);
  assert.match(longPreview.content, /\[预览已截断\]$/);
});

test("file_edit rejects unsafe paths and missing or invalid UTF-8 files", async (t) => {
  const cwd = mkdtempSync(join(tmpdir(), "jackcli-edit-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const invalid = join(cwd, "invalid");
  writeFileSync(invalid, Buffer.from([255]));
  const paths = ["../target", invalid, "missing/target", "invalid"];
  if (process.platform !== "win32") {
    symlinkSync("invalid", join(cwd, "link"));
    paths.push("link");
  }
  const registry = createToolRegistry(DEFAULT_CONFIG);
  for (const path of paths) {
    const result = await registry.execute(makeCall("file_edit", { path, old_string: "old", new_string: "new" }), { cwd });
    assert.equal(result.is_error, true, path);
  }
  assert.equal(existsSync(join(cwd, "missing")), false);
  assert.deepEqual(readFileSync(invalid), Buffer.from([255]));
});

test("file_edit preserves an external change detected before replacement", async (t) => {
  const cwd = mkdtempSync(join(tmpdir(), "jackcli-edit-conflict-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const target = join(cwd, "target");
  writeFileSync(target, "original");
  const open = fsPromises.open;
  const mock = t.mock.method(fsPromises, "open", async (path, flags, ...args) => {
    const file = await open(path, flags, ...args);
    if (flags === "wx") {
      const sync = file.sync.bind(file);
      file.sync = async () => {
        await sync();
        writeFileSync(target, "concurrent edit");
      };
    }
    return file;
  });
  syncBuiltinESMExports();
  t.after(() => {
    mock.mock.restore();
    syncBuiltinESMExports();
  });

  const registry = createToolRegistry(DEFAULT_CONFIG);
  const call = makeCall("file_edit", { path: "target", old_string: "original", new_string: "replacement" });
  const result = await registry.execute(call, { cwd });
  assert.equal(result.is_error, true);
  assert.match(result.content, /编辑期间已变化，请重新读取/);
  assert.equal(readFileSync(target, "utf8"), "concurrent edit");
  assert.deepEqual(readdirSync(cwd), ["target"]);
});

test("the Agent reports tool progress before each next step without a terminal", async () => {
  const events = [];
  const tool = buildTool({
    name: "custom_tool",
    schema,
    async call() {
      assert.equal(events.at(-1)?.type, "tool_call");
      return "工具输出";
    },
  });
  const agent = new Agent({
    async streamMessage(messages) {
      if (messages.length === 1) {
        return { ...answer, stop_reason: "tool_use", content: [makeCall(tool.name)] };
      }
      assert.deepEqual(events.at(-2), {
        type: "tool_result", toolUseId: "call_1", name: tool.name, content: "工具输出", isError: false,
      });
      return answer;
    },
  }, new ToolRegistry([tool]), tmpdir());

  assert.equal(await agent.run("执行", undefined, (event) => events.push(event)), "完成");
  assert.deepEqual(events.map(({ type }) => type), ["stream_start", "text_done", "tool_call", "tool_result",
    "stream_start", "text_done", "transcript", "stats"]);
  assert.deepEqual(events[5], { type: "text_done", content: "完成" });
});

test("cancelling inside a tool rolls back the turn and the next run uses its own signal", async () => {
  const first = new AbortController();
  const second = new AbortController();
  const reason = new Error("cancelled");
  const signals = [];
  const tool = buildTool({
    name: "custom_tool",
    schema,
    async call(_input, { abortSignal }) {
      signals.push(abortSignal);
      if (signals.length === 1) first.abort(reason);
      return "ok";
    },
  });
  const requests = [];
  const agent = new Agent({
    async streamMessage(messages) {
      requests.push(messages);
      if (messages.at(-1).role === "user" && typeof messages.at(-1).content === "string") {
        return { ...answer, stop_reason: "tool_use", content: [makeCall(tool.name)] };
      }
      return answer;
    },
  }, new ToolRegistry([tool]), tmpdir());

  await assert.rejects(agent.run("取消", first.signal), (error) => error === reason);
  assert.equal(await agent.run("继续", second.signal), "完成");
  assert.equal(signals[0].reason, reason);
  assert.equal(signals[1].aborted, false);
  assert.equal(requests.length, 3);
  assert.deepEqual(requests[1], [{ role: "user", content: "继续" }]);
});

test("cancelling bash terminates its child process and rolls back the Agent turn", {
  skip: process.platform === "win32",
}, async (t) => {
  const cwd = mkdtempSync(join(tmpdir(), "jackcli-bash-abort-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  writeFileSync(join(cwd, "child.sh"), [
    "trap 'printf stopped > stopped; exit 0' TERM",
    "printf ready > ready",
    "while :; do sleep 1; done",
  ].join("\n"));
  const controller = new AbortController();
  const reason = new Error("bash cancelled");
  const requests = [];
  const agent = new Agent({
    async streamMessage(messages) {
      requests.push(messages);
      if (requests.length > 1) return answer;
      return {
        ...answer,
        stop_reason: "tool_use",
        content: [makeCall("bash", { command: "trap 'wait; exit 0' TERM; sh child.sh & wait" })],
      };
    },
  }, createToolRegistry({ ...DEFAULT_CONFIG, shellTimeoutMs: 5_000 }), cwd);

  const cancelled = assert.rejects(agent.run("取消命令", controller.signal), (error) => error === reason);
  try {
    const deadline = Date.now() + 2_000;
    while (!existsSync(join(cwd, "ready")) && Date.now() < deadline) await delay(10);
    assert.ok(existsSync(join(cwd, "ready")), "bash descendant did not start");
  } finally {
    controller.abort(reason);
    await cancelled;
  }
  assert.equal(readFileSync(join(cwd, "stopped"), "utf8"), "stopped");
  assert.equal(requests.length, 1);
  assert.equal(await agent.run("继续"), "完成");
  assert.deepEqual(requests[1], [{ role: "user", content: "继续" }]);
});

test("watchdog aborts a stalled stream before or after the first chunk and falls back once", async (t) => {
  const requests = [];
  const chunks = [];
  let aborted = 0;
  t.mock.method(globalThis, "fetch", async (_, { body, signal }) => {
    const request = JSON.parse(body);
    requests.push(Boolean(request.stream));
    if (!request.stream) return Response.json(answer);
    const events = messageEvents({ ...answer, role: "assistant" });
    const prefix = requests.length === 1 ? [] : events.slice(0, 3);
    const bytes = await sse(prefix).arrayBuffer();
    return new Response(new ReadableStream({
      start(controller) {
        if (bytes.byteLength) controller.enqueue(new Uint8Array(bytes));
        signal.addEventListener("abort", () => {
          aborted++;
          controller.error(signal.reason);
        }, { once: true });
      },
    }), { headers: { "content-type": "text/event-stream" } });
  });
  const client = createDeepSeekClient({ model: "deepseek-flash", apiKey: "test", streamTimeoutMs: 80 });
  for (let i = 0; i < 2; i++) {
    const response = await client.streamMessage([], undefined, [], {
      onEvent: (event) => chunks.push(event.type),
      onText: (text) => chunks.push(text),
    });
    assert.equal(response.content[0].text, "完成");
  }
  assert.deepEqual(requests, [true, false, true, false]);
  assert.deepEqual(chunks, ["fallback", "完成", "fallback"]);
  assert.equal(aborted, 2);
  assert.match(client.cost.describe(), /已返回用量的 API 请求 3 次/);
});

test("stream events keep thinking, text and multiple tool inputs distinct", async (t) => {
  const content = [
    { type: "thinking", thinking: "示例", signature: "sig" },
    { type: "text", text: "检查" },
    makeCall("custom_tool", { path: '示例"📄' }),
    { ...makeCall("other_tool", { pattern: "*.ts" }), id: "call_2" },
  ];
  t.mock.method(globalThis, "fetch", async () =>
    sse(messageEvents({ ...answer, role: "assistant", content, stop_reason: "tool_use" })));
  const client = createDeepSeekClient({ model: "deepseek-flash", apiKey: "test" });
  const events = [];
  const response = await client.streamMessage([], undefined, [], {
    onEvent: (event) => events.push(event), onText: (text) => events.push({ type: "text", text }),
  });
  assert.deepEqual(response.content, content);
  assert.deepEqual(events.map((e) => e.type), ["thinking_start", "thinking_delta", "thinking_done", "text",
    "tool_start", "tool_input_delta", "tool_input_delta", "tool_input_done",
    "tool_start", "tool_input_delta", "tool_input_delta", "tool_input_done"]);
  for (const index of [2, 3]) {
    const input = events.filter((e) => e.type === "tool_input_delta" && e.index === index);
    assert.deepEqual(JSON.parse(input.map((e) => e.content).join("")), content[index].input);
  }
});

test("valid chunks refresh the watchdog and Ctrl+C during a stream skips fallback", async (t) => {
  const controller = new AbortController();
  let requests = 0;
  const events = messageEvents({ ...answer, role: "assistant" });
  const chunks = await Promise.all(events.map((event) => sse([event]).arrayBuffer()));
  t.mock.method(globalThis, "fetch", async (_, { signal }) => {
    requests++;
    let index = 0;
    const body = new ReadableStream({
      start(output) {
        const timer = setInterval(() => {
          output.enqueue(new Uint8Array(chunks[index++]));
          if (index === chunks.length) {
            clearInterval(timer);
            output.close();
          }
        }, 35);
        signal.addEventListener("abort", () => {
          clearInterval(timer);
          output.error(signal.reason);
        }, { once: true });
      },
    });
    return new Response(body, { headers: { "content-type": "text/event-stream" } });
  });
  const client = createDeepSeekClient({ model: "deepseek-flash", apiKey: "test", streamTimeoutMs: 150 });
  assert.equal((await client.streamMessage([])).content[0].text, "完成");
  const reason = new Error("取消流式回答");
  await assert.rejects(client.streamMessage([], controller.signal, [], {
    onText: () => controller.abort(reason),
  }), (error) => error === reason);
  assert.equal(requests, 2);
  assert.match(client.cost.describe(), /已返回用量的 API 请求 2 次/);
});

test("the tool executor limits parallel reads, preserves exclusive barriers, and returns results in call order", async () => {
  const calls = [
    ...["one", "two", "three", "four", "five"].map((id) => ({ id, name: "read" })),
    { id: "write", name: "write" }, { id: "read_last", name: "read" },
    { id: "independent", name: "readonly_exclusive" },
  ];
  const gates = new Map(calls.map(({ id }) => [id, Promise.withResolvers()]));
  const started = [];
  const events = [];
  let contents = "original";
  async function call({ id }) {
    started.push(id);
    await gates.get(id).promise;
    if (id === "two") throw new Error("missing");
    if (id === "write") contents = "updated";
    return contents;
  }
  const read = buildTool({ name: "read", isReadOnly: true, isConcurrencySafe: true, schema, call });
  const write = buildTool({ name: "write", schema, call });
  const exclusive = buildTool({ name: "readonly_exclusive", isReadOnly: true, schema, call });
  assert.equal(exclusive.isConcurrencySafe, false);
  const executor = new StreamingToolExecutor(new ToolRegistry([read, write, exclusive]), { cwd: tmpdir() },
    (event) => events.push(event));
  for (const { id, name } of calls) executor.addTool({ ...makeCall(name, { id }), id });

  const running = executor.executeAll();
  assert.deepEqual(started, ["one", "two", "three", "four"]);
  for (const id of ["four", "three", "two"]) gates.get(id).resolve();
  await setImmediate();
  assert.deepEqual(events.filter((event) => event.type === "tool_progress").map((event) => event.toolUseId),
    ["four", "three", "two"]);
  assert.equal(started.length, 4);

  for (const [finished, next] of [
    ["one", "five"], ["five", "write"], ["write", "read_last"], ["read_last", "independent"],
  ]) {
    const previousCount = started.length;
    gates.get(finished).resolve();
    await setImmediate();
    assert.deepEqual(started.slice(previousCount), [next]);
  }
  gates.get("independent").resolve();
  const results = await running;
  assert.deepEqual(results.map((result) => result.tool_use_id), calls.map(({ id }) => id));
  assert.deepEqual(results.map((result) => result.content),
    ["original", "missing", "original", "original", "original", "updated", "updated", "updated"]);
  assert.equal(results[1].is_error, true);
  assert.deepEqual(events.filter((event) => event.type === "tool_result").map((event) => event.toolUseId),
    calls.map(({ id }) => id));
});

test("aborting parallel tools waits for sibling cleanup before rejecting", async () => {
  const controller = new AbortController();
  const cleanup = Promise.withResolvers();
  const cancelled = [];
  const reason = new Error("cancelled by user");
  const tool = buildTool({
    name: "read", isConcurrencySafe: true, isReadOnly: true, schema,
    async call({ id }, { abortSignal }) {
      await new Promise((resolve) => abortSignal.addEventListener("abort", resolve, { once: true }));
      if (id === "two") await cleanup.promise;
      cancelled.push(id);
      throw abortSignal.reason;
    },
  });
  const executor = new StreamingToolExecutor(new ToolRegistry([tool]), { cwd: tmpdir(), abortSignal: controller.signal });
  for (const id of ["one", "two"]) executor.addTool({ ...makeCall("read", { id }), id });
  const running = executor.executeAll();
  let finished = false;
  const rejection = assert.rejects(running, (error) => {
    finished = true;
    return error === reason;
  });
  controller.abort(reason);
  await setImmediate();
  assert.deepEqual(cancelled, ["one"]);
  assert.equal(finished, false);
  cleanup.resolve();
  await rejection;
  assert.deepEqual(cancelled, ["one", "two"]);
});

test("Agent rejects duplicate or missing tool-use IDs before executing any tool", async () => {
  let executions = 0;
  const tool = buildTool({
    name: "test_tool", schema,
    async call() {
      executions++;
      return "ok";
    },
  });
  for (const [id, error] of [["call_1", /重复的 tool_use_id/], [undefined, /缺少 tool_use_id/]]) {
    const client = {
      async streamMessage() {
        return { ...answer, stop_reason: "tool_use",
          content: [makeCall(tool.name), { ...makeCall(tool.name), id }] };
      },
    };
    const agent = new Agent(client, new ToolRegistry([tool]), tmpdir());
    await assert.rejects(agent.run("检查"), error);
    assert.equal(executions, 0);
  }
});

const { ContextManager } = await import("../src/agent/context/context-manager.ts");
const { ContentReplacementState } = await import("../src/agent/context/tool-result-budget.ts");
const { estimate, thresholds } = await import("../src/agent/context/token-estimator.ts");
const { microcompact } = await import("../src/agent/context/micro-compact.ts");
const resultBlock = (tool_use_id, content) => ({ type: "tool_result", tool_use_id, content });

test("context thresholds reserve output and UTF-8 estimates include tool input", () => {
  assert.deepEqual(thresholds(200000, 13000, 16384), { auto: 170616, micro: 119431 });
  assert.throws(() => thresholds(100, 50, 50));
  assert.ok(estimate("中文") > estimate("ab"));
  assert.ok(estimate(makeCall("bash", { command: "a".repeat(300) })) > 100);
});

test("microcompact keeps recent, failed and writable results and never mutates rollback history", () => {
  const calls = ["file_edit", "grep", "bash", ...Array(5).fill("read_file")].map((name, i) =>
    ({ ...makeCall(name), id: String(i) }));
  const blocks = calls.map(({ id }) => ({ ...resultBlock(id, "长".repeat(100)), is_error: id === "2" }));
  const messages = [{ type: "assistant", content: calls }, { type: "tool_result", content: blocks }];
  const next = microcompact(messages, 5);
  assert.match(next[1].content[1].content, /微压缩/);
  assert.equal(blocks[1].content.length, 100);
  blocks.forEach((item, i) => { if (i !== 1) assert.equal(next[1].content[i], item); });
  assert.deepEqual(microcompact(next, 5), next);
});

test("empty and truncated summaries open a shared breaker, abort does not count", async () => {
  const manager = new ContextManager({ ...DEFAULT_CONFIG, contextWindowTokens: 30000 }, 16384);
  const history = [{ type: "user", content: "旧".repeat(3000) }, { type: "assistant", content: [] },
    { type: "user", content: "新任务" }];
  let calls = 0;
  const client = { completeMessage: async () => ++calls === 1 ? { ...answer, content: [] } :
    { ...answer, stop_reason: "max_tokens" } };
  await assert.rejects(manager.prepare(history, 0, client, {}, false, AbortSignal.abort()));
  assert.equal(manager.state.consecutiveFailures, 0);
  for (let i = 0; i < 4; i++) assert.deepEqual(await manager.prepare(history, 0, client, {}, false), history);
  await assert.rejects(manager.prepare(history, 0, client, {}, true), /上下文/);
  assert.equal(calls, 3);
  assert.equal(manager.state.open, true);
});

test("budget persists largest first with Unicode preview and stable replay, independent of reused IDs", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "jackcli-store-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const state = new ContentReplacementState();
  state.storage.directory = dir;
  const config = { ...DEFAULT_CONFIG, toolResultBudgetChars: 10000 };
  const big = "😀".repeat(8000);
  const results = [resultBlock("small", "x".repeat(4000)), resultBlock("../unsafe", big)];
  const processGroup = (group) => state.apply(group, config, () => {});
  const output = await processGroup(results);
  assert.equal(output[0], results[0]);
  assert.ok(output[1].content.includes("😀".repeat(2000)));
  assert.ok(!output[1].content.includes("😀".repeat(2001)));
  assert.deepEqual(await processGroup(results), output);
  assert.deepEqual(await processGroup(output), output);
  assert.equal(readdirSync(dir).length, 1);
  assert.equal(readFileSync(join(dir, readdirSync(dir)[0]), "utf8"), big);
  assert.equal((await processGroup([resultBlock("../unsafe", "新")]))[0].content, "新");
  const [single] = await state.apply([resultBlock("b", "x".repeat(50001))], DEFAULT_CONFIG, () => {});
  assert.match(single.content, /persisted_tool_result/);
  assert.equal(state.storage.count, 2);
});

test("storage failures degrade to bounded output and do not claim a file exists", async () => {
  const state = new ContentReplacementState();
  state.storage.persist = async () => { throw new Error("disk full"); };
  const output = await state.apply([resultBlock("a", "x".repeat(50001))], DEFAULT_CONFIG, () => {});
  assert.match(output[0].content, /持久化失败/);
  assert.doesNotMatch(output[0].content, /persisted_tool_result/);
});

test("read_file can resume a Unicode page at the reported byte offset", async (t) => {
  const cwd = mkdtempSync(join(tmpdir(), "jackcli-page-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  writeFileSync(join(cwd, "f"), "甲😀乙");
  const read = (offset) => createToolRegistry(DEFAULT_CONFIG).execute(
    makeCall("read_file", { path: "f", offset, limit: 5 }), { cwd });
  assert.match((await read(0)).content, /^甲\n.*offset=3/);
  assert.match((await read(3)).content, /^😀\n.*offset=7/);
  assert.equal((await read(7)).content, "乙");
  assert.equal((await read(-1)).is_error, true);
});

test("many small results respect a tight group cap and preserve all IDs", async (t) => {
  const state = new ContentReplacementState();
  const dir = mkdtempSync(join(tmpdir(), "jackcli-tight-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  state.storage.directory = dir;
  const results = Array.from({ length: 12 }, (_, i) => resultBlock(String(i), "x".repeat(1000)));
  const output = await state.apply(results, { ...DEFAULT_CONFIG, toolResultBudgetChars: 5000 }, () => {});
  assert.ok(output.reduce((total, item) => total + item.content.length, 0) <= 5000);
  assert.deepEqual(output.map((item) => item.tool_use_id), results.map((item) => item.tool_use_id));
  assert.ok(state.storage.count > 0);
});

test("successful long-task compression resets failures and preserves the final exchange", async () => {
  const manager = new ContextManager({ ...DEFAULT_CONFIG, contextWindowTokens: 30000 }, 16384);
  const pair = (id) => [
    { type: "assistant", content: [{ ...makeCall("read_file"), id }] },
    { type: "tool_result", content: [resultBlock(id, "内容".repeat(400))] },
  ];
  const messages = [{ type: "user", content: "继续任务" }, ...pair("first"), ...pair("last")];
  manager.state.consecutiveFailures = 2;
  const next = await manager.prepare(messages, 0, { completeMessage: async () => answer }, {}, false);
  assert.equal(next[0].type, "compact_boundary");
  assert.deepEqual(next.slice(2), [messages[0], ...pair("last")]);
  assert.equal(manager.state.consecutiveFailures, 0);
});

test("todo merges are atomic, isolated, and clear on completion", async () => {
  const { TodoStore } = await import("../src/agent/todo/todo-store.ts");
  const store = new TodoStore();
  const list = [{ id: "1", content: "one", status: "in_progress" }, { id: "2", content: "two", status: "pending" }];
  store.update("a", list);
  store.update("b", list);
  const done = { id: "1", status: "completed" };
  assert.throws(() => store.update("a", [done, done], true), /重复/);
  assert.throws(() => store.update("a", [{ ...done, id: "2" }], true), /不允许/);
  const start = { id: "2", status: "in_progress" };
  assert.throws(() => store.update("a", [start], true), /最多/);
  assert.deepEqual(store.get("a"), list);
  assert.equal(store.update("a", [done, start], true)[1].content, "two");
  assert.deepEqual(store.update("a", [{ ...done, id: "2" }], true), []);
  assert.deepEqual(store.get("b"), list);
});

test("agent scope, depth guard and resource cleanup survive concurrent branches", async () => {
  const { AgentContext, agentScope, currentAgent } = await import("../src/agent/runtime/agent-context.ts");
  const { createSubagentContext } = await import("../src/agent/subagent/subagent-context.ts");
  const root = new AgentContext("/project", true);
  const first = createSubagentContext(root);
  const second = createSubagentContext(root, false, true);
  assert.equal(first.readOnly, true);
  assert.notEqual(first.agentId, second.agentId);
  assert.equal(first.parentAgentId, root.agentId);
  assert.throws(() => createSubagentContext(createSubagentContext(createSubagentContext(first))), /最大/);
  let cleaned = 0;
  await Promise.all([first, second].map((child) => agentScope.run(child, async () => {
    child.resources.add(() => { throw new Error("broken cleanup"); });
    child.resources.add(async () => { cleaned++; });
    await delay(1);
    assert.equal(currentAgent(), child);
    await child.dispose();
  })));
  assert.equal(cleaned, 2);
  assert.equal(root.abortController.signal.aborted, false);
});

test("cancelling a parent interrupts a synchronous child and releases its resources", async () => {
  const { currentAgent } = await import("../src/agent/runtime/agent-context.ts");
  const parent = new AbortController();
  let cleaned = false;
  const client = { async streamMessage(messages, signal) {
    if (!currentAgent().depth) return {
      ...answer, stop_reason: "tool_use", content: [makeCall("agent", { task: "child" })],
    };
    currentAgent().resources.add(() => { cleaned = true; });
    parent.abort();
    signal.throwIfAborted();
    assert.fail("child must stop");
  } };
  const agent = new Agent(client, createToolRegistry(DEFAULT_CONFIG), process.cwd());
  await assert.rejects(agent.run("run", parent.signal), { name: "AbortError" });
  assert.equal(cleaned, true);
});

test("remote skills require a configured HTTPS name, reject redirects and cap payloads", async (t) => {
  const { remoteSkill } = await import("../src/agent/skills/skill-loader.ts");
  const original = process.env.JACKCLI_REMOTE_SKILLS;
  t.after(() => {
    if (original === undefined) delete process.env.JACKCLI_REMOTE_SKILLS;
    else process.env.JACKCLI_REMOTE_SKILLS = original;
  });
  process.env.JACKCLI_REMOTE_SKILLS = JSON.stringify({ good: "https://example.org/s", bad: "http://example.org/s" });
  let body = "# Remote\nHello";
  t.mock.method(globalThis, "fetch", async (url, options) => {
    assert.equal(url.href, "https://example.org/s");
    assert.equal(options.redirect, "error");
    return new Response(body);
  });
  await assert.rejects(remoteSkill("unknown"), /未配置/);
  await assert.rejects(remoteSkill("bad"), /HTTPS/);
  assert.equal(await remoteSkill("good"), body);
  body = "x".repeat(150000);
  await assert.rejects(remoteSkill("good"), /128 KiB/);
});

test("task updates lock competing claims, validate cycles, replace both edges and recover journal", async (t) => {
  const { TaskStore } = await import("../src/agent/tasks/task-store.ts");
  const { createTask, updateTask } = await import("../src/agent/tasks/task-graph.ts");
  const root = mkdtempSync(join(tmpdir(), "task-store-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const store = new TaskStore(root);
  const add = (blockedBy = []) => store.change((tasks, id) => createTask(tasks, id, { title: id, description: id, blockedBy }));
  const change = (input, owner = "main") => new TaskStore(root).change((tasks) => updateTask(tasks, input, owner));
  const ids = await Promise.all([add(), add(), add()]);
  assert.deepEqual(ids.map((item) => item.id).sort(), ["1", "2", "3"]);
  await change({ id: "2", blockedBy: ["1"] });
  await change({ id: "2", blocks: ["3"] });
  await assert.rejects(change({ id: "1", blockedBy: ["3"] }), /循环/);
  await assert.rejects(change({ id: "2", blockedBy: ["2"] }), /自身/);
  await assert.rejects(change({ id: "2", blockedBy: ["4"] }), /不存在/);
  assert.deepEqual((await store.list()).map((item) => item.blocks), [["2"], ["3"], []]);
  await change({ id: "3", blockedBy: ["1"] });
  assert.deepEqual((await store.list()).map((item) => item.blocks), [["2", "3"], [], []]);
  const claims = await Promise.allSettled(["a", "b"].map((owner) => change({ id: "1", status: "in_progress" }, owner)));
  assert.equal(claims.filter((result) => result.status === "fulfilled").length, 1);
  const tasks = await store.list();
  tasks[0].runner.pid = 2000000000;
  tasks[0].title = "recovered";
  writeFileSync(join(root, ".jackcli/tasks/pending.json"), JSON.stringify({ revision: "r", nextId: 4, tasks }));
  assert.equal((await store.list())[0].status, "pending");
  await add();
  assert.equal((await store.list())[0].title, "recovered");
  assert.equal(existsSync(join(root, ".jackcli/tasks/pending.json")), false);
});

test("background work outlives a parent turn, completes a task and delivers its notification once", async (t) => {
  const { currentAgent } = await import("../src/agent/runtime/agent-context.ts");
  const { TaskStore } = await import("../src/agent/tasks/task-store.ts");
  const root = mkdtempSync(join(tmpdir(), "task-bg-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const gate = Promise.withResolvers();
  const started = Promise.withResolvers();
  const parent = new AbortController();
  const requests = [];
  let child;
  const client = { async streamMessage(messages, signal) {
    if (currentAgent().depth) {
      child = currentAgent();
      started.resolve();
      await gate.promise;
      signal.throwIfAborted();
      return answer;
    }
    requests.push(messages);
    if (requests.length === 1) return {
      ...answer, stop_reason: "tool_use", content: [makeCall("agent", { task: "inspect", runInBackground: true })],
    };
    return answer;
  } };
  const config = { ...DEFAULT_CONFIG, taskMode: "task" };
  const agent = new Agent(client, createToolRegistry(config), root, 5, undefined, config);
  t.after(() => { gate.resolve(); return agent.runtime.dispose(); });
  await agent.run("run", parent.signal);
  parent.abort();
  assert.equal(requests[1].at(-1).content[0].is_error, undefined, JSON.stringify(requests[1]));
  await started.promise;
  assert.ok(child.readOnly);
  assert.equal(child.abortController.signal.aborted, false);
  assert.equal((await new TaskStore(root).list())[0].status, "in_progress");
  gate.resolve();
  await agent.runtime.session.background.wait(new AbortController().signal);
  assert.equal((await new TaskStore(root).list())[0].status, "completed");
  await agent.run("check");
  await agent.run("again");
  assert.match(requests[2].at(-1).content, /<task-notification>.*completed/);
  assert.equal(requests[3].filter((m) => String(m.content).includes("<task-notification>")).length, 1);
});

test("background limit, cancellation, failure and session shutdown keep jobs separate", async () => {
  const { AgentContext } = await import("../src/agent/runtime/agent-context.ts");
  const { createSubagentContext } = await import("../src/agent/subagent/subagent-context.ts");
  const root = new AgentContext("/project", false);
  const manager = root.session.background;
  const start = () => {
    const child = createSubagentContext(root, true, true);
    const { signal } = child.abortController;
    manager.start(child, "wait", () => delay(5000, "finished", { signal }));
    return child;
  };
  const first = start();
  const second = start();
  start();
  assert.throws(start, /上限/);
  manager.cancel(first.agentId);
  assert.ok(!second.abortController.signal.aborted);
  await setImmediate();
  assert.match(manager.notifications[0], /cancelled/);
  manager.start(createSubagentContext(root, true, true), "fail", async () => { throw new Error("offline"); });
  await root.dispose();
  assert.ok(second.abortController.signal.aborted);
  assert.equal(root.session.board.jobs.length, 0);
  assert.equal(manager.notifications.filter((n) => n.includes("failed")).length, 1);
  assert.equal(manager.notifications.filter((n) => n.includes("cancelled")).length, 3);
});

test("a failed background run releases a persisted task for retry", async (t) => {
  const { currentAgent } = await import("../src/agent/runtime/agent-context.ts");
  const { TaskStore } = await import("../src/agent/tasks/task-store.ts");
  const root = mkdtempSync(join(tmpdir(), "task-retry-"));
  const config = { ...DEFAULT_CONFIG, taskMode: "task" };
  const client = { async streamMessage(messages) {
    if (currentAgent().depth) throw new Error("offline");
    return messages.length > 1 ? answer : {
      ...answer, stop_reason: "tool_use", content: [makeCall("agent", { task: "inspect", runInBackground: true })],
    };
  } };
  const agent = new Agent(client, createToolRegistry(config), root, 5, undefined, config);
  t.after(async () => {
    await agent.runtime.dispose();
    rmSync(root, { recursive: true, force: true });
  });
  await agent.run("run");
  await agent.runtime.session.background.wait(new AbortController().signal);
  const [task] = await new TaskStore(root).list();
  assert.equal(task.status, "pending");
  assert.equal(task.runner, undefined);
  assert.equal(task.assignee, undefined);
});

test("child cleanup runs in its own scope, including MCP callbacks, and abort only propagates downward", async () => {
  const { AgentContext, currentAgent } = await import("../src/agent/runtime/agent-context.ts");
  const { createSubagentContext } = await import("../src/agent/subagent/subagent-context.ts");
  const root = new AgentContext("/project", false);
  const child = createSubagentContext(root);
  const asyncChild = createSubagentContext(root, true, true);
  const closed = [];
  const mcp = { async close() { await setImmediate(); closed.push(currentAgent().agentId); } };
  child.registerCleanup(() => mcp.close());
  root.abortController.abort();
  assert.ok(child.abortController.signal.aborted);
  assert.ok(!asyncChild.abortController.signal.aborted);
  await child.dispose();
  await child.dispose();
  await asyncChild.dispose();
  assert.deepEqual(closed, [child.agentId]);
});

test("skill metadata and malformed headers have deterministic behavior", async () => {
  const { parseSkillFile } = await import("../src/agent/skills/skill-loader.ts");
  const simple = parseSkillFile("# Example\n\nDescription\n", "fallback");
  assert.equal(simple.name, "Example");
  assert.equal(simple.description, "Description");
  assert.equal(simple.mode, "inline");
  assert.throws(() => parseSkillFile("---\nname: example\n", "x"), /frontmatter/);
  assert.throws(() => parseSkillFile("---\nmode: unexpected\n---\nText", "x"), /未知技能模式/);
});
