import { Box, Text } from "ink";

type AssistantPart =
  | { type: "text"; content: string }
  | { type: "code"; content: string; language?: string };

export function parseCodeBlocks(content: string): AssistantPart[] {
  const lines = content.split("\n");
  const parts: AssistantPart[] = [];
  let textStart = 0;

  for (let start = 0; start < lines.length; start++) {
    const opener = /^ {0,3}(`{3,})([^`]*)$/.exec(lines[start]);
    if (!opener) continue;

    let end = start + 1;
    for (; end < lines.length; end++) {
      const closer = /^ {0,3}(`{3,})[ \t]*$/.exec(lines[end]);
      if (closer && closer[1].length >= opener[1].length) break;
    }
    if (end === lines.length) break;

    if (start > textStart) {
      parts.push({ type: "text", content: lines.slice(textStart, start).join("\n") });
    }
    parts.push({
      type: "code",
      content: lines.slice(start + 1, end).join("\n"),
      language: opener[2].trim().split(/\s+/, 1)[0] || undefined,
    });
    textStart = end + 1;
    start = end;
  }

  if (textStart < lines.length) {
    parts.push({ type: "text", content: lines.slice(textStart).join("\n") });
  }
  return parts;
}

export function CodeBlock({ content, language }: { content: string; language?: string }) {
  return (
    <Box borderStyle="single" borderColor="gray" paddingX={1} flexDirection="column">
      {language && <Text dimColor>{language}</Text>}
      <Text color="cyan" wrap="wrap">{content}</Text>
    </Box>
  );
}
