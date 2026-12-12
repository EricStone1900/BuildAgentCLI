import assert from "node:assert/strict";
import { test } from "node:test";
import { createCommandRouter } from "../src/ui/commands.ts";

test("REPL help reflects the available commands and their aliases", () => {
  const route = createCommandRouter(new Map([["/tools", () => "可用工具 4 个"]]));
  const help = route("/help");
  assert.equal(help.type, "message");
  assert.match(help.content, /\/help.*查看帮助/);
  assert.match(help.content, /\/tools.*查看可用工具/);
  assert.match(help.content, /\/exit.*\/quit.*退出会话/);
  assert.doesNotMatch(help.content, /\/cost/);
  assert.deepEqual(route("/tools"), { type: "message", content: "可用工具 4 个" });
});

test("REPL identifies clear and exit while leaving other prompts for the agent", () => {
  const route = createCommandRouter(new Map());
  assert.deepEqual(route("/clear"), { type: "clear" });
  for (const alias of ["/exit", "/quit", "exit", "EXIT"]) {
    assert.deepEqual(route(alias), { type: "exit" });
  }
  for (const text of ["你好", "/workspace/src", "/unknown", "/clear something"]) {
    assert.equal(route(text), undefined);
  }
});

test("REPL advertises and dispatches local rule commands", () => {
  let initialized = false;
  const route = createCommandRouter(new Map([
    ["/rules", () => initialized ? "已加载 1 个文件" : "已加载 0 个文件"],
    ["/init", () => { initialized = true; return "已创建规则文件"; }],
  ]));
  assert.match(route("/help").content, /\/rules.*规则文件[\s\S]*\/init.*RULES.md/);
  assert.equal(route("/rules").content, "已加载 0 个文件");
  assert.equal(route("/init").content, "已创建规则文件");
  assert.equal(route("/rules").content, "已加载 1 个文件");
});
