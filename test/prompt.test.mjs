import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { arch, platform } from "node:os";
import { test } from "node:test";

const source = new URL("../src/", import.meta.url).href;
const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.startsWith(source) && specifier.startsWith(".") && specifier.endsWith(".js")) {
      return nextResolve(specifier.slice(0, -3) + ".ts", context);
    }
    return nextResolve(specifier, context);
  },
});
const {
  DYNAMIC_BOUNDARY, buildSystemPrompt, describeSystemPrompt, formatSystemPromptPreview,
  sectionsToString, splitPromptForCache,
} = await import("../src/agent/prompt.ts");
hooks.deregister();

const tool = (name, isReadOnly = true) => ({ name, isReadOnly, schema: { description: `Description of ${name}.` } });

test("the prompt's stable sections precede local environment data", () => {
  const tools = [tool("my_search"), tool("bash", false)];
  const first = buildSystemPrompt({ tools, cwd: "/workspace/project", now: new Date(2026, 11, 12, 23, 59) });
  const later = buildSystemPrompt({ tools, cwd: "/elsewhere/demo", now: new Date(2026, 11, 13, 0, 1) });
  assert.deepEqual(first.map(({ name, cacheable }) => [name, cacheable]), [
    ["identity", true], ["tool-guide", true], ["style", true], ["environment", false],
  ]);
  assert.deepEqual(first.slice(0, -1), later.slice(0, -1));
  assert.deepEqual(splitPromptForCache(first)[0], splitPromptForCache(later)[0]);
  assert.notDeepEqual(splitPromptForCache(first)[1], splitPromptForCache(later)[1]);
  assert.ok(first[3].content.includes(`- Platform: ${platform()}\n- Architecture: ${arch()}`));
  assert.match(first[3].content, /- Working directory: "\/workspace\/project"/);
  assert.match(first[3].content, /- Project: "project"/);
  assert.match(first[3].content, /- Date: 2026-12-12/);
  assert.match(later[3].content, /- Date: 2026-12-13/);
  assert.match(first[3].content, /- Login shell: .+\n- Tool shell: \/bin\/sh/);
  assert.match(first[3].content, /- Timezone: \S+/);
  const text = sectionsToString(first);
  assert.equal(text, first.map(({ content }) => content).join("\n\n"));
  assert.match(describeSystemPrompt({ text, sections: first }, tools.length), /tool-guide · \d+ 字符 · 静态/);
  assert.doesNotMatch(text, /__DYNAMIC_BOUNDARY__/);
  assert.equal(formatSystemPromptPreview({ text, sections: first }),
    first.slice(0, 3).map(({ content }) => content).join("\n\n") +
    `\n\n────── ${DYNAMIC_BOUNDARY} ──────\n\n` + first[3].content);
});

test("the first dynamic section ends the cacheable prefix without parsing rule text", () => {
  const sections = [
    { name: "identity", content: "static", cacheable: true },
    { name: "rules", content: `Literal ${DYNAMIC_BOUNDARY} in a rule`, cacheable: false },
    { name: "style", content: "later", cacheable: true },
  ];
  assert.deepEqual(splitPromptForCache(sections), [
    { text: "static", cacheScope: "ephemeral" },
    { text: `Literal ${DYNAMIC_BOUNDARY} in a rule\n\nlater`, cacheScope: null },
  ]);
  assert.deepEqual(splitPromptForCache(sections.slice(0, 1)), [{ text: "static", cacheScope: "ephemeral" }]);
  assert.deepEqual(splitPromptForCache(sections.slice(1)), [
    { text: `Literal ${DYNAMIC_BOUNDARY} in a rule\n\nlater`, cacheScope: null },
  ]);
  assert.deepEqual(splitPromptForCache([{ ...sections[0], content: " " }]), []);
  assert.equal(formatSystemPromptPreview({ text: "", sections: null }), "（空系统提示词）");
});

test("the guide reflects registered tools and their permissions", () => {
  const sections = buildSystemPrompt({ tools: [tool("new_search"), tool("read_file")], cwd: "/project" });
  const prompt = sectionsToString(sections);
  assert.match(prompt, /- new_search \[read-only\]: Description of new_search\./);
  assert.match(prompt, /Use read_file to inspect/);
  assert.match(prompt, /This session is read-only/);
  assert.doesNotMatch(prompt, /file_write|file_edit|glob|grep|bash|Tool shell/);
  assert.match(describeSystemPrompt({ text: "", sections: null }, 2), /自定义覆盖[\s\S]*总长度 · 0 字符/);
});
