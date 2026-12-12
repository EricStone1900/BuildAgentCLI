import type { AppConfig } from "../../config.js";
import type { ToolResult } from "../messages.js";
import { charCount, prefix, ResultStorage } from "./tool-result-storage.js";

// Identity is scoped to the actual result, not a provider ID reused in another
// turn. Weak keys let the GC reclaim decisions when a group leaves history.
export class ContentReplacementState {
  private readonly replacements = new WeakMap<ToolResult, ToolResult>();
  private readonly paths = new WeakMap<ToolResult, string>();
  readonly storage = new ResultStorage();

  pathFor(item: ToolResult) {
    return this.paths.get(item);
  }

  // A rejected prompt has no reusable new prefix. Shrink only its latest group,
  // keeping existing disk references and the original tool call order.
  async emergency(results: ToolResult[], config: AppConfig, report: (text: string) => void, signal?: AbortSignal) {
    const fresh = results.map((item) => {
      const path = this.paths.get(item);
      if (!path) return { ...item };
      const compact = { ...item, content: `[完整结果见 ${path}]` };
      this.paths.set(compact, path);
      return compact;
    });
    return this.apply(fresh, { ...config, toolResultMaxChars: Math.min(1024, config.toolResultMaxChars) }, report, signal);
  }

  async apply(results: ToolResult[], config: AppConfig, report: (text: string) => void, signal?: AbortSignal) {
    const output = results.map((item) => this.replacements.get(item) ?? item);
    const sizes = output.map((item) => charCount(item.content));
    let total = sizes.reduce((sum, n) => sum + n, 0);
    const candidates = results.map((_, i) => i).filter((i) => !this.replacements.has(results[i]))
      .sort((a, b) => sizes[b] - sizes[a]);

    for (const i of candidates) {
      signal?.throwIfAborted();
      const size = sizes[i];
      const required = size > config.toolResultMaxChars;
      if (!required && total <= config.toolResultBudgetChars) break;
      if (!required && size < 256) continue;
      const cap = Math.min(size - 1, config.toolResultMaxChars, config.toolResultBudgetChars,
        size <= 2400 ? Math.max(256, size - (total - config.toolResultBudgetChars)) : Infinity);
      const text = results[i].content;
      let content: string;
      let path: string | undefined;
      try {
        path = await this.storage.persist(text, signal);
        const header = `<persisted_tool_result>\n路径: ${path}\n总大小: ${size} 字符\n预览（最多前 2000 字符）:\n`;
        const footer = "\n[完整结果已保存在磁盘]\n</persisted_tool_result>";
        const room = cap - charCount(header + footer);
        content = room >= 0 ? header + prefix(text, Math.min(2000, room)) + footer : prefix("[完整结果见 " + path + "]", cap);
        report(`[工具预算] ${size} 字符已保存至 ${path}`);
      } catch {
        signal?.throwIfAborted();
        const notice = "\n[持久化失败，输出已截断]";
        content = prefix(text, Math.min(2000, cap - notice.length)) + prefix(notice, cap);
        report("[工具预算] 写入磁盘失败，已截断输出。");
      }
      total += charCount(content) - size;
      output[i] = { ...results[i], content };
      if (path) this.paths.set(output[i], path);
    }

    // Many small blocks (or many previews) may still exceed the group cap.
    // Trim only fresh blocks and retain one result per call.
    for (const i of candidates) {
      if (total <= config.toolResultBudgetChars) break;
      const item = output[i];
      const size = charCount(item.content);
      const keep = Math.max(0, size - (total - config.toolResultBudgetChars));
      if (!size) continue;
      const path = this.paths.get(item);
      const notice = "[预算截断]";
      const content = path ? prefix(`[完整结果见 ${path}]`, keep)
        : prefix(item.content, keep - notice.length) + prefix(notice, keep);
      output[i] = { ...item, content };
      if (path) this.paths.set(output[i], path);
      total -= size - charCount(content);
      report("[工具预算] 消息组仍超限，已缩短预览。");
    }
    output.forEach((item, i) => {
      this.replacements.set(results[i], item);
      this.replacements.set(item, item);
    });
    return output;
  }
}
