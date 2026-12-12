#!/usr/bin/env node

import { createRequire } from "node:module";
import { enableProfile, finishStartup, prepareProfile, profileCheckpoint } from "./perf.js";

const args = process.argv.slice(2);
const separator = args.indexOf("--");
const profileCandidate = (separator < 0 ? args : args.slice(0, separator)).includes("--profile");
prepareProfile(profileCandidate);
profileCheckpoint("cli_entry");

const { version } = createRequire(import.meta.url)("../package.json") as { version: string };
const versionArgs = args.length === 2 && args.includes("--profile")
  ? args.filter((arg) => arg !== "--profile") : args;
profileCheckpoint("fast_path_done");
if (versionArgs.length === 1 && ["--version", "-V"].includes(versionArgs[0])) {
  if (profileCandidate) enableProfile();
  process.stdout.write(version + "\n");
  finishStartup("version_output");
} else {
  try {
    const { runProgram } = await import("./commands/program.js");
    profileCheckpoint("commander_loaded");
    await runProgram(version);
  } catch (error) {
    console.error(error instanceof Error ? error.message : "CLI 运行失败。");
    process.exitCode = 1;
  }
}
