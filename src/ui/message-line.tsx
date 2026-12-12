import { stripVTControlCharacters } from "node:util";
import { Box, Text } from "ink";

const styles = {
  user: { prefix: "you> ", color: "green" },
  assistant: { prefix: "assistant> ", color: "white" },
  tool_call: { prefix: "⚡ ", color: "yellow" },
  tool_result: { prefix: "← ", color: "gray" },
  error: { prefix: "✗ ", color: "red" },
  system: { prefix: "", color: "cyan" },
  retry: { prefix: "", color: "yellow" },
  usage: { prefix: "", color: "gray" },
} as const;

export type Line = { id: number; type: keyof typeof styles; content: string };

export function MessageLine({ line }: { line: Line }) {
  const { prefix, color } = styles[line.type];
  const content = stripVTControlCharacters(line.content).replace(/[^\P{Cc}\t\n]/gu, "");
  return (
    <Box paddingX={1}>
      <Text color={color} bold={line.type === "user"}>{prefix}{content}</Text>
    </Box>
  );
}
