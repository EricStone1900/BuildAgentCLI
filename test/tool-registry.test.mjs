import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { transformSync } from "esbuild";

// Source imports use the emitted .js paths. Resolve them to TypeScript in this test.
const sourceUrl = new URL("../src/", import.meta.url).href;
const hooks = registerHooks({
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
const [{ Agent }, { ToolRegistry }, { buildTool }, { createDefaultTools }, { createDeepSeekClient }, { DEFAULT_CONFIG }] = await Promise.all([
  import("../src/agent/agent.ts"),
  import("../src/agent/tool-registry.ts"),
  import("../src/agent/tool.ts"),
  import("../src/agent/tools.ts"),
  import("../src/deepseek.ts"),
  import("../src/config.ts"),
]);
hooks.deregister();

const defaultTools = createDefaultTools(DEFAULT_CONFIG);
const answer = {
  stop_reason: "end_turn",
  content: [{ type: "text", text: "完成" }],
  usage: { input_tokens: 5, output_tokens: 2 },
};
const makeCall = (name, input = {}) => ({ type: "tool_use", id: "call_1", name, input });
const schema = { description: "Test tool.", input_schema: { type: "object", properties: {} } };

test("agent advertises and calls an injected tool once even when the next model request retries", async (t) => {
  const notice = "\n[内容已截断，原始长度 10002 字符]";
  const prefix = "x".repeat(10_000 - notice.length - 1);
  const output = prefix + "😀" + "x".repeat(10_002 - prefix.length - 2);
  const controller = new AbortController();
  const cwd = tmpdir();
  const call = t.mock.fn(async () => output);
  const tool = buildTool({ name: "custom_tool", schema, call });
  const requests = [];
  const responses = [
    Response.json({ ...answer, stop_reason: "tool_use", content: [makeCall(tool.name)] }),
    Response.json({ error: { message: "unavailable" } }, { status: 503, headers: { "retry-after": "0" } }),
    Response.json(answer),
  ];
  t.mock.method(globalThis, "fetch", async (_url, { body }) => {
    requests.push(JSON.parse(body));
    return responses.shift();
  });

  const client = createDeepSeekClient({ model: "deepseek-chat", apiKey: "test-key" });
  const agent = new Agent(client, new ToolRegistry([tool]), cwd);
  assert.equal(await agent.run("检查", controller.signal), "完成");
  assert.equal(call.mock.callCount(), 1);
  assert.deepEqual(call.mock.calls[0].arguments, [{}, { cwd, abortSignal: controller.signal }]);
  assert.deepEqual(requests[0].tools, [{ name: tool.name, ...schema }]);
  assert.deepEqual(requests[1], requests[2]);
  assert.deepEqual(requests[2].messages.at(-1), {
    role: "user",
    content: [{ type: "tool_result", tool_use_id: "call_1", content: prefix + notice }],
  });
});

test("read_file resolves the same relative path against each injected working directory", async (t) => {
  const registry = new ToolRegistry(defaultTools);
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
  const [tool] = defaultTools;
  assert.throws(() => new ToolRegistry([tool, tool]), /工具重复注册：get_working_directory/);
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

  const registry = new ToolRegistry(defaultTools);
  const result = await registry.execute(makeCall("read_file", { path: "link/../example.txt" }), { cwd });
  assert.equal(result.content, "target file");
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
      if (abortSignal === first.signal) first.abort(reason);
      return "ok";
    },
  });
  const requests = [];
  const agent = new Agent({
    async completeMessage(messages) {
      requests.push(messages);
      if (messages.at(-1).role === "user" && typeof messages.at(-1).content === "string") {
        return { ...answer, stop_reason: "tool_use", content: [makeCall(tool.name)] };
      }
      return answer;
    },
  }, new ToolRegistry([tool]), tmpdir());

  await assert.rejects(agent.run("取消", first.signal), (error) => error === reason);
  assert.equal(await agent.run("继续", second.signal), "完成");
  assert.deepEqual(signals, [first.signal, second.signal]);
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
    async completeMessage(messages) {
      requests.push(messages);
      if (requests.length > 1) return answer;
      return {
        ...answer,
        stop_reason: "tool_use",
        content: [makeCall("bash", { command: "trap 'wait; exit 0' TERM; sh child.sh & wait" })],
      };
    },
  }, new ToolRegistry(createDefaultTools({ ...DEFAULT_CONFIG, shellTimeoutMs: 5_000 })), cwd);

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
