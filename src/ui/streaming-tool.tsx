import { Box, Text } from "ink";
import { cleanMessageText } from "./message.js";
import { BlinkingCursor } from "./streaming-message.js";

export function StreamingTool({ name, json, done }: { name: string; json: string; done: boolean }) {
  return (
    <Box paddingLeft={3} paddingRight={1}>
      <Text color="yellow">⚡ {cleanMessageText(name)} · {done ? "等待确认" : "正在接收参数"}{" "}
        <Text dimColor>{cleanMessageText(json)}</Text>{!done && <BlinkingCursor />}
      </Text>
    </Box>
  );
}
