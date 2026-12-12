import { useState } from "react";
import { Box, Text, useInput } from "ink";
import { updateInputHistory, type InputHistory } from "./input-history.js";

type PromptInputProps = {
  history: { current: InputHistory };
  onSubmit: (prompt: string) => boolean;
  onInterrupt: () => void;
  onExit: () => void;
  disabled?: boolean;
};

const segmenter = new Intl.Segmenter();

export function PromptInput({ history, onSubmit, onInterrupt, onExit, disabled = false }: PromptInputProps) {
  const [input, setInput] = useState(() => history.current.input);

  function update(action: Parameters<typeof updateInputHistory>[1]) {
    // A key can arrive before React commits the previous input update.
    history.current = updateInputHistory(history.current, action);
    setInput(history.current.input);
  }

  function submit() {
    const prompt = history.current.input.trim();
    if (!prompt) update({ type: "edit", input: "" });
    else if (onSubmit(prompt)) update({ type: "submit", input: prompt });
  }

  useInput((value, key) => {
    if ((key.ctrl && value === "c") || value.includes("\x03")) {
      onInterrupt();
      return;
    }
    if (disabled) return;
    if ((key.ctrl && value === "d") || value.includes("\x04") || key.escape) {
      onExit();
    } else if (key.upArrow) {
      update({ type: "previous" });
    } else if (key.downArrow) {
      update({ type: "next" });
    } else if (key.return) {
      submit();
    } else if (key.backspace || key.delete) {
      const draft = history.current.input;
      const last = segmenter.segment(draft).containing(draft.length - 1);
      if (last) update({ type: "edit", input: draft.slice(0, last.index) });
    } else if (!key.ctrl && !key.meta && !key.tab) {
      // A terminal can deliver the input and Enter in the same read.
      const newline = value.search(/[\r\n]/);
      const text = (newline < 0 ? value : value.slice(0, newline)).replace(/\p{Cc}/gu, "");
      if (text) update({ type: "edit", input: history.current.input + text });
      if (newline >= 0) submit();
    }
  });

  return (
    <Box flexDirection="column" borderStyle="single" borderLeft={false} borderRight={false}
      borderColor="gray" paddingX={1}>
      <Text wrap="wrap" dimColor={disabled}>
        <Text color={disabled ? "gray" : "green"} bold>{"❯ "}</Text>
        {input}
        {!disabled && <Text dimColor>█</Text>}
      </Text>
    </Box>
  );
}
