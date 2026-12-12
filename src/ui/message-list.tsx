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

export function MessageList({ messages, compact = false }: { messages: Message[]; compact?: boolean }) {
  return (
    <>
      <Static items={messages}>
        {(message) => <MessageRow key={message.id} message={message} />}
      </Static>
      {messages.length === 0 && (
        <Box paddingX={1} paddingY={compact ? 0 : 1}>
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
