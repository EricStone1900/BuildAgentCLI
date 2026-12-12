import { randomUUID } from "node:crypto";
import { mkdir, open, unlink } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

export function charCount(text: string) {
  let size = 0;
  for (const _ of text) size++;
  return size;
}

export function prefix(text: string, limit: number) {
  let end = 0;
  for (const char of text) {
    if (limit-- <= 0) break;
    end += char.length;
  }
  return text.slice(0, end);
}

export class ResultStorage {
  readonly directory = join(homedir(), ".jackcli", "sessions", randomUUID(), "tool-results");
  count = 0;

  async persist(text: string, signal?: AbortSignal) {
    signal?.throwIfAborted();
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    const path = join(this.directory, randomUUID() + ".txt");
    const file = await open(path, "wx", 0o600);
    try {
      try {
        await file.writeFile(text, { encoding: "utf8", signal });
      } finally {
        await file.close();
      }
    } catch (error) {
      await unlink(path).catch(() => {});
      throw error;
    }
    this.count++;
    return path;
  }
}
