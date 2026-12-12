import { useCallback, useEffect, useRef, useState } from "react";
import { Box, Static, Text, useApp, useInput } from "ink";
import type { Agent } from "../agent/agent.js";
import type { OnOutput } from "../agent/output.js";
import { MessageLine, type Line } from "./message-line.js";

export type AppProps = {
  agent: Pick<Agent, "run">;
  version: string;
  toolCount: number;
  commands: ReadonlyMap<string, () => string>;
};

export function App({ agent, version, toolCount, commands }: AppProps) {
  const { exit } = useApp();
  const [input, setInput] = useState("");
  const [lines, setLines] = useState<Line[]>([]);
  const [running, setRunning] = useState(false);
  const draft = useRef("");
  const active = useRef<AbortController | null>(null);
  const nextId = useRef(0);

  function addLine(type: Line["type"], content: string) {
    const line = { id: nextId.current++, type, content };
    setLines((previous) => [...previous, line]);
  }

  const onOutput: OnOutput = (event) => {
    switch (event.type) {
      case "transcript":
        break;
      case "tool_call":
        addLine("tool_call", `${event.name}(${JSON.stringify(event.input)})`);
        break;
      case "tool_result":
        addLine(event.isError ? "error" : "tool_result", `${event.name} · ${event.content}`);
        break;
      case "stats":
        addLine("usage", event.content);
        break;
      default:
        addLine(event.type, event.content);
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

  async function submit(prompt: string) {
    const command = commands.get(prompt);
    if (command) {
      addLine("system", command());
      return;
    }

    const controller = new AbortController();
    active.current = controller;
    addLine("user", prompt);
    setRunning(true);
    try {
      await agent.run(prompt, controller.signal, (event) => {
        if (!controller.signal.aborted) onOutput(event);
      });
    } catch (error) {
      if (!controller.signal.aborted) {
        addLine("error", error instanceof Error ? error.message : "Agent 请求失败。");
      }
    } finally {
      active.current = null;
      if (controller.signal.aborted) exit();
      else setRunning(false);
    }
  }

  function updateDraft(value: string) {
    draft.current = value;
    setInput(value);
  }

  function submitDraft() {
    const prompt = draft.current.trim();
    updateDraft("");
    if (prompt.toLowerCase() === "exit") exit();
    else if (prompt) void submit(prompt);
  }

  useInput((value, key) => {
    if ((key.ctrl && value === "c") || value.includes("\x03")) {
      interrupt();
      return;
    }
    if (active.current) return;
    if ((key.ctrl && value === "d") || value.includes("\x04") || key.escape) {
      exit();
    } else if (key.return) {
      submitDraft();
    } else if (key.backspace || key.delete) {
      updateDraft(Array.from(draft.current).slice(0, -1).join(""));
    } else if (!key.ctrl && !key.meta && !key.tab) {
      // A terminal can deliver the input and Enter in the same read.
      const [text, ...rest] = value.split(/[\r\n]/);
      if (text) updateDraft(draft.current + text.replace(/\p{Cc}/gu, ""));
      if (rest.length > 0) submitDraft();
    }
  });

  return (
    <Box flexDirection="column">
      <Static items={[<Box key="header" flexDirection="column" paddingX={1}>
        <Text bold color="cyan">JackCLI v{version} · {toolCount} 个工具</Text>
        <Text dimColor>{Array.from(commands.keys()).join("  ")}  ·  Esc 或 Ctrl+D 退出</Text>
      </Box>, ...lines.map((line) => <MessageLine key={line.id} line={line} />)]}>
        {(item) => item}
      </Static>
      <Box paddingX={1}>
        {running
          ? <Text color="yellow">正在处理…  Ctrl+C 中断</Text>
          : <Text><Text color="green" bold>{"you> "}</Text>{input}<Text dimColor>█</Text></Text>}
      </Box>
    </Box>
  );
}
