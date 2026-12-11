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

也可以运行 `npm start -- chat`。运行 `npm run typecheck` 可单独检查类型。
