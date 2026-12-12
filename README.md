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

`npm run build` 使用 esbuild 将项目源码打包到 `dist/cli.mjs`，运行时依赖由 npm 安装。执行 `npm link` 后，`jackcli` 和 `build-agent` 都会指向这个入口。修改源码后重新构建即可刷新已链接的命令。

运行 `npm pack` 会自动构建并生成可安装的 `.tgz` 包。

在运行命令的目录中创建 `.env`，参考 `.env.example` 设置 `DS_API_KEY`。也可以在 shell 中导出 `DS_API_KEY`，供任意目录下启动的命令使用。

```sh
jackcli
jackcli chat --model deepseek-flash --system "你是专家"
jackcli ask -m deepseek-flash -s "请简洁回答" "用一句话解释什么是 AI Agent"
jackcli --version
```

模型选择顺序为 `--model`（`-m`）、`MODEL_NAME`、`deepseek-flash`。`--system`（`-s`）会作为系统提示词发送给 DeepSeek，在 `chat` 的每一轮都生效。

在 `chat` 中输入 `exit` 或按 Ctrl+D 退出。对话历史保存在当前进程中，每轮会随问题一起发给 DeepSeek。回答写入 stdout，token 用量、停止原因和错误信息写入 stderr。

在 `jackcli chat` 或无参数的 `jackcli agent` 中输入 `/history`，即可在 stderr 查看当前消息的 `role`、`content` 类型及 UTF-8 字节数。文本按原文计量，内容块数组按 JSON 序列化后的大小计量。查看历史不会发送模型请求。

也可以运行 `npm start -- chat`。运行 `npm run typecheck` 可单独检查类型。

## 运行 Agent

```sh
jackcli agent "请调用工具并告诉我当前工作目录的绝对路径"
```

`agent` 在一次任务中可多次请求 DeepSeek。模型可以调用 `get_working_directory` 获取当前工作目录，也可以调用 `read_file` 读取本地 UTF-8 文本。`read_file` 接受绝对路径或相对于当前目录的路径，最多返回 10,000 字节，文件内容会发送给 DeepSeek。每次任务最多请求模型 10 次，可按 Ctrl+C 中断。

单条工具结果与同一轮的工具输出总量都以 10,000 字符为上限。超出时会截断内容，预算用完后为后续调用回传简短提示。最终回答写入 stdout，对话记录、工具摘要和累计用量写入 stderr。

## 执行本地命令

`jackcli exec <command>` 通过 `/bin/sh` 在当前目录执行命令，支持 macOS 和 Linux，无需配置 `DS_API_KEY`。

```sh
jackcli exec "printf 'hello\n'"
jackcli exec --timeout 1000 "sleep 5"
```

默认超时为 30 秒，可用 `-t` 或 `--timeout` 以毫秒为单位设置。超时会终止进程组并返回退出码 `124`。stdout 和 stderr 各最多保留 1 MiB，超出时会标记截断。

危险命令检查在启动进程前运行，用于拦截常见的危险写法。命令仍以当前用户的权限执行，请只传入你信任的命令。
