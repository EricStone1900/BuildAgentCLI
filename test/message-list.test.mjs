import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { PassThrough } from "node:stream";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { stripVTControlCharacters } from "node:util";
import { transformSync } from "esbuild";
import { render, Text } from "ink";
import { createElement } from "react";

const uiUrl = new URL("../src/ui/", import.meta.url).href;
const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.startsWith(uiUrl) && specifier.startsWith(".") && specifier.endsWith(".js")) {
      if (specifier === "./message.js") return nextResolve("./message.ts", context);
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
const { MessageList } = await import("../src/ui/message-list.tsx");
const { parseCodeBlocks } = await import("../src/ui/code-block.tsx");
const { messageFromOutput } = await import("../src/ui/message.ts");
const { StatusBar } = await import("../src/ui/status-bar.tsx");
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
    header: createElement(Text, null, "JackCLI 测试"),
    messages: entries.map((entry, id) => ({ ...entry, id, timestamp: 0 })),
  });
  const entries = [
    { type: "user", content: "第一轮提问" },
    messageFromOutput({ type: "tool_call", name: "read_file", input: { path: "甲".repeat(125) + "隐藏参数" } }),
    messageFromOutput({ type: "tool_result", name: "read_file", content: "一\n二\n三\n四\n五\n隐藏结果", isError: false }),
    messageFromOutput({ type: "tool_result", name: "missing", content: "没有此工具", isError: true }),
    { type: "assistant", content: "第一轮回答\n```sh\n  echo OK\n```\n结尾\x1b[2J" },
  ];
  const instance = render(list(entries), { stdout, patchConsole: false });
  t.after(() => instance.unmount());
  instance.rerender(list([...entries, { type: "user", content: "第二轮提问" }]));

  const rawOutput = chunks.join("");
  const output = stripVTControlCharacters(rawOutput);
  const expected = ["JackCLI 测试", "❯ 第一轮提问", "⚡ read_file", "← read_file",
    "其余内容已省略", "✗ missing", "第一轮回答", "│   echo OK", "结尾", "❯ 第二轮提问"];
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

test("the status bar adapts its details to terminal width and running state", async (t) => {
  const stdout = new PassThrough();
  stdout.columns = 105;
  let frame = "";
  stdout.on("data", (chunk) => { frame = stripVTControlCharacters(chunk.toString()); });
  const status = (isRunning) => createElement(StatusBar, {
    model: "test-model", messageCount: 12, toolCount: 4, readOnly: true, isRunning,
  });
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
  assert.match(frame, /运行中.*Ctrl\+C 中断并退出/);
  assert.doesNotMatch(frame, /12 条消息|↑↓ 历史/);
});
