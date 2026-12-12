import { Box, Text } from "ink";
import type { Board } from "../agent/runtime/agent-context.js";
import { formatBoard } from "./format-board.js";

export function TaskPanel({ board, rows }: { board: Board; rows: number }) {
  return <Box flexDirection="column" paddingX={1}>
    {formatBoard(board, Math.max(1, Math.min(6, rows - 10))).map((line, i) =>
      <Text key={i} wrap="truncate-end" color={line.startsWith("◉") ? "cyan" : undefined}
        dimColor={line.startsWith("✓")}>{line}</Text>)}
  </Box>;
}
