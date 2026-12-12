import { useCallback, useEffect, useRef, useState } from "react";
import { Box, Text, useApp } from "ink";
import type { Agent } from "../agent/agent.js";
import type { OnOutput } from "../agent/output.js";
import { cleanMessageText, messageFromOutput, type Message, type MessageContent } from "./message.js";
import { MessageList } from "./message-list.js";
import { PromptInput } from "./prompt-input.js";
import { Spinner } from "./spinner.js";
import { StatusBar } from "./status-bar.js";

const THINKING = "正在思考";

export type AppProps = {
  agent: Pick<Agent, "run">;
  version: string;
  model: string;
  toolCount: number;
  readOnly: boolean;
  commands: ReadonlyMap<string, () => string>;
};

export function App({ agent, version, model, toolCount, readOnly, commands }: AppProps) {
  const { exit } = useApp();
  const [messages, setMessages] = useState<Message[]>([]);
  const [runningLabel, setRunningLabel] = useState<string | null>(null);
  const active = useRef<AbortController | null>(null);
  const nextId = useRef(0);

  function addMessage(content: MessageContent) {
    const message = { ...content, id: nextId.current++, timestamp: Date.now() };
    setMessages((previous) => [...previous, message]);
  }

  const onOutput: OnOutput = (event) => {
    const message = messageFromOutput(event);
    if (message) addMessage(message);

    switch (event.type) {
      case "tool_call":
        setRunningLabel(`正在执行 ${cleanMessageText(event.name)}`);
        break;
      case "retry":
        setRunningLabel("正在重试");
        break;
      case "tool_result":
      case "usage":
        setRunningLabel(THINKING);
        break;
    }
  };

  const interrupt = useCallback(() => {
    process.exitCode = 130;
    if (active.current) active.current.abort();
    else exit();
  }, [exit]);

  useEffect(() => {
    process.on("SIGINT", interrupt);
    return () => {
      process.off("SIGINT", interrupt);
      active.current?.abort();
    };
  }, [interrupt]);

  async function runPrompt(prompt: string) {
    const controller = new AbortController();
    active.current = controller;
    addMessage({ type: "user", content: prompt });
    setRunningLabel(THINKING);
    try {
      await agent.run(prompt, controller.signal, (event) => {
        if (!controller.signal.aborted) onOutput(event);
      });
    } catch (error) {
      if (!controller.signal.aborted) {
        addMessage({ type: "error", content: error instanceof Error ? error.message : "Agent 请求失败。" });
      }
    } finally {
      active.current = null;
      if (controller.signal.aborted) exit();
      else setRunningLabel(null);
    }
  }

  function requestExit() {
    if (!active.current) exit();
  }

  function submit(prompt: string): boolean {
    if (active.current) return false;
    if (prompt.toLowerCase() === "exit") {
      requestExit();
      return false;
    }
    const command = commands.get(prompt);
    if (command) addMessage({ type: "system", content: command() });
    else void runPrompt(prompt);
    return true;
  }

  return (
    <Box flexDirection="column">
      <MessageList messages={messages} header={
        <>
          <Text bold color="cyan">JackCLI v{version}</Text>
          <Text dimColor>{Array.from(commands.keys()).join("  ")}</Text>
        </>
      } />
      {runningLabel !== null && <Box paddingX={1}><Spinner label={runningLabel} /></Box>}
      <PromptInput onSubmit={submit} onInterrupt={interrupt} onExit={requestExit} disabled={runningLabel !== null} />
      <StatusBar model={model} messageCount={messages.length} toolCount={toolCount}
        readOnly={readOnly} isRunning={runningLabel !== null} />
    </Box>
  );
}
