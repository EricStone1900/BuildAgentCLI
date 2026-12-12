import { useMemo, type ReactNode } from "react";
import { Box, Static, Text } from "ink";
import type { Message } from "./message.js";
import {
  AssistantMessage,
  ErrorMessage,
  RetryMessage,
  SystemMessage,
  ToolCallMessage,
  ToolResultMessage,
  UsageMessage,
  UserMessage,
} from "./message-components.js";

export function MessageList({ messages, header }: { messages: readonly Message[]; header: ReactNode }) {
  // Use one Static region for the header and the append-only history.
  const items = useMemo(() => [null, ...messages], [messages]);

  return (
    <>
      <Static items={items}>
        {(message) => message
          ? <MessageRow key={message.id} message={message} />
          : <Box key="header" flexDirection="column" paddingX={1}>{header}</Box>}
      </Static>
      {messages.length === 0 && (
        <Box paddingX={1} paddingY={1}>
          <Text dimColor>输入问题开始对话…</Text>
        </Box>
      )}
    </>
  );
}

function MessageRow({ message }: { message: Message }) {
  switch (message.type) {
    case "user":
      return <UserMessage content={message.content} />;
    case "assistant":
      return <AssistantMessage content={message.content} />;
    case "tool_call":
      return <ToolCallMessage name={message.name} input={message.input} />;
    case "tool_result":
      return <ToolResultMessage name={message.name} content={message.content} isError={message.isError} />;
    case "system":
      return <SystemMessage content={message.content} />;
    case "error":
      return <ErrorMessage content={message.content} />;
    case "retry":
      return <RetryMessage content={message.content} />;
    case "usage":
      return <UsageMessage content={message.content} />;
  }
}
