export class PromptTooLongError extends Error {
  constructor() {
    super("DeepSeek 输入超过上下文窗口，请缩短输入或开启新会话。");
  }
}

export function isPromptTooLong(error: unknown): boolean {
  if (error instanceof PromptTooLongError) return true;
  if (!(error instanceof Error)) return false;
  const { status, error: body } = error as Error & { status?: number; error?: unknown };
  if (status !== undefined && ![400, 413, 422].includes(status)) return false;
  const pattern = /prompt[ _-](?:is[ _-])?too[ _-]long|context_length_exceeded|maximum context length|input.{0,40}exceeds.{0,30}context window/i;
  return pattern.test(error.message) || pattern.test(JSON.stringify(body ?? {}));
}
