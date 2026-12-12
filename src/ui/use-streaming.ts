import { useEffect, useRef, useState } from "react";
import type { AgentOutput } from "../agent/output.js";
import { cleanMessageText } from "./message.js";

export type Thought = { content: string; start: number; elapsed?: number };
type ToolPreview = { index: number; name: string; json: string; done: boolean };
type Frame = {
  text: string;
  usage?: string;
  thoughts: Thought[];
  tool?: ToolPreview;
};

export function thoughtLabel(thought: Thought) {
  const elapsed = thought.elapsed ?? (Date.now() - thought.start);
  const duration = thought.start ? " · " + (elapsed / 1000).toFixed(1) + "s" : "";
  return (thought.elapsed === undefined ? "思考中" : "思考完成") + duration +
    " · " + Array.from(thought.content).length + " 字";
}

export function useStreaming(archive: (label: string) => void) {
  const buffer = useRef<Frame>({ text: "", thoughts: [] });
  const previous = useRef<Thought>();
  const partial = useRef("");
  const timer = useRef<ReturnType<typeof setTimeout>>();
  const [frame, setFrame] = useState<Frame>({ text: "", thoughts: [] });
  const [expanded, setExpanded] = useState(false);

  useEffect(() => () => clearTimeout(timer.current), []);

  function flush() {
    clearTimeout(timer.current);
    timer.current = undefined;
    const data = buffer.current;
    setFrame({ ...data, text: cleanMessageText(data.text), thoughts: data.thoughts.slice() });
  }

  function reset() {
    buffer.current = { text: "", thoughts: [] };
    setExpanded(false);
    flush();
  }

  function handle(event: AgentOutput) {
    const data = buffer.current;
    const last = data.thoughts.at(-1);
    let immediate = true;
    switch (event.type) {
      case "stream_start":
        partial.current = "";
        reset();
        return;
      case "fallback":
        partial.current = data.text;
        reset();
        return;
      case "retry":
        reset();
        return;
      case "thinking_start":
        data.thoughts.push({ start: Date.now(), content: "" });
        setExpanded(false);
        break;
      case "thinking_delta":
        if (!last) return;
        immediate = !last.content;
        data.thoughts[data.thoughts.length - 1] = { ...last, content: last.content + event.content };
        break;
      case "thinking_done": {
        const active = last && last.elapsed === undefined;
        const start = active ? last.start : 0;
        if (active) data.thoughts.pop();
        if (event.content) data.thoughts.push({
          start, content: event.content, elapsed: start ? Date.now() - start : 0,
        });
        setExpanded(false);
        break;
      }
      case "tool_start":
        data.tool = { index: event.index, name: event.name, json: "", done: false };
        break;
      case "tool_input_delta":
        if (data.tool?.index !== event.index) return;
        immediate = !data.tool.json;
        data.tool = { ...data.tool, json: Array.from(data.tool.json + event.content).slice(-120).join("") };
        break;
      case "tool_input_done":
        if (data.tool?.index === event.index) data.tool = { ...data.tool, done: true };
        break;
      case "text_delta":
        immediate = !data.text;
        data.text += event.content;
        data.tool = undefined;
        break;
      case "usage_delta":
        data.usage = event.content;
        immediate = false;
        break;
      case "usage":
        data.usage = undefined;
        break;
      case "text_done":
        for (const thought of data.thoughts) {
          if (previous.current) archive(thoughtLabel(previous.current));
          previous.current = thought;
        }
        partial.current = "";
        reset();
        return;
      default:
        return;
    }
    if (immediate) flush();
    else timer.current ??= setTimeout(flush, 32);
  }

  return {
    frame, handle, reset, expanded,
    latest: frame.thoughts.at(-1) ?? previous.current,
    toggle: () => setExpanded((value) => !value),
    incomplete: () => buffer.current.text || partial.current,
  };
}
