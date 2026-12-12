import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const cli = fileURLToPath(new URL("../dist/cli.mjs", import.meta.url));
const mock = new URL("./fixtures/mock-deepseek.mjs", import.meta.url).href;

function fixture(t) {
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), "jackcli-startup-")));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const guard = join(cwd, "guard.mjs");
  writeFileSync(guard, `
import { registerHooks } from "node:module";
const blocked = JSON.parse(process.env.TEST_BLOCKED_IMPORTS);
registerHooks({
  resolve(specifier, context, next) {
    if (blocked.includes(specifier)) throw new Error("unexpected import " + specifier);
    return next(specifier, context);
  },
});
`);
  const env = { ...process.env, MOCK_CONFIG_HOME: cwd, CLI_PROFILE: "", DS_API_KEY: "mock-key",
    MOCK_DEEPSEEK_RESPONSES: JSON.stringify(Array.from({ length: 2 }, () => ({
      stop_reason: "end_turn", content: [{ type: "text", text: "OK" }],
    }))) };
  return {
    cwd,
    run(args, { input, blocked = [], profile = "", preload = guard } = {}) {
      const result = spawnSync(process.execPath, ["--import", mock, "--import", preload, cli, ...args], {
        cwd, input, encoding: "utf8", timeout: 5000,
        env: { ...env, CLI_PROFILE: profile, TEST_BLOCKED_IMPORTS: JSON.stringify(blocked) },
      });
      assert.ifError(result.error);
      assert.equal(result.status, 0, result.stderr);
      return result;
    },
  };
}

const heavy = ["@anthropic-ai/sdk", "ink", "react", "node:worker_threads"];

test("version and help load no AI modules, even with invalid project config", (t) => {
  const { cwd, run } = fixture(t);
  writeFileSync(join(cwd, ".jackcli.json"), "invalid");
  for (const flag of ["--version", "-V"]) {
    const result = run([flag], { blocked: [...heavy, "commander", "node:fs/promises"] });
    assert.match(result.stdout, /^\d+\.\d+\.\d+\n$/);
    assert.equal(result.stderr, "");
  }
  for (const args of [["--help"], ["agent", "--help"], ["exec", "--help"]]) {
    const result = run(args, { blocked: [...heavy, "node:fs/promises"] });
    assert.match(result.stdout, /Usage: jackcli/);
  }
});

test("exec, idle chat and idle Agent defer unrelated dependencies", (t) => {
  const { run } = fixture(t);
  assert.equal(run(["exec", "printf exec-ok"], { blocked: heavy }).stdout, "exec-ok");
  assert.equal(run(["chat"], { input: "/cost\nexit\n", blocked: heavy }).stdout, "");
  const agent = run(["agent", "--profile"], { input: "/prompt\n/cost\nexit\n",
    blocked: ["@anthropic-ai/sdk", "ink", "react"] });
  assert.match(agent.stderr, /prefetch_start[\s\S]*prefetch_done[\s\S]*config_resolved[\s\S]*conversation_ready/);
  assert.match(agent.stderr, /会话成本/);
  assert.doesNotMatch(agent.stderr, /client_ready|mock request/);
});

test("profile stays on stderr and reports first-request initialization once", (t) => {
  const { run } = fixture(t);
  const version = run(["--version", "--profile"], { blocked: [...heavy, "commander"] });
  assert.match(version.stdout, /^\d+\.\d+\.\d+\n$/);
  assert.match(version.stderr, /Startup Profile[\s\S]*version_output/);
  const literal = run(["ask", "--", "--version"], { blocked: heavy.slice(1) });
  assert.equal(literal.stdout, "OK\n");
  assert.match(literal.stderr, /"content":"--version"/);
  const chat = run(["chat"], { input: "first\nsecond\nexit\n", profile: "1", blocked: heavy.slice(1) });
  assert.equal(chat.stdout, "OK\nOK\n");
  assert.match(chat.stderr, /conversation_ready[\s\S]*First Request Profile[\s\S]*sdk_loaded[\s\S]*client_ready/);
  assert.equal([...chat.stderr.matchAll(/client_ready/g)].length, 1);
});

test("config prefetch starts all independent reads and stops at the nearest project config", (t) => {
  const { cwd, run } = fixture(t);
  mkdirSync(join(cwd, ".jackcli"));
  writeFileSync(join(cwd, ".jackcli", "config.json"), '{"maxTurns":7}');
  writeFileSync(join(cwd, ".jackcli.json"), '{"maxTurns":6}');
  writeFileSync(join(cwd, ".env"), "JACKCLI_MAX_TURNS=5");
  const preload = join(cwd, "concurrent.mjs");
  writeFileSync(preload, `
import { createRequire, syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
const paths = [
  join(process.cwd(), ".jackcli", "config.json"),
  join(process.cwd(), ".jackcli.json"),
  join(process.cwd(), ".env"),
];
const fs = createRequire(import.meta.url)("node:fs/promises");
const read = fs.readFile;
const started = new Set();
let release;
const allStarted = new Promise((resolve) => { release = resolve; });
const timer = setTimeout(() => release(), 500);
fs.readFile = async (file, ...args) => {
  if (!paths.includes(file)) return read(file, ...args);
  if (started.has(file)) throw new Error("duplicate configuration read");
  started.add(file);
  if (started.size === paths.length) {
    clearTimeout(timer);
    release();
  }
  await allStarted;
  if (started.size !== paths.length) throw new Error("configuration reads did not overlap");
  return read(file, ...args);
};
syncBuiltinESMExports();
`);
  const result = run(["agent", "--max-turns", "4"], { input: "/config\nexit\n", preload });
  assert.match(result.stderr, /maxTurns = 4（CLI --max-turns）/);
});
