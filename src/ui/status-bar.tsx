import { Box, Text } from "ink";
import { cleanMessageText } from "./message.js";

type StatusBarProps = {
  model: string;
  messageCount: number;
  toolCount: number;
  readOnly: boolean;
  isRunning: boolean;
  columns: number;
};

export function StatusBar({ model, messageCount, toolCount, readOnly, isRunning, columns }: StatusBarProps) {
  return (
    <Box paddingX={1} justifyContent="space-between" flexWrap="wrap" columnGap={1}>
      <Box flexShrink={1}>
        <Text dimColor wrap="truncate-end">
          {cleanMessageText(model).replace(/[\t\n]/g, " ")}
          {columns >= 60 && ` │ ${messageCount} 条消息`}
          {columns >= 90 && ` │ ${toolCount} 个工具`}
          {readOnly && <Text color="yellow">{" │ 只读"}</Text>}
        </Text>
      </Box>
      {isRunning
        ? <Text dimColor><Text color="yellow">运行中</Text>{columns >= 60 && "  Ctrl+C 中断并退出"}</Text>
        : columns >= 60 && <Text dimColor>↑↓ 历史  Enter 发送{columns >= 90 && "  Esc 退出"}</Text>}
    </Box>
  );
}
