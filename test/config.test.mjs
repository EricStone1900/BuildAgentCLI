import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const cli = fileURLToPath(new URL("../dist/cli.mjs", import.meta.url));
const mock = new URL("./fixtures/mock-deepseek.mjs", import.meta.url);
const configEnv = ["MODEL_NAME", "JACKCLI_SYSTEM_PROMPT", "JACKCLI_MAX_TURNS", "JACKCLI_SHELL_TIMEOUT_MS", "JACKCLI_SHELL_MAX_OUTPUT_BYTES", "DS_API_KEY"];

function setup(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "jackcli-config-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = join(root, "home");
  const project = join(root, "project");
  const cwd = join(project, "nested");
  mkdirSync(join(home, ".jackcli"), { recursive: true });
  mkdirSync(cwd, { recursive: true });
  const globalFile = join(home, ".jackcli", "config.json");
  const projectFile = join(project, ".jackcli.json");
  const envFile = join(cwd, ".env");
  const env = { ...process.env, MOCK_CONFIG_HOME: home };
  for (const name of configEnv) delete env[name];

  function run(args = ["chat"], { input = "/config\nexit\n", variables = {}, responses = [] } = {}) {
    const result = spawnSync(process.execPath, ["--import", mock.href, cli, ...args], {
      cwd, input, encoding: "utf8", timeout: 10_000,
      env: { ...env, ...variables, MOCK_DEEPSEEK_RESPONSES: JSON.stringify(responses) },
    });
    assert.ifError(result.error);
    return result;
  }

  return { run, cwd, globalFile, projectFile, envFile };
}

test("/config reports the five-layer precedence, per-field inheritance and nearest project file", (t) => {
  const { run, cwd, globalFile, projectFile, envFile } = setup(t);
  function expectConfig(result, ...lines) {
    assert.equal(result.status, 0, result.stderr);
    assert.doesNotMatch(result.stderr, /\[mock request\]|test-secret/);
    for (const line of lines) assert.ok(result.stderr.includes(line), result.stderr);
  }

  expectConfig(run(), 'model = "deepseek-flash"（默认值）', "maxTurns = 10（默认值）");
  writeFileSync(globalFile, JSON.stringify({ model: "global", maxTurns: 5, systemPrompt: "from global" }));
  expectConfig(run(), `model = "global"（${globalFile}）`);
  writeFileSync(projectFile, JSON.stringify({ model: "project", maxTurns: 4 }));
  expectConfig(run(), `model = "project"（${projectFile}）`, `systemPrompt = "from global"（${globalFile}）`);
  writeFileSync(envFile, "MODEL_NAME=dotenv\nDS_API_KEY=test-secret\n");
  expectConfig(run(), `model = "dotenv"（${envFile}（MODEL_NAME））`);
  const variables = { MODEL_NAME: "environment", JACKCLI_MAX_TURNS: "3" };
  expectConfig(run(["chat"], { variables }), 'model = "environment"（环境变量 MODEL_NAME）');
  expectConfig(run(["agent", "--model", "cli", "--max-turns", "2", "--system", ""], { variables }),
    'model = "cli"（CLI --model）', "maxTurns = 2（CLI --max-turns）", 'systemPrompt = ""（CLI --system）');

  const nearest = join(cwd, ".jackcli.json");
  writeFileSync(nearest, JSON.stringify({ shellTimeoutMs: 100 }));
  expectConfig(run(), `maxTurns = 5（${globalFile}）`, `shellTimeoutMs = 100（${nearest}）`);
});

test("configuration errors name the invalid source and field", (t) => {
  const { run, projectFile } = setup(t);
  for (const [contents, message] of [
    ["{", /无效 JSON/],
    ["[]", /JSON 对象/],
    ['{"maxTurn":3}', /未知字段 maxTurn/],
    ['{"maxTurns":"3"}', /maxTurns.*整数/],
    ['{"shellTimeoutMs":2147483648}', /shellTimeoutMs.*整数/],
  ]) {
    writeFileSync(projectFile, contents);
    const result = run();
    assert.equal(result.status, 1);
    assert.ok(result.stderr.includes(projectFile));
    assert.match(result.stderr, message);
  }
  writeFileSync(projectFile, "{}");
  const envError = run(["agent"], { variables: { JACKCLI_MAX_TURNS: "3abc" } });
  assert.equal(envError.status, 1);
  assert.match(envError.stderr, /环境变量 JACKCLI_MAX_TURNS.*maxTurns.*整数/);
  const cliError = run(["exec", "--max-output-bytes", "0", "true"]);
  assert.equal(cliError.status, 1);
  assert.match(cliError.stderr, /CLI --max-output-bytes.*shellMaxOutputBytes.*整数/);
});

test("effective model, system prompt and maxTurns reach the agent", (t) => {
  const { run, projectFile, envFile } = setup(t);
  writeFileSync(projectFile, JSON.stringify({ model: "project-model", systemPrompt: "project prompt", maxTurns: 3 }));
  writeFileSync(envFile, "DS_API_KEY=test-secret\n");
  const result = run(["agent", "--max-turns", "1", "读取工作目录"], {
    responses: [{ stop_reason: "tool_use", content: [{ type: "tool_use", name: "get_working_directory", id: "call_1", input: {} }] }],
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /已达到 1 轮模型请求上限/);
  const requests = [...result.stderr.matchAll(/^\[mock request\] (.+)$/gm)];
  assert.equal(requests.length, 1);
  const request = JSON.parse(requests[0][1]);
  assert.equal(request.model, "project-model");
  assert.equal(request.system, "project prompt");
});

test("exec applies configured timeout and output limits with CLI overrides", { skip: process.platform === "win32" }, (t) => {
  const { run, projectFile } = setup(t);
  writeFileSync(projectFile, JSON.stringify({ shellTimeoutMs: 75, shellMaxOutputBytes: 3 }));
  const truncated = run(["exec", "printf 'abcdef'; printf 'uvwxyz' >&2"]);
  assert.equal(truncated.status, 0, truncated.stderr);
  assert.match(truncated.stdout, /^abc\n\[输出已截断\]/);
  assert.match(truncated.stderr, /^uvw\n\[输出已截断\]/);

  const override = run(["exec", "--max-output-bytes", "6", "printf abcdef"]);
  assert.equal(override.status, 0);
  assert.equal(override.stdout, "abcdef");

  const timedOut = run(["exec", "sleep 2"]);
  assert.equal(timedOut.status, 124, timedOut.stderr);
  assert.match(timedOut.stderr, /命令超过 75 毫秒/);
});
