import { Box, Text } from "ink";
import { CodeBlock, parseCodeBlocks } from "./code-block.js";
import { cleanMessageText } from "./message.js";

const TOOL_INPUT_LIMIT = 120;
const TOOL_RESULT_LINES = 5;

type TextProps = { content: string };

export function UserMessage({ content }: TextProps) {
  return (
    <Box paddingX={1} paddingTop={1}>
      <Text color="green" bold>{"❯ "}{cleanMessageText(content)}</Text>
    </Box>
  );
}

export function AssistantMessage({ content }: TextProps) {
  const parts = parseCodeBlocks(cleanMessageText(content));
  return (
    <Box paddingLeft={3} paddingRight={1} paddingTop={1} flexDirection="column">
      {parts.map((part, index) => part.type === "code"
        ? <CodeBlock key={index} content={part.content} language={part.language} />
        : <Text key={index} wrap="wrap">{part.content}</Text>)}
    </Box>
  );
}

export function ToolCallMessage({ name, input }: { name: string; input: unknown }) {
  const characters = Array.from(cleanMessageText(JSON.stringify(input) ?? ""));
  const preview = characters.length > TOOL_INPUT_LIMIT
    ? characters.slice(0, TOOL_INPUT_LIMIT - 1).join("") + "…"
    : characters.join("");
  return (
    <Box paddingLeft={3} paddingRight={1}>
      <Text color="yellow">
        {"⚡ "}{cleanMessageText(name)}<Text dimColor>({preview})</Text>
      </Text>
    </Box>
  );
}

export function ToolResultMessage({ name, content, isError }: TextProps & { name: string; isError: boolean }) {
  const lines = cleanMessageText(content).split("\n");
  const preview = lines.slice(0, TOOL_RESULT_LINES).join("\n");
  const color = isError ? "red" : "gray";
  return (
    <Box paddingLeft={5} paddingRight={1} flexDirection="column">
      <Text color={color} bold={isError}>{isError ? "✗ " : "← "}{cleanMessageText(name)}</Text>
      <Box paddingLeft={2} flexDirection="column">
        <Text color={color}>{preview}</Text>
        {lines.length > TOOL_RESULT_LINES && <Text color={color}>…（其余内容已省略）</Text>}
      </Box>
    </Box>
  );
}

export function ToolCancelledMessage({ name, content }: TextProps & { name: string }) {
  return (
    <Box paddingLeft={3} paddingRight={1}>
      <Text color="yellow">⊘ {cleanMessageText(name)} · {cleanMessageText(content)}</Text>
    </Box>
  );
}

export function SystemMessage({ content }: TextProps) {
  return <Box paddingX={1}><Text color="cyan">{cleanMessageText(content)}</Text></Box>;
}

export function ErrorMessage({ content }: TextProps) {
  return <Box paddingX={1}><Text color="red"><Text bold>{"✗ "}</Text>{cleanMessageText(content)}</Text></Box>;
}

export function RetryMessage({ content }: TextProps) {
  return <Box paddingX={1}><Text color="yellow">{cleanMessageText(content)}</Text></Box>;
}

export function UsageMessage({ content }: TextProps) {
  return <Box paddingX={1}><Text dimColor>{cleanMessageText(content)}</Text></Box>;
}
