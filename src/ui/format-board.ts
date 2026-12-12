import type { Board } from "../agent/runtime/agent-context.js";
import { cleanMessageText } from "./message.js";

const order = { in_progress: 0, pending: 1, completed: 2 };
const icons = { completed: "✓", in_progress: "◉", pending: "○" };

export function formatBoard({ items, jobs }: Board, limit = Infinity) {
  const done = items.filter((item) => item.status === "completed").length;
  const visible = items.length > limit ? [...items].sort((a, b) =>
    order[a.status] - order[b.status]).slice(0, limit) : items;
  return [
    ...(items.length ? [`任务  ${done}/${items.length}`] : []),
    ...visible.map((item) => `${icons[item.status]}  ${item.content}`),
    ...(visible.length < items.length ? [`另有 ${items.length - visible.length} 项`] : []),
    ...jobs.map((job) => `后台  ${job}`),
  ].map((line) => cleanMessageText(line).replace(/\s+/g, " "));
}
