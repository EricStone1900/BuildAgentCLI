import { Box, Text } from "ink";
import { cleanMessageText } from "./message.js";
import { BlinkingCursor } from "./streaming-message.js";
import { thoughtLabel, type Thought } from "./use-streaming.js";

export function ThinkingBlock({ thought, expanded }: { thought: Thought; expanded: boolean }) {
  const active = thought.elapsed === undefined;
  const preview = expanded ? thought.content : Array.from(thought.content).slice(-120).join("");
  return (
    <Box paddingLeft={3} paddingRight={1} flexDirection="column">
      <Text color="magenta" dimColor>
        {expanded ? "▾ " : "▸ "}{thoughtLabel(thought)} · Ctrl+O {expanded ? "折叠" : "展开"}
      </Text>
      {(active || expanded) && (
        <Text color="magenta" dimColor>{cleanMessageText(preview)}{active && <BlinkingCursor />}</Text>
      )}
    </Box>
  );
}
