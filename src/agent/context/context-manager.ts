import type { AppConfig } from "../../config.js";
import { toChatReply, type createDeepSeekClient, type RequestOptions } from "../../deepseek.js";
import type { AgentMessage } from "../messages.js";
import type { OnOutput } from "../output.js";
import { rebuild, splitHistory, summaryInput, summaryPrompt } from "./compact.js";
import { CompactState } from "./compact-state.js";
import { microcompact } from "./micro-compact.js";
import { isPromptTooLong, PromptTooLongError } from "./reactive-compact.js";
import { estimate, estimateHistory, thresholds } from "./token-estimator.js";
import { ContentReplacementState } from "./tool-result-budget.js";

export type AgentClient = Pick<ReturnType<typeof createDeepSeekClient>, "streamMessage" | "completeMessage">;

export class ContextManager {
  readonly budget = new ContentReplacementState();
  readonly state = new CompactState();
  readonly limits;
  private readonly calibration = new WeakMap<AgentMessage, number>();

  constructor(readonly config: AppConfig, output: number) {
    this.limits = thresholds(config.contextWindowTokens, config.autoCompactBuffer, output);
  }

  // Only carry forward positive estimation errors on an unchanged prefix.
  calibrate(message: AgentMessage, actual: number, sent: AgentMessage[], overhead: number) {
    this.calibration.set(message, Math.max(0, actual - estimateHistory(sent, overhead)));
  }

  private count(messages: AgentMessage[], overhead: number) {
    const last = messages.findLast((m) => m.type === "assistant");
    return estimateHistory(messages, overhead) + (last ? this.calibration.get(last) ?? 0 : 0);
  }

  describe(messages: AgentMessage[], overhead: number) {
    const tokens = this.count(messages, overhead);
    const window = this.config.contextWindowTokens;
    const state = this.state;
    return [
      "[上下文状态]",
      `当前估算 ${tokens} / ${window} tokens（${(tokens / window * 100).toFixed(1)}%）`,
      `微压缩阈值 ${this.limits.micro} | 自动压缩阈值 ${this.limits.auto}`,
      `微压缩 ${state.microCompactions} 次 | 摘要压缩 ${state.totalCompactions} 次 | 累计释放约 ${state.totalTokensSaved} tokens`,
      `持久化结果 ${this.budget.storage.count} 个 | 熔断状态 ${state.open ? "已开启" : "正常"}（连续失败 ${state.consecutiveFailures} 次）`,
    ].join("\n");
  }

  async prepare(messages: AgentMessage[], overhead: number, client: AgentClient, options: RequestOptions,
    reactive: boolean, signal?: AbortSignal, output?: OnOutput): Promise<AgentMessage[]> {
    const report = (content: string) => output?.({ type: "compact_status", content });
    const { state, limits, config } = this;
    let before = this.count(messages, overhead);
    if (!reactive && before < limits.micro) return messages;
    const cleaned = microcompact(messages, reactive ? 1 : config.microCompactKeepRecent,
      (item) => this.budget.pathFor(item));
    const lastGroup = cleaned.at(-1);
    if (reactive && lastGroup?.type === "tool_result") {
      const content = await this.budget.emergency(lastGroup.content, config,
        (content) => output?.({ type: "budget_status", content }), signal);
      cleaned[cleaned.length - 1] = { ...lastGroup, content };
    }
    const saved = estimateHistory(messages, overhead) - estimateHistory(cleaned, overhead);
    if (saved > 0) {
      state.microCompactions++;
      state.totalTokensSaved += saved;
      // Invalidate the usage calibration without mutating the rollback snapshot.
      const last = cleaned.findLastIndex((m) => m.type === "assistant");
      if (last >= 0) cleaned[last] = { ...cleaned[last] };
      report(`[微压缩] 缩短工具结果，释放约 ${saved} tokens。`);
      before = this.count(cleaned, overhead);
    }
    if (!reactive && before < limits.auto) return cleaned;
    const parts = splitHistory(cleaned, reactive);
    if (!parts || state.open) {
      if (reactive && saved <= 0) throw new PromptTooLongError();
      return cleaned;
    }

    signal?.throwIfAborted();
    const label = reactive ? "响应式压缩" : "自动压缩";
    report(`[${label}] 当前约 ${before} tokens，正在生成摘要…`);
    try {
      const summaryMaxTokens = Math.min(8192, Math.floor(config.contextWindowTokens / 2));
      const available = Math.min(limits.auto, config.contextWindowTokens - summaryMaxTokens - 256);
      let budget = reactive ? Math.floor(available * 0.7) : available;
      let input = summaryInput(parts.older, budget);
      const summarize = () => client.completeMessage(
        [{ role: "user", content: input }], signal, undefined,
        { ...options, summaryMaxTokens, systemPrompt: summaryPrompt },
      );
      const response = await summarize().catch((error) => {
        signal?.throwIfAborted();
        if (!isPromptTooLong(error)) throw error;
        budget = Math.floor(Math.min(estimate(input), budget) / 3);
        const shorter = summaryInput(parts.older, budget);
        if (!shorter || shorter.length >= input.length) throw error;
        input = shorter;
        return summarize();
      });
      signal?.throwIfAborted();
      const summary = toChatReply(response);
      if (summary.stopReason !== "end_turn") throw new Error("摘要未完成");
      const next = rebuild(summary.text.trim(), parts.recent);
      const after = estimateHistory(next, overhead);
      if (after >= estimateHistory(cleaned, overhead)) throw new Error("摘要未节省空间");
      state.success(before - after);
      report(`[${label}] ${before} → ${after} tokens。`);
      return next;
    } catch {
      signal?.throwIfAborted();
      state.consecutiveFailures++;
      report(`[${label}] 压缩失败（${state.consecutiveFailures}/3），保留原上下文。`);
      if (state.open) report("[压缩熔断] 暂停本会话的模型摘要请求。");
      if (reactive && saved <= 0) throw new PromptTooLongError();
      return cleaned;
    }
  }
}
