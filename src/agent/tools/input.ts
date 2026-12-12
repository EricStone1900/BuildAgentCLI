export function fields(input: unknown, allowed: string[]): Record<string, unknown> {
  if (!input || typeof input !== "object" || Array.isArray(input) ||
      Object.keys(input).some((key) => !allowed.includes(key))) {
    throw new Error(`参数必须为对象，仅支持 ${allowed.join(", ")}。`);
  }
  return input as Record<string, unknown>;
}

export function nonempty(value: unknown, name: string): string {
  if (typeof value !== "string" || !value.trim()) throw new Error(`${name} 必须是非空字符串。`);
  return value.trim();
}

export function flag(value: unknown, fallback = false): boolean {
  if (value === undefined) return fallback;
  if (typeof value !== "boolean") throw new Error("需要布尔值。");
  return value;
}
