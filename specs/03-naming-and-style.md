# 规范 03：命名、目录与代码风格

> 级别：**强制**
> 适用：新建任何文件 / 标识符 / 测试脚本
> 关联：[07-testing.md](./07-testing.md)

## 1. 命名

| 类别 | 约定 | 例子 |
| --- | --- | --- |
| 目录 | 固定六层 + `web/` `scripts/` `examples/` | `src/features/` |
| 文件名 | kebab-case | `local-tools.ts`、`change-preview.ts` |
| 函数 / 变量 | camelCase；工厂用 `createXxx` | `createToolRegistry()` |
| 类型 / 接口 | PascalCase | `AgentRuntimeOptions` |
| 常量 | UPPER_SNAKE | `SOURCE_PRIORITY` |
| 工具变量 | `xxxTool`；工具**名**用 snake_case | `readFileTool` / `"read_file"` |
| MCP 工具名 | `mcp__<server>__<tool>` | `mcp__mock__echo` |
| 内置插件 | `extensions/builtin/<name>.ts`，导出 `<name>(pi)` 工厂 | `demoTools(pi)` |
| 测试脚本 | `scripts/<能力>-test.mjs` + 同名 npm script | `scripts/mcp-test.mjs` |

## 2. 代码风格

仓库**没有 lint / format 配置**，全靠约定：

- **tab 缩进**、**双引号**、**语句带分号**、`import type` 优先。
- ESM 相对导入带 `.js` 后缀（NodeNext）。
- **注释与标识符英文**；README / 规范 / 提交信息 **中文**。
- `tsconfig.json` 已开 `strict` + `noUncheckedIndexedAccess`，不要用 `any` / `as` 绕开类型问题。

## 3. 文件规模

**单文件超过约 300 行就考虑拆。** 已知的上限（拆之前别往里加能力）：

| 文件 | 行数 | 状态 |
| --- | --- | --- |
| `src/entries/admin/page.ts` | 3629 | 待拆（单文件页面装配） |
| `src/entries/admin/routes.ts` | 1492 | 待拆 |
| `src/entries/serve.ts` | 1296 | 待拆 |
| `src/features/tools/local-tools.ts` | 580 | 待按 fs / search / exec 拆 |
| `src/protocols/feishu/bot.ts` | 655 | 观察中 |
| `src/features/trigger/engine.ts` | 686 | 观察中 |
| `src/features/agent/worker.ts` | 652 | 观察中 |

拆分时**保持对外 API 不变**：`web-tools.ts` 拆出 `web/providers.ts`（厂商适配）、`web/config.ts`（控制台配置）、`web/html-to-markdown.ts`（页面转换）后，仍在顶部 re-export，插件与测试的 `import` 一行没改。

> 改规模口径后，同步更新本表与 `specs/02-plugins.md` 的引用。

## 4. 依赖纪律

- 运行时依赖白名单：`@earendil-works/pi-agent-core`、`@earendil-works/pi-ai`、`@agentclientprotocol/sdk`（`arch:test` 会查）。
- `ws` 只能出现在 `optionalDependencies`，且**缺失时必须降级**（WebSocket 传输不可用，HTTP 照常）。
- **不依赖 `pi-coding-agent`**：它会把依赖树从 10.5M 拉到 434M，而且内置工具与扩展宿主都在里面——本项目要自己写这两块。
- 新增运行时依赖要先回答「标准库为什么不够」；`devDependencies` 只放 `tsx` / `typescript` / `@types/node`。

## 5. 跨平台

- 路径、分隔符、`npm` 命令、停进程方式都按平台语义分支，不要假设 POSIX。
- 文档里涉及环境变量的命令**同时给 POSIX 与 PowerShell 写法**。
- Windows 相关改动要说明「是否真机验证过」。

## 6. 提交信息

中文、结构化（标题 + 新增 / 改动 / 测试 / 回归分段）、**一个提交一个主题**。详见 [09-docs-and-release.md](./09-docs-and-release.md)。
