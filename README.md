# steve

一个最小但完整的流式对话 Agent。直接基于 **`@earendil-works/pi-agent-core`**（Agent 循环 / 状态 / 工具 / 事件）与 **`@earendil-works/pi-ai`**（各家模型 API 的统一流式适配层）编写。
同一个内核，四种用法：**终端 CLI**、**ACP 服务端**（接编辑器 / TUI / 桌面与 Web 应用）、**常驻 HTTP/SSE 服务**、**聊天机器人**（飞书 / 微信）。

## 能做什么

- **终端里流式输出**文本与思考过程（thinking），单次提问或 REPL。
- **16 个内置工具**：6 个本地工具（读 / 写 / 改 / 搜 / 跑命令，写与执行要批准）+ 2 个联网工具 + 技能工具 + 3 个提醒工具（建 / 列 / 删）+ 3 个记忆工具（记住 / 回忆 / 忘记）+ 1 个演示工具，支持并行工具调用。
- **开箱即用的联网**：`web_search`（无 key 走 DuckDuckGo，配 key 换成 Tavily / Exa / Brave）与 `web_fetch`；内网地址一律拒绝。
- **三种线上协议，切换只改 `.env`**：`anthropic-messages`、`openai-completions`、`openai-responses`。
- **失败自动重试**，并把失败轮次从上下文里剔除后再重试；上下文满了自动压缩。
- **ACP（Agent Client Protocol）**：stdio + Streamable HTTP/WebSocket 两种传输。
- **常驻服务 `steve-serve`**：事件日志、运行执行器、watch 触发器（事件 / 文件 / 定时 / webhook）、HTTP/SSE，自带管理后台 `/admin`。
- **权限与审批**：三档等级，控制台 / 飞书 / 微信三处都能批准；毁灭性命令在任何等级下都被拒绝。
- **技能（Skill）**：`~/.steve/skills/<name>/SKILL.md` 就是一份按需加载的操作手册 —— 系统提示里只有名字和一句话用途，模型需要时才用 `skill` 工具读正文、再读同目录附件；改动与新增即时生效，控制台「技能」页可查看、详情、新建。
- **长期记忆**：`~/.steve/memory` 里一份画像（`profile.md`）加一份事实（`facts.jsonl`），说「记住……」就用 `remember` 写下来；每次对话自动带上画像、长期记忆与和当前问题相关的事实，`recall` / `forget` 可查可删，`/memory` 与控制台「记忆」页管同一份文件。
- **定时提醒**：直接说「1 分钟后提醒我开会」「每天早上九点念一遍待办」就会到点跑一次，并把结果**推回你说话的那个渠道**（飞书 / 微信 / 控制台）；模型手上有 `schedule_reminder`，后台「定时提醒」页读写的是同一份 `~/.steve/reminders.json`，改完即时生效、重启不丢。
- **说一半还能补**：它正在干活时你再发一句，这句话会被**折进正在跑的那一轮**（不新开任务、不打断、不丢），只有 `/new` 开头才会另起一件事。
- **会话绑定**：飞书群 / 微信用户各自绑一条会话，后台「🔗 会话」页可改绑、新开、解除；两个渠道绑同一条流就是同一个对话。聊天里 `/new` 换会话（旧会话保留）、`/sessions` 看列表、`/resume` 切回。
- **执行轨迹**：后台「🧭 执行轨迹」页能按会话（或直接从飞书/微信对话）打开一条请求的完整链路——请求 → 运行 → 每轮 → 每次工具调用，含参数、返回、耗时和失败原因；参数默认遮住密钥，勾「显示原文」才给全。
- **MCP 热加载**：`~/.steve/mcp.json` 里加/改/删 server 立即生效，控制台「MCP 服务」页也能直接配；不重启、不抖工具表，`/mcp` 在控制台、飞书、微信、HTTP 里都能问。
- **插件化**：一切能力走插件（`registerTool` / `registerCommand` / `registerMcpServer` / `registerTrigger`），CLI 与 ACP 两端同时生效。
- **pi 扩展也能跑**：为 pi 写的扩展（`export default (pi) => {}`）放进 `~/.steve/pi-extensions`，或从后台「🧱 扩展」页粘贴源码导入；可看源码、启停、删除，改完立即生效。不引入 `pi-coding-agent`。
- **零运行时依赖**（pi 两个包 + ACP SDK），另带离线 mock server 与 ACP 客户端脚本方便本地验证。
- **工程约定可机检**：`npm run arch:test` 查架构契约与发布卫生，`npm run verify` 一键跑全套回归。

## 快速开始

需要 Node ≥ 22.19。

```bash
npm install
mkdir -p ~/.steve && cp .env.example ~/.steve/.env   # 填 LLM_API_KEY / LLM_MODEL_ID / LLM_BASE_URL
npm run dev                                          # 交互式对话
npm run dev "现在几点？顺便算一下 128*37+15"           # 单次提问
npm run dev -- --read-only                           # 只读模式
npm run build && npm start                           # 用构建产物
```

```powershell
# PowerShell
New-Item -ItemType Directory -Force "$HOME\.steve" | Out-Null
Copy-Item .env.example "$HOME\.steve\.env"
npm run dev
```

**没配模型也能先把服务跑起来**：`steve start` / `steve-serve` 不会因为缺 `LLM_API_KEY` 就退出，服务照常监听、控制台照常可访问，到「模型供应商」里加一个并激活，**下一条消息就会用上，不需要重启**。CLI 与 ACP 入口仍要求启动时有可用模型。

**不想配 key**：用自带的离线 mock 网关（三种协议都支持）：

```bash
npm run mock &   # 127.0.0.1:8899
LLM_API_KEY=mock LLM_MODEL_ID=mock LLM_BASE_URL=http://127.0.0.1:8899/anthropic npm run dev
# 问"现在几点了"触发工具调用；"boom" 触发工具报错；"flaky" 触发两次 429 重试；"rm -rf" 触发危险命令
```

## 架构一图

自下而上五层，**只允许上层依赖下层**：

| 层 | 目录 | 职责 |
| --- | --- | --- |
| L1 入口 | `src/entries/` | CLI、ACP 启动参数、常驻服务 `serve.ts`、管理后台 |
| L2 协议 | `src/protocols/` | ACP 服务端、HTTP/SSE 基础层、飞书机器人 |
| L3 功能 | `src/features/` | 会话运行时、事件日志与折叠、投影、权限、技能、定时提醒、执行轨迹、本地 / 联网工具、worker、触发器 |
| L3′ 拓展 | `src/extensions/` | 插件宿主 + 内置插件（一切能力都由插件贡献） |
| L4 内核 | `src/kernel/` | **唯一**装配 pi `Agent` 的地方 |
| L5 模型 | `src/model/` | pi-ai 对接：配置、`Model` 构造、`StreamFn` |

```
   用户输入 ─▶ 入口层 ─▶ 功能层（runtime / ACP session） ─▶ createKernelAgent()   ← src/kernel/agent.ts
                                                              │ 组装 Context(systemPrompt, messages, tools)
                                                              ▼
                                                streamFn(model, context, options)  ← src/model/stream.ts
                                                              ▼
                                    pi-ai 适配器 (anthropic-messages / openai-completions / openai-responses)
                                                              ▼
                              AssistantMessageEventStream ──事件──▶ AgentEvent ─▶ Renderer / session/update
                                                              ▼
                                toolCall? ─▶ hooks.beforeToolCall ─▶ 执行工具 ─▶ 结果回灌 ─▶ 下一轮（直到 stop）
```

完整目录地图与逐文件说明：[docs/architecture.md](docs/architecture.md)。分层规则的强制部分：[specs/01-architecture-layers.md](specs/01-architecture-layers.md)。

## 文档索引

**写代码**从这里开始：

| 文档 | 内容 |
| --- | --- |
| [AGENTS.md](AGENTS.md) | 编码时必须关注的点、硬约束速查、规范索引（**动手前先看这个**） |
| [specs/](specs/) | 编码规范：分层、插件判据、命名风格、错误处理、工具与安全、发布卫生、测试、Git 与发布、文档规范 |

**了解功能**去这里：

| 文档 | 内容 |
| --- | --- |
| [docs/](docs/README.md) | **各模块的详细功能介绍**（架构、内核、CLI、工具、权限、技能、定时提醒、执行轨迹、联网、插件与 MCP、ACP、常驻服务、渠道、Personal Agent、决策记录、路线图） |
| [doc/](doc/README.md) | 面向使用者的专题手册：模型接入、ACP server、MCP、插件开发、常驻服务、管理后台、配置、跨平台、发布 |

常用入口：

- 换模型 / 换网关 → [doc/model-integration.md](doc/model-integration.md)
- 让编辑器连上 → [doc/acp-server.md](doc/acp-server.md)
- 用 HTTP/SSE 接自己的前端 → [doc/serve.md](doc/serve.md)
- 接一个 MCP server → [doc/mcp.md](doc/mcp.md)
- 教它一套流程（技能）→ [docs/skills.md](docs/skills.md)
- 让它记住你（长期记忆）→ [doc/memory.md](doc/memory.md)
- 让它到点提醒你 → [docs/reminders.md](docs/reminders.md)
- 写插件 → [doc/plugins.md](doc/plugins.md)

## 状态与限制

- macOS 上全量验证通过（33 个测试脚本 + headless Chrome 端到端）；**Windows 分支按平台语义编写，未在真机实测**，首次在 Windows 上跑请先 `npm run verify -- --fast`。
- 当前版本 0.1.10。路线图：[docs/roadmap.md](docs/roadmap.md)。

## 许可证

MIT
