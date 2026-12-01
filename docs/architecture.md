# 架构与数据流

steve 是一个最小但完整的流式对话 Agent，直接基于 `@earendil-works/pi-agent-core`（Agent 循环 / 状态 / 工具 / 事件）与 `@earendil-works/pi-ai`（各家模型 API 的统一流式适配层），**不依赖 `pi-coding-agent`**。

本页讲**代码是怎么组织起来的**。分层规则本身（哪条 import 违规、为什么）见 [specs/01-architecture-layers.md](../specs/01-architecture-layers.md)，这里只描述现状。

# steve

一个最小但完整的流式对话 Agent：直接基于 **`@earendil-works/pi-agent-core`**（Agent 循环 / 状态 / 工具 / 事件）与 **`@earendil-works/pi-ai`**（各家模型 API 的统一流式适配层）编写，**不依赖 `pi-coding-agent`**。

- 终端里流式输出文本与思考过程（thinking）
- 自带 9 个工具：6 个本地工具（读/写/改/搜/跑命令，写与执行要批准）+ 2 个联网工具（见下）+ 1 个演示工具（当前时间），支持并行工具调用
- 开箱即用的联网能力：`web_search`（无 key 走 DuckDuckGo，配 key 换成 Tavily / Exa / Brave）与 `web_fetch`；内网地址一律拒绝
- 支持三种线上协议，切换只改 `.env`：
  `anthropic-messages`、`openai-completions`、`openai-responses`
- 失败自动重试，并把失败轮次从上下文里剔除后再重试
- 通过 **ACP（Agent Client Protocol）** 把同一个 Agent 暴露给任意 ACP 客户端（编辑器、终端/TUI、桌面与 Web 应用、聊天机器人等都算）：stdio + Streamable HTTP/WebSocket 两种传输
- 零运行时依赖（pi 两个包 + ACP SDK），另带一个离线 mock server 和 ACP 客户端脚本方便本地验证
- 工程约定可机检：`npm run arch:test` 查架构契约与发布卫生，`npm run verify` 一键跑全套回归（见文末「约定与规范」）

## 五层

自下而上五层，**只允许上层依赖下层，同层之间不互相依赖**：

| 层 | 目录 | 职责 |
| --- | --- | --- |
| L1 入口 | `src/entries/` | 进程入口：CLI（REPL / 单次提问 / slash 命令）、ACP 的启动参数，以及常驻服务 `serve.ts`（流 + worker + watch + HTTP/SSE）与管理后台（`admin.ts` + 内嵌单文件页面 `admin-page.ts`） |
| L2 协议 | `src/protocols/` | ACP 服务端（`acp/`：传输、方法处理、`session/update` 映射、由客户端执行的工具）、HTTP/SSE 基础层（`http/`：路由、JSON、SSE 帧、token）与飞书机器人（`feishu/`：HTTP 回调解析/签名/加密、长连接 WebSocket + protobuf 帧、Open API 客户端） |
| L3 功能 | `src/features/` | 会话运行时与策略：事件归一化、失败重试与回滚、权限判定、本地文件/命令工具、统计；会话状态 = 可追加事件日志（`stream-log.ts`）+ 折叠（`state-fold.ts`）；`projection.ts` 决定每类受众能看到什么；`environment.ts` 把一次运行的外部条件落成可序列化快照；`worker.ts` 把「一条流 + 一次输入」执行成 run 生命周期事件（一次性 Agent，可取消、可重放）；`trigger.ts` 把外部变化（事件谓词/文件/定时/webhook）变成投递到流上的输入 |
| L3′ 拓展 | `src/extensions/` | 插件宿主 + **内置插件**（会话命令就住在这里）；一切能力都通过插件贡献 |
| L4 内核 | `src/kernel/` | **唯一**装配 pi-agent-core `Agent` 的地方：streamFn、上下文净化、thinking 等级、hooks |
| L5 模型 | `src/model/` | pi-ai 对接：`.env` / `AppConfig`、`Model` 构造、`StreamFn`（协议路由 + 鉴权 + 错误编码进流） |

```
src/types.ts             跨层共享类型（Logger 等，零依赖）
src/entries/cli.ts       L1 CLI：REPL / 单次提问 / slash 命令 / Ctrl+C 中断
src/entries/render.ts    L1 投影后事件 -> 终端渲染（按受众决定显示多少）
src/entries/serve.ts     L1 常驻服务：事件日志 + 运行执行器 + watch 触发器 + HTTP/SSE（steve-serve）
src/entries/service.ts        L1 steve start / stop / status：后台启动、pidfile、停进程（steve 的子命令）
src/entries/supervisor.ts     L1 看管循环（退出码 75 重新拉起）与 steve-reload restart 的「先停后启」
src/entries/reload.ts         L1 steve-reload 入口：后台重启按钮与 steve-reload 命令都走它
src/features/service-runtime.ts  F pidfile 协议（按端口、首行记录 + 次行 pid）与跨平台停进程
src/entries/admin.ts     L1 管理后台 API：概览/供应商/网关/定时任务/系统（只改配置文件，不绕功能层）
src/entries/admin-page.ts L1 管理后台单文件页面：内嵌 HTML/CSS/JS，日/夜间主题，无构建
src/entries/wechat-login.ts L1 微信扫码登录（steve-wechat）：二维码渲染、凭据落盘、--status / --logout
src/protocols/acp/*      L2 ACP 服务端（main / agent / session / transport / tools / content / tool-call）
src/protocols/http/*     L2 HTTP/SSE 基础层：路由匹配、JSON 响应、SSE 帧、Bearer token
src/protocols/feishu/*   L2 飞书机器人：回调解析（challenge/解密/签名/去重）、长连接 WebSocket（protobuf 帧/ping/分片/ack）、tenant token 与消息回复
src/features/wechat.ts   L3 微信 ClawBot 客户端与轮询：登录扫码、context_token 回复、typing、-14 到期、游标不丢消息
src/model/wechat.ts      L5 微信 iLink 协议：请求头/base_info、消息解析、发送体、会话读写、谁可以使用机器人
src/features/qr.ts       L3 二维码编码器：byte 模式、纠错等级 L、版本 1–10、终端半块渲染（扫码登录用，无依赖）
src/features/runtime.ts  L3 会话运行时：agent 装配、工具表、reset、统计
src/features/retry.ts    L3 失败重试与回滚：一轮 prompt 的重试循环（退避、未跑工具才重试）
src/features/normalize.ts L3 事件归一化：pi 事件 -> 功能层词表、transcript 摘要
src/features/stream-log.ts L3 事件日志：append/read/subscribe/轮转/订阅（会话状态的唯一真相）
src/features/blob-store.ts L3 图片字节存储：按 sha256 内容寻址落 `~/.steve/blobs/`，日志里只留引用
src/features/state-fold.ts L3 状态折叠：事件 -> 消息 / 状态摘要（回放、分叉、续期都走它；turnCount/usage 与 /stats 同口径）
src/features/projection.ts L3 事件投影：同一事件流按受众（user / full / audit / internal）收窄，隐藏思考与原始工具 I/O
src/features/environment.ts L3 环境快照：一次运行的外部条件（cwd/roots/工具/权限/模型/投影）落成可序列化数据
src/features/worker.ts  L3 运行执行器：submit -> 一次性 Agent -> run 生命周期事件（串行/排队/取消/重试）
src/features/feishu-card-tool.ts L3 `send_feishu_card` 工具：按 run 构造，只能回给启动这次 run 的那条消息
src/features/agent-assembly.ts L3 工具/权限/插件钩子装配：runtime 与 worker 共用同一套工具表与审批规则
src/features/trigger.ts L3 触发器引擎：predicate / fs / cron / webhook -> trigger.fired + 带前缀的 user.message（去重/限速/因果深度三道防线）
src/features/trigger-schedule.ts L3 触发器调度辅助：cron 5 段解析与下次时间、glob 匹配、路径收敛
src/features/approval.ts L3 后台审批闸门：需要授权时追加 approval.pending 并挂起，等 approval.granted（默认 10 分钟超时）
src/model/request-headers.ts L1 服务商请求头标准：模板展开、host 匹配、会话头 opt-in（被 model/stream 与 features/admin-config 共用）
src/features/logging.ts  L3 分级日志：级别 + 按小时切分的目录 sink（默认 ~/.steve/logs），支持运行时调级/改目录（管理后台用）
src/features/admin-config.ts L3 管理后台配置：`~/.steve/admin.json` 读写、供应商 -> AppConfig、`.env` 原子更新、密钥掩码
src/features/live-config.ts L3 运行时模型配置：每次解析「现在该用哪个模型」，没有可用模型是一种状态而不是异常（热更新靠它）
src/features/session-store.ts L3 会话存储：JSONL 为准 + 过渡期 `<id>.json` 兼容产物
src/features/events.ts    L3 事件词表：这以上（协议/入口）只说这套事件
src/features/permissions.ts L3 权限策略：哪些工具要问人、allow_always 记忆
src/features/contract.ts  L3 工具契约：协议层定义工具的唯一入口（TypeBox/AgentTool）
src/features/session-policy.ts L3 会话策略装配：modelInfo() + workspacePolicy()（两个前端共用）
src/features/tool-annotations.ts L3 工具声明（permission / metadata / describe）的注册表
src/features/local-tools.ts L3 本地工具的实现（read_file / glob / grep / write_file / edit_file / run_command）
                          —— 由内置插件 local-tools 按会话策略注册，入口不再直接使用
src/features/web-tools.ts L3 联网能力的实现：web_fetch 的 URL 策略/SSRF/超时、两个工具的装配
src/features/search-providers.ts L3 搜索厂商适配（tavily / exa / brave / DuckDuckGo / Wikipedia）与 provider 解析
src/features/search-config.ts L3 联网配置的读写（控制台「系统 → 联网搜索」用的那一份）
src/features/html-to-markdown.ts L3 手写 HTML→markdown 转换（零依赖，认不出的页面降级为纯文本）
src/features/compaction.ts L3 上下文压缩：估算占用、按阈值裁剪、生成摘要并落盘 context.compacted
src/extensions/settings.ts L3′ 设置面契约：插件把「控制台要渲染的设置」交出来（如搜索配置），入口不 import 能力
                          —— 联网能力的这几个模块由内置插件 web-tools 注册，入口不再直接使用
src/extensions/api.ts     L3′ 插件契约：on / registerTool / registerCommand / registerMcpServer / registerTrigger / ctx
src/extensions/discovery.ts L3′ 插件发现与 STEVE_EXTENSIONS / STEVE_DISCOVERY 的解析（两个前端共用）
src/extensions/host.ts    L3′ 插件宿主：发现、加载、钩子链、错误隔离
src/extensions/builtin/*  L3′ 内置插件（Tier 1）：会话命令（含 /mcp）、本地工具、演示工具、联网工具、~/.steve/mcp.json、~/.steve/watch.json 触发器
examples/extensions/*     三个示例插件（guard / git-status / turn-logger）
src/kernel/agent.ts      L4 createKernelAgent()：唯一组装 pi Agent 的位置
src/model/config.ts      L5 .env 读取 + 构造 pi 的 Model（api / baseUrl / compat / 鉴权方式）
src/model/prompt.ts      L5 系统提示词组装：身份 / 角色设定 / 场景 / 环境四层
src/model/feishu-card.ts L5 飞书卡片构建：模型只传 title/body/theme，这里产出飞书能接受的卡片（围栏代码块拆成 code_block 元素）
src/model/feishu-markdown.ts L5 飞书消息格式：markdown 检测、post 正文、纯文本降级、8000 字分块
src/model/image.ts       L5 图片规则：格式白名单、10 MB 上限、能力声明（飞书/命令行/ACP 共用）
src/model/stream.ts      L5 StreamFn：按 model.api 路由到 pi-ai 适配器，错误编码进流
src/model/version.ts      L5 版本号：唯一从 package.json 读取的地方（--version / ACP 握手 / MCP clientInfo）
doc/*                    专题文档：模型接入 / ACP server / 常驻服务 / MCP / 插件（见 doc/README.md）
docs/personal-agent.md   技术方案：把 steve 改造成 Personal Agent（事件驱动 / 异步 ReAct / 状态分离 / 投影 / 主动 Watch）—— 设计稿；S0 拆文件 / S0′ 架构断言 / S1 事件日志 + 兼容层 / S2 事件投影 / S3 环境快照 / S4 运行执行器与 ACP 接线 / S5 状态折叠 / S6 触发器与 watch.json / S7 文件与 webhook 触发 + 后台审批 / S8 HTTP 服务（`steve-serve`）已落地
mcp.example.json         MCP 配置模板（复制到 ~/.steve/mcp.json，见「MCP 接入」）
web/*                    ACP over HTTP 浏览器/Node 通用 client（测试页与 probe 共用）
test-acp-jsonrpc.html    浏览器 ACP 测试页（由 --ui 提供）
scripts/*                离线 mock 网关 + ACP 测试客户端 / probe / headless 浏览器测试 + 一键启动 ACP 服务（steve-acp-serve.mjs，Node 实现，跨平台）
scripts/arch-test.mjs    架构契约 + 发布卫生检查（约定与规范的可执行版本）
scripts/verify.mjs       一键回归：类型 → 构建 → 架构 → 各能力测试 → 浏览器端到端
```

CLI 与 ACP 走的是同一个内核装配点，所以「接 pi 的位置」只有一处；协议层不碰 pi 的类型，只把功能层的事件翻译成 ACP 的 `session/update`。

数据流：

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
