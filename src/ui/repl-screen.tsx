import { TaskPanel } from "./task-panel.js";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { finishStartup } from "../perf.js";
import { Box, useApp, useInput } from "ink";
import type { Agent } from "../agent/agent.js";
import type { OnOutput } from "../agent/output.js";
import { cleanMessageText, messageFromOutput, type Message, type MessageContent } from "./message.js";
import { MessageList } from "./message-list.js";
import { UsageMessage } from "./message-components.js";
import { PromptInput } from "./prompt-input.js";
import { useStreaming } from "./use-streaming.js";
import { ThinkingBlock } from "./thinking-block.js";
import { StreamingMessage } from "./streaming-message.js";
import { StreamingTool } from "./streaming-tool.js";
import { Spinner } from "./spinner.js";
import { StatusBar } from "./status-bar.js";
import { Welcome } from "./welcome.js";
import { createCommandRouter } from "./commands.js";
import type { InputHistory } from "./input-history.js";
import { useTerminalSize } from "./use-terminal-size.js";

const THINKING = "正在思考";

export type ReplScreenProps = {
  agent: Pick<Agent, "run"> & Partial<Pick<Agent, "runtime" | "toolCount">>;
  version: string;
  model: string;
  cwd: string;
  toolCount: number;
  readOnly: boolean;
  commands: ReadonlyMap<string, () => string | Promise<string>>;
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
  const [parallel, setParallel] = useState<{ completed: number; total: number }>();
  const active = useRef<AbortController | null>(null);
  const querying = useRef(false);
  const nextId = useRef(0);
  const routeCommand = useMemo(() => createCommandRouter(commands), [commands]);

  function addMessage(content: MessageContent) {
    const message = { ...content, id: nextId.current++, timestamp: Date.now() };
    setMessages((previous) => [...previous, message]);
  }

  const [board, setBoard] = useState(agent.runtime?.session.board);
  useEffect(() => agent.runtime?.session.subscribe((next, notice) => {
    setBoard(next);
    if (notice) addMessage({ type: "system", content: cleanMessageText(notice) });
  }), [agent]);

  const stream = useStreaming((content) => addMessage({ type: "system", content }));
  useInput((value, key) => {
    if (key.ctrl && value === "o" && stream.latest) stream.toggle();
  });

  const onOutput: OnOutput = (event) => {
    stream.handle(event);
    const message = messageFromOutput(event);
    if (message) addMessage(message);

    switch (event.type) {
      case "stream_start":
      case "tool_result":
        setParallel(undefined);
        setRunningLabel(THINKING);
        break;
      case "parallel_info":
        setParallel({ completed: 0, total: event.total });
        break;
      case "tool_progress":
        setParallel({ completed: event.completed, total: event.total });
        break;
      case "fallback":
        setRunningLabel("正在等待非流式回答");
        break;
      case "tool_call":
        setRunningLabel(`正在执行 ${cleanMessageText(event.name)}`);
        break;
      case "retry":
        setRunningLabel("正在重试");
        break;
    }
  };

  const interrupt = useCallback(() => {
    process.exitCode = 130;
    if (active.current) active.current.abort();
    else exit();
  }, [exit]);

  useEffect(() => {
    finishStartup("first_render");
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
        if (cleanMessageText(stream.incomplete()).trim()) {
          addMessage({ type: "assistant", content: stream.incomplete() });
          addMessage({ type: "system", content: "以上回答未完成。" });
        }
        addMessage({ type: "error", content: error instanceof Error ? error.message : "Agent 请求失败。" });
      }
    } finally {
      active.current = null;
      setParallel(undefined);
      stream.reset();
      if (controller.signal.aborted) exit();
      else setRunningLabel(null);
    }
  }

  const { text, usage, tool } = stream.frame;
  const thinking = stream.latest && stream.latest.elapsed === undefined;
  const showSpinner = runningLabel !== null && !text.trim() && !thinking && !tool;

  function requestExit() {
    if (!active.current) exit();
  }

  function submit(prompt: string): boolean {
    if (active.current || querying.current) return false;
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
      if (result && typeof result.content === "string") {
        addMessage({ type: "system", content: result.content });
      } else if (result) {
        querying.current = true;
        void Promise.resolve(result.content).then(
          (content) => addMessage({ type: "system", content }),
          (error) => addMessage({ type: "error", content: error instanceof Error ? error.message : "命令执行失败。" }),
        ).finally(() => { querying.current = false; });
      } else void runPrompt(prompt);
    } catch (error) {
      setShowWelcome(false);
      addMessage({ type: "error", content: error instanceof Error ? error.message : "命令执行失败。" });
    }
    return true;
  }

  return (
    <Box flexDirection="column">
      {showWelcome
        ? <Welcome version={version} model={model} cwd={cwd} toolCount={agent.toolCount ?? toolCount} readOnly={readOnly}
          columns={columns} rows={rows} />
        : <MessageList messages={messages} compact={rows <= 12} />}
      {stream.latest && <ThinkingBlock thought={stream.latest} expanded={stream.expanded} />}
      {text.trim() && <StreamingMessage content={text} cursor={!tool && !thinking} />}
      {tool && <StreamingTool {...tool} />}
      {usage && <UsageMessage content={usage} />}
      {board && (board.items.length > 0 || board.jobs.length > 0) && <TaskPanel board={board} rows={rows} />}
      {showSpinner && (
        <Box paddingX={1}>
          <Spinner label={parallel
            ? `并行执行 ${parallel.total} 个工具 · ${parallel.completed}/${parallel.total}`
            : runningLabel} />
        </Box>
      )}
      <PromptInput history={inputHistory} onSubmit={submit} onInterrupt={interrupt} onExit={requestExit}
        disabled={runningLabel !== null} />
      <StatusBar model={model} messageCount={messages.length} toolCount={agent.toolCount ?? toolCount}
        readOnly={readOnly} isRunning={runningLabel !== null} columns={columns} />
    </Box>
  );
}
