import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { PassThrough } from "node:stream";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { stripVTControlCharacters } from "node:util";
import { transformSync } from "esbuild";
import { render } from "ink";
import { createElement } from "react";

const uiUrl = new URL("../src/ui/", import.meta.url).href;
const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.startsWith(uiUrl) && specifier.startsWith(".") && specifier.endsWith(".js")) {
      if (["./format-board.js", "./message.js", "./use-terminal-size.js", "./use-streaming.js"].includes(specifier)) {
        return nextResolve(specifier.slice(0, -3) + ".ts", context);
      }
      return nextResolve(specifier.slice(0, -3) + ".tsx", context);
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (!url.startsWith(uiUrl)) return nextLoad(url, context);
    const { code } = transformSync(readFileSync(new URL(url), "utf8"), {
      loader: url.endsWith(".tsx") ? "tsx" : "ts", jsx: "automatic",
    });
    return { format: "module", source: code, shortCircuit: true };
  },
});
const { TaskPanel } = await import("../src/ui/task-panel.tsx");
const { MessageList } = await import("../src/ui/message-list.tsx");
const { parseCodeBlocks } = await import("../src/ui/code-block.tsx");
const { messageFromOutput } = await import("../src/ui/message.ts");
const { StatusBar } = await import("../src/ui/status-bar.tsx");
const { Welcome } = await import("../src/ui/welcome.tsx");
const { useTerminalSize } = await import("../src/ui/use-terminal-size.ts");
const { useStreaming } = await import("../src/ui/use-streaming.ts");
hooks.deregister();

test("fenced code preserves indentation, language and surrounding text", () => {
  const input = ["段落", "````typescript", "  const x = 1;", "```", "````", "正文",
    "```sh", "echo ok", "```", "```unfinished", "  原文"].join("\n");
  assert.deepEqual(parseCodeBlocks(input), [
    { type: "text", content: "段落" },
    { type: "code", content: "  const x = 1;\n```", language: "typescript" },
    { type: "text", content: "正文" },
    { type: "code", content: "echo ok", language: "sh" },
    { type: "text", content: "```unfinished\n  原文" },
  ]);
});

test("the Ink message list appends each entry once and renders bounded tool previews", (t) => {
  const stdout = new PassThrough();
  const chunks = [];
  stdout.on("data", (chunk) => chunks.push(chunk.toString()));
  const list = (entries) => createElement(MessageList, {
    messages: entries.map((entry, id) => ({ ...entry, id, timestamp: 0 })),
  });
  const entries = [
    { type: "user", content: "第一轮提问" },
    messageFromOutput({ type: "tool_call", name: "read_file", input: { path: "甲".repeat(125) + "隐藏参数" } }),
    messageFromOutput({ type: "tool_result", name: "read_file", content: "一\n二\n三\n四\n五\n隐藏结果", isError: false }),
    messageFromOutput({ type: "tool_result", name: "missing", content: "没有此工具", isError: true }),
    messageFromOutput({ type: "tool_cancelled", toolUseId: "write", name: "file_write", content: "已取消" }),
    { type: "assistant", content: "第一轮回答\n```sh\n  echo OK\n```\n结尾\x1b[2J" },
  ];
  const instance = render(list(entries), { stdout, patchConsole: false });
  t.after(() => instance.unmount());
  instance.rerender(list([...entries, { type: "user", content: "第二轮提问" }]));

  const rawOutput = chunks.join("");
  const output = stripVTControlCharacters(rawOutput);
  const expected = ["❯ 第一轮提问", "⚡ read_file", "← read_file",
    "其余内容已省略", "✗ missing", "⊘ file_write · 已取消", "第一轮回答", "│   echo OK", "结尾", "❯ 第二轮提问"];
  let cursor = -1;
  for (const text of expected) {
    const index = output.indexOf(text, cursor + 1);
    assert.ok(index > cursor, `missing or out of order: ${text}\n${output}`);
    assert.equal(output.indexOf(text, index + text.length), -1, `repeated: ${text}`);
    cursor = index;
  }
  assert.doesNotMatch(rawOutput, /隐藏参数|隐藏结果|\x1b\[2J/);
  assert.equal(messageFromOutput({ type: "transcript", messages: [] }), undefined);
});

test("the Ink message list replaces the streaming row with one completed answer", (t) => {
  const stdout = new PassThrough();
  const frames = [];
  stdout.on("data", (chunk) => frames.push(stripVTControlCharacters(chunk.toString())));
  const content = "这是一段回答";
  const instance = render(createElement(MessageList, { messages: [], streamingText: content.slice(0, 3) }),
    { stdout, debug: true, patchConsole: false });
  t.after(() => instance.unmount());

  assert.match(frames.at(-1), /这是一▍/);
  assert.equal(messageFromOutput({ type: "text_delta", content }), undefined);
  const completed = messageFromOutput({ type: "text_done", content });
  instance.rerender(createElement(MessageList, { messages: [{ ...completed, id: 0, timestamp: 0 }] }));

  assert.equal(frames.at(-1).split(content).length - 1, 1);
  assert.doesNotMatch(frames.at(-1), /▍/);
  assert.equal(messageFromOutput({ type: "text_done", content: "" }), undefined);
});

test("the status bar adapts its details to terminal width and running state", async (t) => {
  const stdout = new PassThrough();
  stdout.columns = 105;
  let frame = "";
  stdout.on("data", (chunk) => { frame = stripVTControlCharacters(chunk.toString()); });
  function ResponsiveStatus({ isRunning }) {
    const { columns } = useTerminalSize();
    return createElement(StatusBar, {
      model: "test-model", messageCount: 12, toolCount: 4, readOnly: true, isRunning, columns,
    });
  }
  const status = (isRunning) => createElement(ResponsiveStatus, { isRunning });
  const instance = render(status(false), { stdout, debug: true, patchConsole: false });
  t.after(() => instance.unmount());
  assert.match(frame, /test-model │ 12 条消息 │ 4 个工具 │ 只读/);
  assert.match(frame, /↑↓ 历史.*Esc 退出/);

  await setImmediate();
  stdout.columns = 70;
  stdout.emit("resize");
  assert.match(frame, /test-model │ 12 条消息 │ 只读/);
  assert.doesNotMatch(frame, /4 个工具|Esc 退出/);

  stdout.columns = 48;
  stdout.emit("resize");
  instance.rerender(status(true));
  assert.match(frame, /test-model │ 只读/);
  assert.match(frame, /运行中/);
  assert.doesNotMatch(frame, /12 条消息|↑↓ 历史|Ctrl\+C/);
});

test("the welcome screen shows session metadata and condenses in a short terminal", (t) => {
  const stdout = new PassThrough();
  stdout.columns = 105;
  let frame = "";
  stdout.on("data", (chunk) => { frame = stripVTControlCharacters(chunk.toString()); });
  const welcome = (columns, rows) => createElement(Welcome, {
    cwd: "/workspace/demo", version: "0.1.0", model: "test-model",
    toolCount: 4, readOnly: true, columns, rows,
  });
  const instance = render(welcome(105, 30), { stdout, debug: true, patchConsole: false });
  t.after(() => instance.unmount());
  assert.match(frame, /JackCLI v0\.1\.0/);
  assert.match(frame, /\/workspace\/demo/);
  assert.match(frame, /test-model · 4 个工具 · 只读模式/);
  assert.match(frame, /\/help/);

  stdout.columns = 42;
  instance.rerender(welcome(42, 10));
  assert.match(frame, /JackCLI v0\.1\.0/);
  assert.doesNotMatch(frame, /╭|\/workspace\/demo/);
});

test("10,000 deltas are batched and a fallback clears pending previews", async (t) => {
  const stdout = new PassThrough();
  let stream;
  let renders = 0;
  function Probe() {
    stream = useStreaming(() => {});
    renders++;
    return null;
  }
  const instance = render(createElement(Probe), { stdout, debug: true, patchConsole: false });
  t.after(() => instance.unmount());
  stream.handle({ type: "stream_start" });
  for (let i = 0; i < 10000; i++) stream.handle({ type: "text_delta", content: "好" });
  assert.equal(stream.frame.text, "好");
  await new Promise((resolve) => setTimeout(resolve, 55));
  assert.equal(stream.frame.text, "好".repeat(10000));
  assert.ok(renders <= 5, String(renders));
  stream.handle({ type: "thinking_start", index: 1 });
  stream.handle({ type: "thinking_delta", index: 1, content: "示例" });
  stream.handle({ type: "thinking_done", index: 1, content: "示例" });
  stream.handle({ type: "tool_start", index: 2, name: "glob", id: "t" });
  stream.handle({ type: "tool_input_delta", index: 2, content: '{"pattern":' });
  stream.handle({ type: "tool_input_delta", index: 2, content: '"*.ts"}' });
  stream.handle({ type: "fallback", content: "中断" });
  await new Promise((resolve) => setTimeout(resolve, 55));
  assert.deepEqual(stream.frame, { text: "", thoughts: [] });
  assert.equal(stream.incomplete().length, 10000);
  stream.handle({ type: "text_done", content: "恢复" });
  assert.equal(stream.incomplete(), "");
});

test("task panel prioritizes active work and displays background progress in a short terminal", (t) => {
  const stdout = new PassThrough();
  let frame = "";
  stdout.on("data", (chunk) => { frame = stripVTControlCharacters(chunk.toString()); });
  const board = {
    items: [
      { status: "completed", content: "previous" },
      { status: "pending", content: "later" },
      { status: "in_progress", content: "current" },
    ],
    jobs: ["agent_1"],
  };
  const instance = render(createElement(TaskPanel, { rows: 11, board }), { stdout, debug: true, patchConsole: false });
  t.after(() => instance.unmount());
  assert.match(frame, /任务 1\/3[\s\S]*◉ current[\s\S]*另有 2 项[\s\S]*后台 agent_1/);
  assert.doesNotMatch(frame, /previous|later/);
});
