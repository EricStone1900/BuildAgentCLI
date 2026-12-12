import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Box, useApp } from "ink";
import type { Agent } from "../agent/agent.js";
import type { OnOutput } from "../agent/output.js";
import { cleanMessageText, messageFromOutput, type Message, type MessageContent } from "./message.js";
import { MessageList } from "./message-list.js";
import { PromptInput } from "./prompt-input.js";
import { Spinner } from "./spinner.js";
import { StatusBar } from "./status-bar.js";
import { Welcome } from "./welcome.js";
import { createCommandRouter } from "./commands.js";
import type { InputHistory } from "./input-history.js";
import { useTerminalSize } from "./use-terminal-size.js";

const THINKING = "正在思考";

export type ReplScreenProps = {
  agent: Pick<Agent, "run">;
  version: string;
  model: string;
  cwd: string;
  toolCount: number;
  readOnly: boolean;
  commands: ReadonlyMap<string, () => string>;
};

type ScreenProps = ReplScreenProps & {
  showWelcomeInitially: boolean;
  inputHistory: { current: InputHistory };
  onClear: () => void;
};

export function ReplScreen({
  agent, version, model, cwd, toolCount, readOnly, commands,
  showWelcomeInitially, inputHistory, onClear,
}: ScreenProps) {
  const { exit } = useApp();
  const { columns, rows } = useTerminalSize();
  const [messages, setMessages] = useState<Message[]>([]);
  const [showWelcome, setShowWelcome] = useState(showWelcomeInitially);
  const [runningLabel, setRunningLabel] = useState<string | null>(null);
  const active = useRef<AbortController | null>(null);
  const nextId = useRef(0);
  const routeCommand = useMemo(() => createCommandRouter(commands), [commands]);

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
    try {
      const result = routeCommand(prompt);
      if (result?.type === "exit") {
        requestExit();
        return false;
      }
      if (result?.type === "clear") {
        onClear();
        // Let PromptInput record /clear before the current screen unmounts.
        queueMicrotask(exit);
        return true;
      }
      setShowWelcome(false);
      if (result) addMessage({ type: "system", content: result.content });
      else void runPrompt(prompt);
    } catch (error) {
      setShowWelcome(false);
      addMessage({ type: "error", content: error instanceof Error ? error.message : "命令执行失败。" });
    }
    return true;
  }

  return (
    <Box flexDirection="column">
      {showWelcome
        ? <Welcome version={version} model={model} cwd={cwd} toolCount={toolCount} readOnly={readOnly}
          columns={columns} rows={rows} />
        : <MessageList messages={messages} compact={rows <= 12} />}
      {runningLabel !== null && <Box paddingX={1}><Spinner label={runningLabel} /></Box>}
      <PromptInput history={inputHistory} onSubmit={submit} onInterrupt={interrupt} onExit={requestExit}
        disabled={runningLabel !== null} />
      <StatusBar model={model} messageCount={messages.length} toolCount={toolCount}
        readOnly={readOnly} isRunning={runningLabel !== null} columns={columns} />
    </Box>
  );
}
