import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const { values } = parseArgs({
  options: { baseline: { type: "string" }, samples: { type: "string", default: "20" }, "no-tty": { type: "boolean" } },
});
const count = Number(values.samples);
if (!Number.isSafeInteger(count) || count < 1) throw new Error("--samples 必须是正整数");
const cwd = mkdtempSync(resolve(tmpdir(), "jackcli-benchmark-"));
const fixture = fileURLToPath(new URL("../test/fixtures/mock-deepseek.mjs", import.meta.url));
const ttyDriver = fileURLToPath(new URL("./benchmark-startup-tty.py", import.meta.url));
const entry = fileURLToPath(new URL("../dist/cli.mjs", import.meta.url));
const env = { ...process.env, CLI_PROFILE: "", MOCK_CONFIG_HOME: cwd, DS_API_KEY: "benchmark-key",
  MOCK_DEEPSEEK_RESPONSES: JSON.stringify([{ stop_reason: "end_turn", content: [{ type: "text", text: "benchmark-ok" }] }]) };
const scenarios = [
  ["version", ["--version"]],
  ["help", ["--help"]],
  ["agent help", ["agent", "--help"]],
  ["exec", ["exec", "true"]],
  ["chat idle", ["chat"], "exit\n"],
  ["agent idle", ["agent"], "exit\n"],
  ["agent first response (mock)", ["agent", "benchmark"]],
];

function run(executable, args, input, timeout = 20000) {
  const result = spawnSync(executable, args, { cwd, env, input, encoding: "utf8", timeout });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(result.stderr || `退出码 ${result.status}`);
  return result.stdout;
}

function summarize(name, samples) {
  samples.sort((a, b) => a - b);
  const mid = Math.floor(samples.length / 2);
  const p50 = samples.length % 2 ? samples[mid] : (samples[mid - 1] + samples[mid]) / 2;
  const p95 = samples[Math.ceil(samples.length * .95) - 1];
  return { scenario: name, min: samples[0].toFixed(1), p50: p50.toFixed(1), p95: p95.toFixed(1),
    max: samples.at(-1).toFixed(1) };
}

try {
  for (const [label, cli] of [
    ...(values.baseline ? [["baseline", resolve(values.baseline)]] : []), ["current", entry],
  ]) {
    console.log(`${label} · ${process.version} · ${count} runs · entry ${(statSync(cli).size / 1024).toFixed(1)} KiB · milliseconds`);
    const results = scenarios.map(([name, args, input]) => {
      const command = name.includes("(mock)") ? ["--import", fixture, cli, ...args] : [cli, ...args];
      const samples = Array.from({ length: count + 1 }, () => {
        const start = performance.now();
        run(process.execPath, command, input);
        return performance.now() - start;
      });
      return summarize(name, samples.slice(1));
    });
    if (process.platform !== "win32" && !values["no-tty"]) {
      const samples = JSON.parse(run("python3", [ttyDriver, process.execPath, cli, fixture, String(count)], undefined, (count + 1) * 17000));
      results.push(summarize("agent TTY welcome", samples.map(([welcome]) => welcome)));
      results.push(summarize("agent TTY first response (mock)", samples.map(([, response]) => response)));
    }
    console.table(results);
  }
} finally {
  rmSync(cwd, { recursive: true, force: true });
}
