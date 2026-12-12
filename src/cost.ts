type Usage = Partial<Record<"input_tokens" | "output_tokens" | "cache_read_input_tokens" |
  "cache_creation_input_tokens", number | null>>;

export function getTokenUsage({ usage }: { usage: Usage }) {
  const cacheHitTokens = usage.cache_read_input_tokens ?? 0;
  const cacheMissTokens = (usage.input_tokens ?? 0) + (usage.cache_creation_input_tokens ?? 0);
  return { inputTokens: cacheHitTokens + cacheMissTokens, cacheHitTokens, outputTokens: usage.output_tokens ?? 0 };
}

export function mergeErrorUsage(error: unknown, usage: Usage = {}): Usage | undefined {
  // DeepSeek can attach cumulative usage to a terminal SSE error.
  if (!error || typeof error !== "object" || !("usage" in error) ||
      !error.usage || typeof error.usage !== "object") return;
  const next = { ...usage };
  let received = false;
  for (const field of ["input_tokens", "output_tokens", "cache_read_input_tokens", "cache_creation_input_tokens"] as const) {
    const value = (error.usage as Usage)[field];
    if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0) {
      next[field] = value;
      received = true;
    }
  }
  return received ? next : undefined;
}

// CNY per million tokens at off-peak rates. Peak rates are twice these values.
// https://api-docs.deepseek.com/zh-cn/quick_start/pricing/ (2026-12-12)
function pricingFor(model: string) {
  if (model === "deepseek-v4-pro" || model.startsWith("claude-opus")) {
    return { hit: 0.15, miss: 4.5, output: 13.5 };
  }
  if (["deepseek-flash", "deepseek-v4-flash", "deepseek-v4-flash-vision-exp"].includes(model) ||
      model.startsWith("claude")) {
    return { hit: 0.02, miss: 1, output: 4 };
  }
}

function costRange(offPeak: number | undefined): string {
  if (offPeak === undefined) return "未知（缺少模型定价）";
  if (offPeak === 0) return "¥0";
  return `¥${offPeak.toFixed(8)}–¥${(offPeak * 2).toFixed(8)}`;
}

export class CostTracker {
  private responses = 0;
  private input = 0;
  private cacheHits = 0;
  private output = 0;

  constructor(private readonly model: string) {}

  record({ inputTokens, cacheHitTokens, outputTokens }: ReturnType<typeof getTokenUsage>) {
    this.responses++;
    this.input += inputTokens;
    this.cacheHits += cacheHitTokens;
    this.output += outputTokens;
  }

  private estimate(inputTokens = this.input, cacheHits = this.cacheHits, outputTokens = this.output) {
    const rates = pricingFor(this.model);
    if (!rates) return {};
    const input = (cacheHits * rates.hit + (inputTokens - cacheHits) * rates.miss) / 1_000_000;
    const output = outputTokens * rates.output / 1_000_000;
    return { input, output, total: input + output };
  }

  summary(pending?: ReturnType<typeof getTokenUsage>): string {
    const input = this.input + (pending?.inputTokens ?? 0);
    const output = this.output + (pending?.outputTokens ?? 0);
    const hits = this.cacheHits + (pending?.cacheHitTokens ?? 0);
    return `[会话累计 · 输入 ${input} tokens | 输出 ${output} tokens | 预估费用 ${costRange(this.estimate(input, hits, output).total)}]`;
  }

  describe(): string {
    const cost = this.estimate();
    const hitRate = this.input ? `${(100 * this.cacheHits / this.input).toFixed(1)}%` : "—";
    return [
      "[会话成本]",
      `模型 ${this.model} | 已返回用量的 API 请求 ${this.responses} 次`,
      `输入 ${this.input} tokens（缓存命中 ${this.cacheHits}，未命中 ${this.input - this.cacheHits}，命中率 ${hitRate}）`,
      `输出 ${this.output} tokens | 合计 ${this.input + this.output} tokens`,
      `预估输入费用 ${costRange(cost.input)} | 预估输出费用 ${costRange(cost.output)}`,
      `预估总费用 ${costRange(cost.total)}（人民币，空闲至高峰费率）`,
    ].join("\n");
  }
}
