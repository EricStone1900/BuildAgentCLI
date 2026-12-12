# 仓库贡献指南

## 项目结构与模块划分

- 保持 `src/cli.ts` 入口轻量。在 `src/commands/program.ts` 注册 Commander 选项，通过动态 `import()` 按需加载命令实现。查看版本和帮助时应跳过 AI SDK 的加载。
- `src/agent/` 包含模型调用循环、提示词、工具注册表和执行器。将新工具放在 `src/agent/tools/`，并在 `src/agent/tools.ts` 中注册。仅当工具可以与其他工具安全并行执行时，才将 `isConcurrencySafe` 设为 `true`。
- `src/streaming/` 负责处理流式事件和超时。`src/ui/` 包含 Ink 组件和纯文本输出逻辑。纯文本模式下，回答写入标准输出（stdout），诊断信息写入标准错误（stderr）。
- `scripts/` 存放构建和性能测试脚本。`dist/` 由构建过程生成，请修改对应的源文件。

## 构建、测试与本地开发

使用 Node.js 24 或更高版本，在仓库根目录运行以下命令。

- `npm ci` 按锁文件安装依赖。
- `npm run build` 使用 esbuild 构建 CLI 入口和分包。修改源码后，先重新构建，再运行 `npm start`。
- `npm start -- agent --read-only` 启动交互式 Agent，仅启用只读工具。
- `npm run typecheck` 执行 TypeScript 严格类型检查，不生成文件。
- `npm test` 重新构建 CLI 并运行全部测试。
- `npm run benchmark:startup` 测量启动和首次响应耗时。追加 `-- --no-tty` 可跳过依赖 Python 3 的伪终端测试。

## 代码风格与命名

使用两个空格缩进、双引号和分号。遵循 NodeNext 的 ESM 约定，TypeScript 相对导入路径使用 `.js` 扩展名，仅导入类型时使用 `import type`。

文件名用短横线分隔小写单词（kebab-case），组件名和类名使用 PascalCase，函数名使用 camelCase。项目尚未配置格式化工具或代码风格检查工具，请与相邻代码的格式保持一致。

## 测试规范

测试文件按 `test/*.test.mjs` 命名，使用 `node:test` 和 `node:assert/strict`。构建后可用 `node --test test/agent.test.mjs` 单独运行 Agent 测试。

离线 API 测试复用 `test/fixtures/mock-deepseek.mjs` 和 `test/fixtures/sse.mjs`。测试应覆盖本次变更涉及的正常行为和异常路径。项目未设最低覆盖率。

## 提交与拉取请求

提交标题应简短，以动词原形描述变更。近期功能提交示例为 `feat: add prompt caching and rules`。

在拉取请求（PR）中概述行为变化，关联相关议题，并列出已运行的检查。界面改动请附终端输出或截图，性能优化请提供改动前后的实测数据。

## 配置与密钥

调用真实 API 时，可导出环境变量 `DS_API_KEY`，或参考 `.env.example` 在当前工作目录的 `.env` 中设置密钥。提交代码、编写测试数据或分享终端记录时，请确保其中不含密钥。
