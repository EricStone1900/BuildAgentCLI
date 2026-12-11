# Build Agent CLI

使用 TypeScript 和 Node.js 开发的终端编程助手。通过 Anthropic SDK 调用 DeepSeek 的兼容接口。

## 本地运行

需要 Node.js 24 或更高版本。

```sh
npm ci
npm run build
npm start -- --help
```

在项目根目录创建 `.env`，参考 `.env.example` 设置 `DS_API_KEY`。如果已有 `.env`，直接编辑即可。`MODEL_NAME` 可选，默认使用 `deepseek-flash`。

```sh
npm start -- ask "用一句话解释什么是 AI Agent"
npm start -- chat
```

在 `chat` 中输入 `exit` 或按 Ctrl+D 退出。对话历史保存在当前进程中，每轮会随问题一起发给 DeepSeek。回答写入 stdout，token 用量、停止原因和错误信息写入 stderr。

运行 `npm run typecheck` 可单独检查类型。
