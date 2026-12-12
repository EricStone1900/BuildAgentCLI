import { render } from "ink";
import { stdout } from "node:process";
import { emptyInputHistory } from "./input-history.js";
import { ReplScreen, type ReplScreenProps } from "./repl-screen.js";

export async function renderAgent(props: ReplScreenProps): Promise<void> {
  const inputHistory = { current: emptyInputHistory };
  let showWelcomeInitially = true;
  while (true) {
    let clearRequested = false;
    const instance = render(
      <ReplScreen {...props} showWelcomeInitially={showWelcomeInitially} inputHistory={inputHistory}
        onClear={() => { clearRequested = true; }} />,
      { exitOnCtrlC: false },
    );
    await instance.waitUntilExit();
    if (!clearRequested || process.exitCode) return;

    // A new Ink instance also discards the old Static output cache.
    stdout.write("\x1b[2J\x1b[H");
    showWelcomeInitially = false;
  }
}
