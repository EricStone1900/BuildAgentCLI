import { readdir, unlink } from "node:fs/promises";
import { build } from "esbuild";

const chunks = new URL("../dist/chunks/", import.meta.url);
const entries = await readdir(chunks, { withFileTypes: true }).catch((error) => {
  if (error.code === "ENOENT") return [];
  throw error;
});
await Promise.all(entries.filter((entry) => entry.isFile() && entry.name.endsWith(".mjs"))
  .map((entry) => unlink(new URL(encodeURIComponent(entry.name), chunks))));

await build({
  entryPoints: ["src/cli.ts"],
  bundle: true,
  splitting: true,
  platform: "node",
  format: "esm",
  target: "node24",
  packages: "external",
  outdir: "dist",
  outExtension: { ".js": ".mjs" },
  chunkNames: "chunks/[name]-[hash]",
  logLevel: "info",
});
