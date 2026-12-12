import { useEffect, useState } from "react";
import { Text } from "ink";

const FRAMES = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];

export function Spinner({ label = "正在思考" }: { label?: string }) {
  const [frame, setFrame] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => setFrame((previous) => (previous + 1) % FRAMES.length), 80);
    return () => clearInterval(timer);
  }, []);

  return <Text color="yellow">{FRAMES[frame]} {label}…</Text>;
}
