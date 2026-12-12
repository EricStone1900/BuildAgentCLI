export async function runUntilInterrupted(message: string, run: (signal: AbortSignal) => Promise<void>) {
  const controller = new AbortController();
  const interrupt = () => controller.abort();
  process.on("SIGINT", interrupt);

  try {
    await run(controller.signal);
  } catch (error) {
    if (!controller.signal.aborted) throw error;
    console.error(message);
    process.exitCode = 130;
  } finally {
    process.off("SIGINT", interrupt);
  }
}
