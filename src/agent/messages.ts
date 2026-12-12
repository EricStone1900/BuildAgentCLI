import type Anthropic from "@anthropic-ai/sdk";
import type { ChatReply } from "../deepseek.js";

const TOOL_PREVIEW_LIMIT = 200;

export type ToolResult = Anthropic.ToolResultBlockParam & { content: string };

export type AgentMessage = { timestamp: number } & (
  | { type: "task_notification"; role: "user"; content: string }
  | { type: "compact_boundary"; role: "user"; content: string }
  | { type: "user"; role: "user"; content: string }
  | {
    type: "assistant";
    role: "assistant";
    content: Anthropic.ContentBlock[];
    usage: Pick<ChatReply, "inputTokens" | "outputTokens">;
    stopReason: ChatReply["stopReason"];
  }
  | { type: "tool_result"; role: "user"; content: ToolResult[] }
);

export function toApiMessages(messages: AgentMessage[]): Anthropic.MessageParam[] {
  return messages.map(({ role, content }) => ({ role, content }));
}

function textPrefix(text: string, length: number): string {
  const last = text.charCodeAt(length - 1);
  // Avoid cutting between the two UTF-16 code units of a single character.
  return text.slice(0, last >= 0xd800 && last <= 0xdbff ? length - 1 : length);
}

export function formatMessage(message: AgentMessage): string {
  const time = new Date(message.timestamp).toLocaleTimeString("zh-CN", { hour12: false });
  if (message.type === "task_notification") return "";
  if (message.type === "compact_boundary") return `[${time}] 上下文摘要`;
  if (message.type === "user") return `[${time}] 用户 › ${message.content}`;

  if (message.type === "assistant") {
    return message.content.flatMap((block) => {
      if (block.type === "text" && block.text) return [`[${time}] 助手 › ${block.text}`];
      if (block.type === "tool_use") return [`[${time}] 工具调用 › ${block.name} · ${block.id}`];
      return [];
    }).join("\n");
  }

  return message.content.map(({ content, tool_use_id, is_error }) => {
    const label = is_error ? "工具错误" : "工具结果";
    return `[${time}] ${label} › ${tool_use_id} · ${previewToolResult(content)}`;
  }).join("\n");
}

export function previewToolResult(content: string): string {
  if (content.length > TOOL_PREVIEW_LIMIT) return `${textPrefix(content, TOOL_PREVIEW_LIMIT)}…`;
  return content || "（无输出）";
}

export function formatConversationStats(messages: AgentMessage[]): string {
  const counts = { task_notification: 0, compact_boundary: 0, user: 0, assistant: 0, tool_result: 0 };
  let toolResults = 0;
  let inputTokens = 0;
  let outputTokens = 0;
  let stopReason: ChatReply["stopReason"] = null;

  for (const message of messages) {
    counts[message.type]++;
    if (message.type === "assistant") {
      inputTokens += message.usage.inputTokens;
      outputTokens += message.usage.outputTokens;
      stopReason = message.stopReason;
    } else if (message.type === "tool_result") {
      toolResults += message.content.length;
    }
  }

  const usage = `输入 ${inputTokens} tokens | 输出 ${outputTokens} tokens | 最后响应停止原因 ${stopReason ?? "未知"}`;
  const countsSummary = `消息 ${messages.length} 条（用户 ${counts.user}，助手 ${counts.assistant}，工具 ${counts.tool_result}，工具结果 ${toolResults} 个）`;
  const notices = counts.task_notification ? ` | 后台通知 ${counts.task_notification} 条` : "";
  return `[消息历史 · ${usage} | ${countsSummary}${notices}]`;
}
