type Message = {
  type?: string;
  role: string;
  content: string | readonly { type: string }[];
};

export function formatHistory(messages: readonly Message[]): string {
  const rows = messages.map(({ role, content, type: kind }, index) => {
    const type = typeof content === "string" ? "string" : `array[${content.map((block) => block.type).join(", ")}]`;
    const bytes = Buffer.byteLength(typeof content === "string" ? content : JSON.stringify(content), "utf8");
    return `${index + 1}. role=${role} content=${type} size=${bytes} B${kind === "compact_boundary" ? " [compact_boundary]" : ""}`;
  });
  return [`[消息历史 · ${messages.length} 条]`, ...rows].join("\n");
}
