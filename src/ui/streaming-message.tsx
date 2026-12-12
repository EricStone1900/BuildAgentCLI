import { useEffect, useState } from "react";
import { Box, Text } from "ink";

export function BlinkingCursor() {
  const [visible, setVisible] = useState(true);
  useEffect(() => {
    const timer = setInterval(() => setVisible((previous) => !previous), 500);
    return () => clearInterval(timer);
  }, []);

  return <Text dimColor>{visible ? "▍" : "\u00a0"}</Text>;
}

export function StreamingMessage({ content, cursor = true }: { content: string; cursor?: boolean }) {
  return (
    <Box paddingLeft={3} paddingRight={1} paddingTop={1}>
      <Text wrap="wrap">{content}{cursor && <BlinkingCursor />}</Text>
    </Box>
  );
}
