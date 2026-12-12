import { render } from "ink";
import { App, type AppProps } from "./app.js";

export async function renderAgent(props: AppProps): Promise<void> {
  const instance = render(<App {...props} />, { exitOnCtrlC: false });
  await instance.waitUntilExit();
}
