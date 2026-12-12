import { useCallback, useSyncExternalStore } from "react";
import { Box, Text, useStdout } from "ink";
import { cleanMessageText } from "./message.js";

type StatusBarProps = {
  model: string;
  messageCount: number;
  toolCount: number;
  readOnly: boolean;
  isRunning: boolean;
};

export function StatusBar({ model, messageCount, toolCount, readOnly, isRunning }: StatusBarProps) {
  const { stdout } = useStdout();
  const subscribe = useCallback((onResize: () => void) => {
    stdout.on("resize", onResize);
    return () => { stdout.off("resize", onResize); };
  }, [stdout]);
  const width = useSyncExternalStore(subscribe, () => stdout.columns || 80);

  return (
    <Box paddingX={1} justifyContent="space-between" flexWrap="wrap" columnGap={1}>
      <Box flexShrink={1}>
        <Text dimColor wrap="truncate-end">
          {cleanMessageText(model).replace(/[\t\n]/g, " ")}
          {width >= 60 && ` │ ${messageCount} 条消息`}
          {width >= 90 && ` │ ${toolCount} 个工具`}
          {readOnly && <Text color="yellow">{" │ 只读"}</Text>}
        </Text>
      </Box>
      <Text dimColor>
        {isRunning
          ? <><Text color="yellow">运行中</Text>{"  Ctrl+C 中断并退出"}</>
          : width >= 90 ? "↑↓ 历史  Enter 发送  Esc 退出"
            : width >= 60 ? "↑↓ 历史  Enter 发送" : "↑↓ 历史  ↵ 发送"}
      </Text>
    </Box>
  );
}
