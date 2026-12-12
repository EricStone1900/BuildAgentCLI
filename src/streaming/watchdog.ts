export class StreamFailure extends Error {}

export function watchStream(abort: () => void, timeoutMs = 60_000) {
  let timer: ReturnType<typeof setTimeout>;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new StreamFailure("流式响应超时"));
      abort();
    }, timeoutMs);
  });
  return {
    timeout,
    reset: () => timer.refresh(),
    dispose: () => clearTimeout(timer),
  };
}
