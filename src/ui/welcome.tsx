import { basename } from "node:path";
import { Box, Text } from "ink";
import { cleanMessageText } from "./message.js";

type WelcomeProps = {
  version: string;
  model: string;
  cwd: string;
  toolCount: number;
  readOnly: boolean;
  columns: number;
  rows: number;
};

export function Welcome({ version, model, cwd, toolCount, readOnly, columns, rows }: WelcomeProps) {
  const short = rows <= 12;
  const framed = columns >= 60 && !short;
  const directory = cleanMessageText(basename(cwd) || cwd).replace(/[\n\t]/g, " ");
  const path = cleanMessageText(cwd).replace(/[\n\t]/g, " ");
  const modelName = cleanMessageText(model).replace(/[\n\t]/g, " ");

  return (
    <Box flexDirection="column" paddingX={1} paddingY={short ? 0 : 1}>
      <Box flexDirection="column" borderStyle={framed ? "round" : undefined} borderColor="cyan"
        paddingX={framed ? 2 : 0} marginBottom={framed ? 1 : 0}>
        <Text bold color="cyan">JackCLI <Text dimColor>v{version}</Text></Text>
        {columns >= 90 && !short && <Text dimColor>AI Coding Assistant</Text>}
      </Box>
      {!short && <Text wrap="truncate-middle"><Text bold>{directory}</Text>{"  "}<Text dimColor>{path}</Text></Text>}
      <Text wrap="wrap">
        <Text color="green">{modelName}</Text>{` · ${toolCount} 个工具 · `}
        <Text color={readOnly ? "yellow" : undefined}>{readOnly ? "只读模式" : "标准模式"}</Text>
      </Text>
      {!short && <Text dimColor>{columns >= 60 ? "输入问题开始对话，或输入 /help 查看帮助。" : "/help 查看帮助"}</Text>}
    </Box>
  );
}
