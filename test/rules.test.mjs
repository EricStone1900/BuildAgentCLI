import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { findProjectRoot, initRulesFile, loadRules } from "../src/agent/rules.ts";

function fixture(t) {
  const workdir = mkdtempSync(join(tmpdir(), "jackcli-rules-"));
  t.after(() => rmSync(workdir, { recursive: true, force: true }));
  return workdir;
}

test("loads only global, nearest project, and current directory rules in order", async (t) => {
  const base = fixture(t);
  const root = join(base, "project");
  const cwd = join(root, "src", "feature");
  const config = join(base, ".jackcli");
  mkdirSync(cwd, { recursive: true });
  mkdirSync(config);
  writeFileSync(join(base, "package.json"), "{}");
  writeFileSync(join(root, ".git"), "gitdir: mock");
  writeFileSync(join(config, "RULES.md"), "  global rule\n");
  writeFileSync(join(root, "RULES.md"), "project rule");
  writeFileSync(join(root, "src", "RULES.md"), "ignored intermediate rule");
  writeFileSync(join(cwd, "RULES.md"), "local rule");
  assert.equal(await findProjectRoot(cwd), root);
  assert.equal(await findProjectRoot(base), base);
  assert.deepEqual(await loadRules(cwd, base), [
    { level: "global", path: join(config, "RULES.md"), content: "global rule" },
    { level: "project", path: join(root, "RULES.md"), content: "project rule" },
    { level: "local", path: join(cwd, "RULES.md"), content: "local rule" },
  ]);
  assert.deepEqual((await loadRules(root, base)).map(({ level }) => level), ["global", "project"]);
  writeFileSync(join(cwd, "RULES.md"), "\n  ");
  assert.deepEqual((await loadRules(cwd, base)).map(({ level }) => level), ["global", "project"]);
});

test("initializes the current directory exclusively and respects read-only mode", async (t) => {
  const cwd = fixture(t);
  const path = join(cwd, "RULES.md");
  assert.equal(await findProjectRoot(cwd), cwd);
  assert.deepEqual(await loadRules(cwd, cwd), []);
  assert.match(initRulesFile(cwd, true), /只读/);
  assert.equal(existsSync(path), false);
  assert.match(initRulesFile(cwd), /已创建/);
  assert.match(readFileSync(path, "utf8"), /## 开发与测试/);
  writeFileSync(path, "existing rules");
  assert.match(initRulesFile(cwd), /已存在/);
  assert.equal(readFileSync(path, "utf8"), "existing rules");
  assert.match(initRulesFile(join(cwd, "missing")), /无法创建.*\n.*ENOENT/);
});
