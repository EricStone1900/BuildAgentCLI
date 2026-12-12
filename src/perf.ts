let enabled = process.env.CLI_PROFILE === "1";
let recording = enabled;
let startupPrinted = false;
const checkpoints: { label: string; time: number }[] = [];
let requestStart: number | undefined;
let requestPrinted = false;

export function prepareProfile(candidate: boolean) {
  recording ||= candidate;
  if (recording) {
    process.once("exit", () => {
      if (!startupPrinted) finishStartup("cli_exit");
    });
  }
}

export function enableProfile() {
  enabled = true;
  recording = true;
}

export function profileCheckpoint(label: string) {
  if (recording) checkpoints.push({ label, time: performance.now() });
}

export function finishStartup(label: string) {
  if (!enabled || startupPrinted) return;
  profileCheckpoint(label);
  startupPrinted = true;
  printProfile("Startup Profile", checkpoints, 0);
}

export function beginFirstRequest() {
  if (!enabled || requestStart !== undefined) return;
  requestStart = performance.now();
  profileCheckpoint("first_request_start");
}

export function finishFirstRequest() {
  const origin = requestStart;
  if (origin === undefined || requestPrinted) return;
  requestPrinted = true;
  profileCheckpoint("first_request");
  printProfile("First Request Profile", checkpoints.filter(({ time }) => time >= origin), origin);
}

function printProfile(title: string, measures: typeof checkpoints, origin: number) {
  const lines = [title, "Checkpoint                       Total      Delta"];
  let previous = origin;
  for (const { label, time } of measures) {
    lines.push(`  ${label.padEnd(28)} ${(time - origin).toFixed(1).padStart(7)}ms  +${(time - previous).toFixed(1)}ms`);
    previous = time;
  }
  console.error(lines.join("\n"));
}
