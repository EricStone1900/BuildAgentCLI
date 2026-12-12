# Build Agent CLI

使用 TypeScript 和 Node.js 开发的终端编程助手。通过 Anthropic SDK 调用 DeepSeek 的兼容接口。

## 本地运行

需要 Node.js 24 或更高版本。

```sh
npm ci
npm run build
npm link
jackcli --help
```

`npm run build` 使用 esbuild 生成 `dist/cli.mjs` 与 `dist/chunks/`。运行时依赖由 npm 安装。执行 `npm link` 后，`jackcli` 和 `build-agent` 都会指向这个入口。修改源码后重新构建即可刷新已链接的命令。

运行 `npm pack` 会自动构建并生成可安装的 `.tgz` 包。

在运行命令的目录中创建 `.env`，参考 `.env.example` 设置 `DS_API_KEY`。也可以在 shell 中导出 `DS_API_KEY`，供任意目录下启动的命令使用。

```sh
jackcli
jackcli chat --model deepseek-flash --system "你是专家"
jackcli ask -m deepseek-flash -s "请简洁回答" "用一句话解释什么是 AI Agent"
jackcli --version
```

`--system`（`-s`）会作为系统提示词发送给 DeepSeek，在 `chat` 的每一轮都生效。

在 `chat` 中输入 `exit` 或按 Ctrl+D 退出。对话历史保存在当前进程中，每轮会随问题一起发给 DeepSeek。回答写入 stdout，token 用量、停止原因和错误信息写入 stderr。

在 `jackcli chat` 或无参数的 `jackcli agent` 中输入 `/history`，即可在 stderr 查看当前消息的 `role`、`content` 类型及 UTF-8 字节数。文本按原文计量，内容块数组按 JSON 序列化后的大小计量。查看历史不会发送模型请求。

也可以运行 `npm start -- chat`。运行 `npm run typecheck` 可单独检查类型。

## 启动性能

`jackcli --version` 和 `jackcli -V` 走轻量入口。帮助由 Commander 生成，各命令按需加载实现。交互会话在首个模型请求时加载 SDK 并初始化客户端。全局配置、最近的项目配置和 `.env` 并行读取，规则文件在每次任务开始时重新读取。

```sh
jackcli agent --profile
CLI_PROFILE=1 jackcli --version
npm run benchmark:startup
npm run benchmark:startup -- --samples 20 --baseline /path/to/baseline/dist/cli.mjs
```

性能报告写入 stderr。启动报告以 Node 进程启动为计时起点。首次请求报告从开始加载 SDK 到准备发送请求单独计时，可排除用户在终端等待的时间。相邻打点的时间差表示两次事件的间隔，重叠阶段可用各自的起止打点计算。

基准脚本每个场景先预热一次，再用独立进程重复采样，默认 20 次，输出 Min、P50、P95 和 Max。TTY 场景使用 Python 3 和 POSIX 伪终端，`--no-tty` 可只跑命令行场景。模型请求使用模拟响应。对比时请使用同一台机器、同一 Node.js 版本和相同的采样参数，并保留基线构建的完整分包。

分析启动回归时，可先用基准找出变慢的命令，再用 `--profile` 找到耗时增加的阶段，并用模块加载测试确认依赖何时进入进程。将依赖移到首次请求时，分别比较欢迎页和提问后的耗时。

## 会话成本

`ask`、`chat` 和 `agent` 会显示会话累计输入、输出 token 和预估费用。Ink 中收到流式用量事件时会实时刷新，纯文本模式在请求结算时写入 stderr。交互中输入 `/cost` 可查看模型、已返回用量的请求次数、缓存命中率、输入和输出的分项费用以及合计。这个命令在本地执行，可在首轮提问前使用。

一次 Agent 任务可能多次请求模型，每次返回的用量都计入会话，包括输出截断或随后回滚的轮次。请求失败或中断时，只累计已经收到的用量。退出进程后统计清零。

人民币估算区间的两端分别按空闲和高峰费率计算，缓存命中的输入单独计价。内置价格核对日期为 2026-12-12，未知模型仍统计 token，并将费用标为未知。实际费用以服务商账单为准。[DeepSeek 官方定价](https://api-docs.deepseek.com/zh-cn/quick_start/pricing/)

## 配置

每个字段独立按 **CLI 参数 > 环境变量 > 项目配置 > 全局配置 > 默认值** 取值。已导出的环境变量优先于当前目录 `.env` 中的同名变量。项目配置使用从当前目录向上找到的最近一份 `.jackcli.json`，全局配置位于 `~/.jackcli/config.json`。两个 JSON 文件都可以只写需要覆盖的字段，例如 `{"maxTurns": 6}`。

| JSON 字段 | CLI 参数 | 环境变量 | 默认值 |
| --- | --- | --- | --- |
| `model` | `-m, --model` | `MODEL_NAME` | `deepseek-flash` |
| `systemPrompt` | `-s, --system` | `JACKCLI_SYSTEM_PROMPT` | 未设置 |
| `taskMode` | `agent --task-mode` | `JACKCLI_TASK_MODE` | `todo` |
| `maxTurns` | `agent --max-turns` | `JACKCLI_MAX_TURNS` | 10 |
| `contextWindowTokens` | — | `JACKCLI_CONTEXT_WINDOW_TOKENS` | 200,000 |
| `autoCompactBuffer` | — | `JACKCLI_AUTO_COMPACT_BUFFER` | 13,000 |
| `microCompactKeepRecent` | — | `JACKCLI_MICRO_COMPACT_KEEP_RECENT` | 5 |
| `toolResultMaxChars` | — | `JACKCLI_TOOL_RESULT_MAX_CHARS` | 50,000 |
| `toolResultBudgetChars` | — | `JACKCLI_TOOL_RESULT_BUDGET_CHARS` | 200,000 |
| `shellTimeoutMs` | `exec -t, --timeout` | `JACKCLI_SHELL_TIMEOUT_MS` | 30,000 毫秒 |
| `shellMaxOutputBytes` | `exec --max-output-bytes` | `JACKCLI_SHELL_MAX_OUTPUT_BYTES` | stdout、stderr 各 1 MiB |

在 `chat` 和交互式 `agent` 中输入 `/config`，即可查看每项的生效值和来源。`DS_API_KEY` 从环境变量或当前目录的 `.env` 读取，不在 `/config` 中显示。

## 运行 Agent

```sh
jackcli agent
jackcli agent "请调用工具并告诉我当前工作目录的绝对路径"
jackcli agent "请用 bash 工具执行 ls -1，并总结当前目录的文件"
```

`agent` 在一次任务中可多次请求 DeepSeek。每次任务默认最多请求模型 10 次，可按 Ctrl+C 中断。

未配置 `systemPrompt` 时，Agent 按身份、工具指南、回复规范和环境四段生成系统提示词。工具指南来自实际启用的工具，环境段包含平台、架构、工作目录、本地日期和时区等运行信息。工具集合保持不变时，同一任务内的模型请求和重试复用同一份提示词。设置 `--system` 或配置项 `systemPrompt` 会完整覆盖默认提示词，显式空字符串也会生效。

在终端直接运行 `jackcli agent` 会启动 Ink 界面。输入任务后按 Enter 提交，工具调用和结果会随执行进度显示。空闲时可按 Esc、Ctrl+D 或输入 `exit` 退出。输入 `/history`、`/config` 或 `/cost` 可查看会话信息。

欢迎页显示当前工作目录、模型、工具数量和运行模式，首次提交后进入对话视图。输入 `/help` 查看内置命令，输入 `/exit` 或 `/quit` 退出。使用 `/clear` 清空终端当前对话显示，模型上下文、用量和输入历史会保留。终端的滚动缓冲区可能保留之前输出。

### 提示词缓存

默认 Agent 将身份、工具指南和回复规范合并为静态前缀，并发送带 `cache_control: { type: "ephemeral" }` 的文本块。环境信息和规则放在后续文本块中。API 工具列表、工具指南和 `/tools` 都按工具名排序，相同的工具集合会生成相同顺序的声明。只读模式使用过滤后的工具集合。

输入 `/prompt` 查看缓存边界、标记和静态内容的字符占比，输入 `/prompt full` 查看带 `DYNAMIC_BOUNDARY` 的完整预览。边界标记只用于预览，模型收到的是分开的文本块。DeepSeek 自动匹配可复用的上下文前缀，实际命中率以 `/cost` 中的 API 用量为准。[DeepSeek 上下文缓存](https://api-docs.deepseek.com/guides/kv_cache/)

### 规则文件

自动组装系统提示词时，Agent 依次读取以下文件，并把有效内容放进动态 `rules` 段。规则内容会随系统提示词发送给模型。

| 层级 | 位置 | 用途 |
| --- | --- | --- |
| Global | `~/.jackcli/RULES.md` | 个人偏好，例如使用中文回复 |
| Project | `{root}/RULES.md` | 团队规范，例如使用 ESM |
| Local | `{cwd}/RULES.md` | 当前子目录的约定，例如测试目录的运行方式 |

从当前目录向上找最近的 `package.json` 文件或 `.git` 目录或文件来确定项目根。找不到标记时使用当前目录。当前目录就是项目根时只加载一次。中间目录的规则不参与加载，缺失、空白或无法读取的规则文件会跳过。发生冲突时，Local 优先于 Project，Project 优先于 Global。规则改动在下一次任务开始时生效，自定义系统提示词会覆盖规则段。

输入 `/rules` 查看生效的规则文件来源，输入 `/init` 在当前目录创建规则模板。为保护已有内容，`/init` 使用独占创建，`--read-only` 下会拒绝创建。两条命令均在本地执行。

按 ↑ 和 ↓ 可浏览本次会话提交过的问题和快捷命令，翻回最新位置会恢复当前草稿。执行任务时输入框会锁定。底部状态栏根据终端宽度显示模型、消息数、工具数、只读模式和快捷键。

### 流式输出与思考模式

Agent 默认开启思考模式，每轮请求的 `max_tokens` 为 16,384。运行 `jackcli agent --no-thinking` 可关闭思考模式并使用 1,024 的输出上限。启用思考模式可能增加响应时间和费用。

Ink 会预览最近 120 个思考字符，收到完整思考块后自动折叠。按 Ctrl+O 展开或折叠最近一次思考，较早的思考块只显示摘要。正文和工具参数分片到达时，闪烁光标会接替等待动画。界面立即显示首段，随后以约 32 毫秒为间隔合并刷新。工具参数预览最多显示 120 个字符。Agent 收到完整响应并校验参数后才执行工具。

从发起请求开始，连续 60 秒没有收到有效流式事件，或遇到断流、损坏的工具 JSON 时，Agent 会丢弃本轮临时预览，用相同上下文切换到非流式请求。每轮最多切换一次，下一轮恢复流式。两次请求各自返回的用量都计入会话。回退失败时，Ink 将原有正文片段标记为未完成。Ctrl+C 会直接中断任务并退出。

向上滚动终端可查看当前会话的对话。消息列表会区分用户输入、助手回答、工具调用和工具结果。助手回答中的反引号围栏代码块会带边框，工具结果最多显示前 5 行的摘要。输入 `/history` 可查看发送给模型的消息结构。

交互模式下输入 `/tools` 可查看当前可用的工具、用途、读写权限和并发属性。使用 `--read-only` 时，模型可以查询目录、读取和搜索文件、发现和加载技能，以及维护内存清单或查询持久化任务。文件写入、Bash、普通子 Agent 委派和持久化任务写入均禁用。该选项适用于交互和单次任务。

### 规划与任务进度

默认使用 `todo` 内存清单。默认提示词引导模型在复杂任务开始前规划，简单问题可以直接回答。是否规划由模型判断。自定义 `--system` 会覆盖这段引导，工具仍会校验状态和权限。

```sh
jackcli agent "先拆解任务，再逐项分析 CLI 的启动过程并验证结论"
jackcli agent --task-mode task "列出已有任务，给尚未完成的工作建立依赖关系"
jackcli agent --task-mode task --read-only "查看哪些任务已解除阻塞"
```

| 模式 | 模型工具 | 状态范围 |
| --- | --- | --- |
| `todo` | `todo_write` | 每个 Agent 独立，全部完成后清空 |
| `task` | `task_create`、`task_update`、`task_list`、按需启用的 `task_get` | 当前工作目录共享，保留完成记录，可跨会话恢复 |

两组工具互斥。状态从 `pending` 到 `in_progress` 再到 `completed`，暂停时可从 `in_progress` 退回 `pending`。Todo 同时最多一项进行中。首次调用可直接将第一项设为进行中。默认全量替换，使用 `merge: true` 后可以只传变化的 ID 和状态，新增项仍需填写内容。以下两行代表两次模型工具输入。

```jsonl
{"todos":[{"id":"a","content":"分析入口","status":"in_progress"},{"id":"b","content":"验证启动","status":"pending"}]}
{"merge":true,"todos":[{"id":"a","status":"completed"},{"id":"b","status":"in_progress"}]}
```

Ink 在输入框上方显示进度。纯文本模式把进度写入 stderr。

```text
任务 1/2
✓ 分析入口
◉ 验证启动
```

Task 模式下，创建任务要提供 `title` 和 `description`。如果任务 2 依赖任务 1，给任务 2 设置 `"blockedBy":["1"]`，系统会在任务 1 的 `blocks` 中加入 `"2"`。更新任一侧的数组会替换该侧依赖，空数组会清除该侧依赖。缺失依赖、循环和提前开工会被拒绝。可用 `assignee` 标注负责人。领取任务后，只有领取它的 Agent 可以更新其执行状态。

记录保存在当前目录的 `.jackcli/tasks/`，每项一个 JSON 文件，`metadata.json` 记录下一个 ID 和版本。写操作持有目录锁。中断时留下的 `pending.json` 是已提交的完整快照，读取立即可见，下一次写入会补齐各文件。请保留这些文件并避免提交到版本库，任务描述可能包含敏感信息。重启后会根据本机进程存活情况识别中断的任务，将其视为待处理。不会自动重放命令。

### 子 Agent 与后台任务

模型通过 `agent` 委派独立工作。子 Agent 有独立的消息历史、上下文压缩和 Todo，共享当前工作目录、模型、会话费用和持久化任务图。共享目录中的改动立即对其他 Agent 可见，建议把并行写入分配给不同文件。子 Agent 最多请求模型 8 轮，主 Agent 的上限更低时沿用较低值。子 Agent 无法再调用 `agent`。Skill fork 等创建子上下文的操作最多嵌套 3 层。

```jsonl
{"task":"检查项目中的测试入口，报告文件位置","readOnly":true}
{"task":"分析各模块的依赖关系","runInBackground":true}
```

同步调用会等待子 Agent 返回，并跟随父请求取消。后台调用立即返回 `agentId`，默认只读，最多同时运行 3 个。Task 模式还会返回 `taskId`，传入已有的待处理任务 ID 可直接领取，省略时自动创建。调度器负责更新任务记录。子 Agent 正常返回后标记完成，调用失败或取消时释放为待处理。完成状态表示执行流程结束，具体结果请核对返回内容。

后台任务有独立取消信号。模型可以单独调用 `agent` 并只传 `{"cancelAgentId":"返回的 agentId"}`。结果会显示在终端，并通过 `task-notification` 随主 Agent 的下一次请求送达。交互会话退出时会取消仍在运行的后台任务，单次调用会等待已启动的后台任务结束。Ctrl+C 中止并退出。后台进程不会跨 CLI 重启继续执行。

### 按需加载技能

模型通过 `tool_search` 按关键词搜索，或传入 `{"query":"select:skill"}` 精确启用工具。匹配的声明从下一轮请求起出现在当前 Agent 的工具列表中。`task_get` 使用相同机制。搜索不会扩大权限。

调用 `skill` 时传入空对象可列出本地技能。按名称或目录名匹配，优先顺序为当前目录的 `SKILL.md`、`.skills/<名称>/SKILL.md`、`.jackcli/skills/<名称>/SKILL.md` 和个人目录的 `~/.jackcli/skills/<名称>/SKILL.md`。示例文件 `.skills/review/SKILL.md` 如下。

```markdown
---
name: review
description: 检查变更与回归风险
mode: inline
---

检查变更涉及的调用点，根据已有测试报告缺失的边界用例。
```

YAML 头可省略，默认从 Markdown 一级标题和首段提取名称和描述。技能正文不会写入系统提示词。

- `inline` 通过工具结果返回正文。
- `fork` 在隔离的子 Agent 中执行技能，可通过 `task` 指定目标，父 Agent 收到执行结果。只读权限会继承。
- `remote` 按名称加载预先信任的 HTTPS 文件。仅接受进程中显式导出的映射，例如 `export JACKCLI_REMOTE_SKILLS='{"review":"https://example.org/review/SKILL.md"}'`。请将示例地址替换为受信任的实际地址。默认关闭，禁止重定向，超时 10 秒。远程内容按工具结果返回。

单份技能文件限 128 KiB。使用前请检查技能来源与指令内容。

### 工具并行执行

Agent 校验完整的模型响应后，按调用顺序调度工具。连续的并发安全工具每批最多同时运行 4 个。写文件、编辑文件和 Bash 独占执行。结果通过 `tool_use_id` 配对，并按原调用顺序回传。Ink 会显示当前并行批次的完成进度。

已启用的 Bash 工具执行失败时，Agent 会取消本轮尚未启动的调用，并给每个调用回传取消结果。普通工具错误只影响出错的调用。Ctrl+C 会取消正在执行的工具并终止整个任务。

```sh
jackcli agent --read-only
jackcli agent --read-only "用 grep 找到 src 里的 TODO"
```

- `get_working_directory` 获取当前工作目录的绝对路径。
- `read_file` 读取本地 UTF-8 文本，接受绝对路径或相对于当前目录的路径，每次最多读取 1 MiB。可用 `offset` 和 `limit` 按 UTF-8 字节分页，起点须在字符边界，页长范围 4 到 1,048,576。截断提示会给出下一页的起点。读取持久化结果时可用 `limit: 8000` 分页，避免再次产生大预览。
- `file_write` 接收工作目录内的相对 `path` 和完整的 UTF-8 文本 `content`。它会创建缺失的父目录，通过原子替换创建或覆盖普通文件，并拒绝包含 `..` 的路径段和符号链接。
- `file_edit` 接收相对 `path`、`old_string` 和 `new_string`，在已有文件中精确替换唯一匹配的片段。找不到时回传带行号的短预览，多处匹配时提示增加上下文。单点修改用 `file_edit`，新建或生成整个文件用 `file_write`。
- `glob` 用 `pattern` 匹配文件路径，例如 `**/*.ts`。可用相对 `path` 限定搜索目录。
- `grep` 用忽略大小写的正则 `pattern` 搜索文本，返回工作区相对路径、行号和匹配行。可用相对 `path` 限定文件或目录，用 `include` 按扩展名过滤，例如 `ts`。它会跳过二进制文件和超过 1 MiB 的文件。
- `bash` 接收一个 `command` 字符串，通过与 `jackcli exec` 相同的执行器，在 Agent 的工作目录用 `/bin/sh` 运行命令。执行器在启动前检查危险命令，工具将退出码和捕获的输出回传给 DeepSeek。

```sh
jackcli agent '用 glob 查找 **/*.ts，再用 grep 在 src 中搜索 TODO，并给出行号'
```

`bash` 使用 [配置](#配置) 中的 `shellTimeoutMs` 和 `shellMaxOutputBytes`。可通过项目或全局 JSON 配置设置，也可用环境变量覆盖。默认每条命令超时 30 秒，stdout 和 stderr 各最多保留 1 MiB。下面的示例把超时设为 5 秒，并把每个输出流的上限设为 4,096 字节。

```sh
JACKCLI_SHELL_TIMEOUT_MS=5000 JACKCLI_SHELL_MAX_OUTPUT_BYTES=4096 \
  jackcli agent "请用 bash 工具执行 ls -1，并总结当前目录的文件"
```

### 上下文管理

交互式 Agent 输入 `/context` 可在本地查看占用估算、阈值、压缩次数、节省量、持久化次数和熔断状态。`/history` 显示当前模型消息结构，历史摘要标有 `compact_boundary`。终端保留已经显示的对话。普通 `chat` 和 `ask` 不生成历史摘要。

每次请求前，Agent 将系统提示词、工具声明及消息（含工具参数）序列化，以约 3 个 UTF-8 字节为一个 token 估算，并参考最近一次实际输入用量补足低估。窗口是本地管理预算，请按模型调整。窗口必须大于输出预留与安全缓冲区之和。默认思考模式下，200,000 减去 16,384 和 13,000 后得到自动压缩阈值 170,616。关闭思考时只预留 1,024 个输出 token。

1. 到达阈值的 70% 后，本地微压缩保留最近 5 个可清理结果，缩短更早的 `read_file`、`bash`、`grep` 和 `glob` 成功输出，保留工具 ID、错误及磁盘引用。
2. 仍达到阈值时，向相同模型请求结构化摘要，保留当前指令及近期完整工具交换。摘要可能省略细节，必要时请重新读取文件。摘要请求不调用工具，费用计入 `/cost`，不占用 `maxTurns`。
3. 服务端明确报告输入过长时，进一步缩短工具结果和历史，最多重发一次当前模型请求。若摘要请求也过长，缩减其输入后最多再试一次。若无法释放空间，请缩短输入或重启会话。

空摘要、未完成的摘要和无节省的摘要都会被丢弃。连续三次压缩失败后，本会话停止模型摘要请求，本地清理继续生效。压缩成功清零失败计数，取消不计失败。任务失败时恢复此前模型历史，已执行的工具操作及 API 费用仍然保留。

### 大工具输出

在工具自身的捕获限制内，单项超过 50,000 字符时，Agent 将该项结果写入磁盘，给模型返回路径、总字符数和前 2,000 个 Unicode 码点的预览。同一次模型回复的所有工具结果共用 200,000 字符预算，按结果从大到小替换，预览也计入预算。极小预算或紧急压缩时预览会进一步缩短。重复发送复用已确定的内容和路径，避免无故改变缓存前缀。发生压缩后前缀可能变化。

文件按会话存放在 `~/.jackcli/sessions/<会话 ID>/tool-results/`。首次需要时创建，目录权限为 0700，文件权限为 0600。只读模式也会使用这个用户目录。**结果可能包含敏感数据，退出后仍保留在磁盘。** 不再需要时可手动删除对应会话目录。写入失败时会提示并截断输出。Shell 捕获、搜索条数和文件分页的限制仍然生效，持久化仅保存工具实际返回的内容。

单次任务、管道输入和重定向使用纯文本输出，最终回答写入 stdout，对话记录、工具摘要和累计用量写入 stderr。

## 执行本地命令

`jackcli exec <command>` 通过 `/bin/sh` 在当前目录执行命令，支持 macOS 和 Linux，无需配置 `DS_API_KEY`。

```sh
jackcli exec "printf 'hello\n'"
jackcli exec --timeout 1000 "sleep 5"
```

默认超时为 30 秒，可用 `-t` 或 `--timeout` 以毫秒为单位设置。超时会终止进程组并返回退出码 `124`。stdout 和 stderr 默认各最多保留 1 MiB，可用 `--max-output-bytes` 修改，超出时会标记截断。

危险命令检查在启动进程前运行，用于拦截常见的危险写法。命令仍以当前用户的权限执行，请只传入你信任的命令。
