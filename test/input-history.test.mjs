import assert from "node:assert/strict";
import { test } from "node:test";
import { emptyInputHistory, updateInputHistory } from "../src/ui/input-history.ts";

test("history clamps at the oldest input and restores the draft after the newest", () => {
  let state = emptyInputHistory;
  const step = (action) => {
    state = updateInputHistory(state, action);
    return state.input;
  };

  assert.equal(step({ type: "previous" }), "");
  step({ type: "submit", input: "第一轮" });
  step({ type: "submit", input: "/tools" });
  step({ type: "edit", input: "我的草稿" });
  assert.equal(step({ type: "previous" }), "/tools");
  assert.equal(step({ type: "previous" }), "第一轮");
  assert.equal(step({ type: "previous" }), "第一轮");
  assert.equal(step({ type: "next" }), "/tools");
  assert.equal(step({ type: "next" }), "我的草稿");
  assert.equal(step({ type: "next" }), "我的草稿");
});

test("editing a recalled entry preserves the original and consecutive submissions deduplicate", () => {
  let state = updateInputHistory(emptyInputHistory, { type: "submit", input: "原来的问题" });
  state = updateInputHistory(state, { type: "submit", input: "原来的问题" });
  state = updateInputHistory(state, { type: "previous" });
  state = updateInputHistory(state, { type: "edit", input: "修改后的问题" });
  assert.equal(state.index, -1);
  assert.deepEqual(state.entries, ["原来的问题"]);
  state = updateInputHistory(state, { type: "submit", input: state.input });
  assert.deepEqual(state.entries, ["原来的问题", "修改后的问题"]);
  assert.equal(state.input, "");
});
