# 架构与数据流

steve 是一个最小但完整的流式对话 Agent，直接基于 `@earendil-works/pi-agent-core`（Agent 循环 / 状态 / 工具 / 事件）与 `@earendil-works/pi-ai`（各家模型 API 的统一流式适配层），**不依赖 `pi-coding-agent`**。

本页讲**代码是怎么组织起来的**。分层规则本身（哪条 import 违规、为什么）见 [specs/01-architecture-layers.md](../specs/01-architecture-layers.md)，这里只描述现状。

# steve

一个最小但完整的流式对话 Agent：直接基于 **`@earendil-works/pi-agent-core`**（Agent 循环 / 状态 / 工具 / 事件）与 **`@earendil-works/pi-ai`**（各家模型 API 的统一流式适配层）编写，**不依赖 `pi-coding-agent`**。

- 终端里流式输出文本与思考过程（thinking）
- 自带 16 个工具：6 个本地工具（读/写/改/搜/跑命令，写与执行要批准）+ 2 个联网工具（见下）+ 技能工具 + 3 个提醒工具 + 3 个记忆工具（记住/回忆/忘记）+ 1 个演示工具（当前时间），支持并行工具调用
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
| L1 入口 | `src/entries/` | 进程入口：CLI（REPL / 单次提问 / slash 命令）、常驻服务 `serve.ts`、后台服务启停（`service.ts` / `supervisor.ts` / `reload.ts`）、微信登录，以及管理后台（`admin/routes.ts` + 内嵌单文件页面 `admin/page.ts`） |
| L2 协议 | `src/protocols/` | ACP 服务端（`acp/`：传输、方法处理、`session/update` 映射、由客户端执行的工具）、HTTP/SSE 基础层（`http/`：路由、JSON、SSE 帧、token）与飞书机器人（`feishu/`：HTTP 回调解析/签名/加密、长连接 WebSocket + protobuf 帧、Open API 客户端） |
| L3 功能 | `src/features/` | 按模块分子目录：`agent/`（运行时、装配、归一化、重试、运行执行器）、`session/`（事件日志、折叠、投影、存储、会话策略）、`config/`（配置读取与热更新）、`policy/`（权限）、`approval/`（人工审批）、`context/`（上下文压缩）、`mcp/`、`skill/`（技能目录与 `skill` 工具）、`memory/`（长期记忆的存储与检索）、`tools/`、`web/`（联网）、`trigger/`（主动触发）、`channel/`（微信与二维码）、`service/`（pidfile）；契约与公共设施（`contract.ts` / `events.ts` / `environment.ts` / `logging.ts`）留在根部 |
| L3′ 拓展 | `src/extensions/` | 插件宿主 + **内置插件**（会话命令就住在这里）；一切能力都通过插件贡献 |
| L4 内核 | `src/kernel/` | **唯一**装配 pi-agent-core `Agent` 的地方：streamFn、上下文净化、thinking 等级、hooks |
| L5 模型 | `src/model/` | pi-ai 对接：`.env` / `AppConfig`、`Model` 构造、`StreamFn`（协议路由 + 鉴权 + 错误编码进流） |

**层内按模块分组**：层解决的是「谁能 import 谁」，模块解决的是「一堆文件里的人从哪读起」。除了 `extensions/` 与 `kernel/`（本身就是一个概念），功能层与模型层下都按子目录分模块（见下面的代码地图）；`features/` 根部只留跨模块的契约与共享设施。新增文件先找模块，找不到就新建一个模块目录，而不是往根部再加一个文件——flat 目录涨到几十个文件时，没人找得到自己该改哪里。

```
src/types.ts                    跨层共享类型（Logger 等，零依赖）

── L1 入口层（entries/）──────────────────────────────────────────────
src/entries/cli.ts              CLI：REPL / 单次提问 / slash 命令 / Ctrl+C 中断
src/entries/render.ts           投影后事件 -> 终端渲染（按受众决定显示多少）
src/entries/serve.ts            常驻服务：事件日志 + 运行执行器 + watch 触发器 + HTTP/SSE（steve-serve）
src/entries/service.ts          steve start / stop / status：后台启动、pidfile、停进程（steve 的子命令）
src/entries/supervisor.ts       看管循环（退出码 75 重新拉起）与 steve-reload restart 的「先停后启」
src/entries/reload.ts           steve-reload 入口：后台重启按钮与 steve-reload 命令都走它
src/entries/wechat-login.ts     微信扫码登录（steve-wechat）：二维码渲染、凭据落盘、--status / --logout
src/entries/admin/              管理后台
  routes.ts                     API：概览/供应商/网关/搜索/权限/审批/MCP/定时任务/系统
  page.ts                       单文件页面：内嵌 HTML/CSS/JS，日/夜间主题，无构建

── L2 协议层（protocols/）────────────────────────────────────────────
src/protocols/acp/              ACP 服务端（main / agent / session / transport / tools / content / tool-call / publish）
src/protocols/http/             HTTP/SSE 基础层：路由匹配、JSON 响应、SSE 帧、Bearer token（events.ts）
src/protocols/feishu/           飞书机器人：回调解析（challenge/解密/签名/去重）、长连接 WebSocket、tenant token 与消息回复

── L3 功能层（features/）──────────────────────────────────────────────
src/features/contract.ts        工具契约：协议层定义工具的唯一入口（TypeBox/AgentTool）
src/features/events.ts          事件词表：这以上（协议/入口）只说这套事件
src/features/environment.ts     环境快照：一次运行的外部条件（cwd/roots/工具/权限/模型/投影）落成可序列化数据
src/features/logging.ts         分级日志：级别 + 按小时切分的目录 sink（默认 ~/.steve/logs），支持运行时调级/改目录

features/agent/                 会话与运行的主体
  runtime.ts                    会话运行时：agent 装配、工具表、reset、统计
  assembly.ts                   工具/权限/插件钩子装配：runtime 与 worker 共用同一套工具表与审批规则
  normalize.ts                  pi 事件 -> 功能层词表、transcript 摘要
  retry.ts                      失败重试与回滚：一轮 prompt 的重试循环（退避、未跑工具才重试）
  worker.ts                     运行执行器：submit -> 一次性 Agent -> run 生命周期事件（串行/排队/取消/重试）
features/session/               会话状态的读写与回放
  stream-log.ts                 事件日志：append/read/subscribe/轮转/订阅（会话状态的唯一真相）
  blob-store.ts                 图片字节存储：按 sha256 内容寻址落 `~/.steve/blobs/`，日志里只留引用
  state-fold.ts                 状态折叠：事件 -> 消息 / 状态摘要（回放、分叉、续期都走它）
  projection.ts                 事件投影：同一事件流按受众（user / full / audit / internal）收窄
  session-store.ts              会话存储：JSONL 为准 + 过渡期 `<id>.json` 兼容产物
  policy.ts                     会话策略装配：modelInfo() + workspacePolicy()（两个前端共用）
  trace.ts                      执行轨迹：事件 -> 请求/运行/轮/工具四层（因果边成树），耗时由 ts 相减；参数默认脱敏
features/config/                配置的读取与热更新
  load.ts                       `~/.steve/admin.json` / `.env` 读写、供应商 -> AppConfig、密钥掩码
  live.ts                       运行时模型配置：每次解析「现在该用哪个模型」，没有可用模型是一种状态而不是异常
  headers.ts                    服务商请求头标准：模板展开、host 匹配、会话头 opt-in
features/policy/                权限
  access.ts                     等级、目录、`classify`、`destructiveReason`（危险命令判据）
  permissions.ts                权限闸门：危险命令 → 策略拒绝 → 等级 → 工具声明 → allow_always 缓存
  approval.ts                   后台审批闸门：追加 approval.pending 并挂起，等 approval.granted
features/approval/              人工审批（与 policy/approval 的区别：这个走人）
  broker.ts                     待审批队列：挂起 promise、超时拒绝、幂等回答
  channels.ts                   把申请推到飞书/微信，并把回复解析成选项
features/context/               上下文预算
  compaction.ts                 上下文压缩：估算占用、按阈值裁剪、生成摘要并落盘 context.compacted
  hook.ts                       压缩钩子的安装点（内核与运行执行器共用）
  summary.ts                    摘要生成：调模型把旧轮次压成一段话
features/mcp/                   MCP
  client.ts                     最小 MCP 客户端：stdio 分帧、initialize/tools/list/call、超时、按来源优先级去重
  config.ts                     `~/.steve/mcp.json` 读写：原子替换、坏条目逐条报错
  manager.ts                    可热替换的连接集合：指纹去重、串行 reload、状态重建
features/skill/                 技能（按需加载的操作手册）
  catalog.ts                    扫描 ~/.steve/skills：front matter、正文与附件、系统提示片段、读写校验
  tool.ts                       `skill` 工具的 schema 与结果形状（名字找不到就抛错，附件按名字读）
features/memory/                长期记忆
  store.ts                      ~/.steve/memory 的画像与事实：原子读写、去重、关键词/标签检索、注入块
features/tools/                 工具
  local-tools.ts                本地工具（read_file / glob / grep / write_file / edit_file / run_command）
  annotations.ts                工具声明（permission / metadata / describe）的注册表
  feishu-card.ts                `send_feishu_card` 工具：按 run 构造，只能回给启动这次 run 的那条消息
  preview.ts                    变更预览：写入/编辑前给人看的 diff 描述
features/web/                   联网
  web-tools.ts                  web_fetch 的 URL 策略/SSRF/超时、两个工具的装配
  providers.ts                  搜索厂商适配（tavily / exa / brave / DuckDuckGo / Wikipedia）
  config.ts                     联网配置的读写（控制台「联网搜索」用的那一份）
  html-to-markdown.ts           手写 HTML→markdown 转换（零依赖，认不出的页面降级为纯文本）
features/trigger/               主动触发
  engine.ts                     predicate / fs / cron / webhook -> trigger.fired + 带前缀的 user.message（cron 用分段等待，避开 32 位定时器上限）
  schedule.ts                   cron 5 段解析与下次时间、glob 匹配、路径收敛
features/reminder/              定时提醒（到点说一句话，并推回说这句话的渠道）
  schedule.ts                   `~/.steve/reminders.json`：输入解析、一次性时间转 cron、读任务书重新武装
  delivery.ts                   投递抽象：飞书 / 微信 / 控制台，失败写进 lastError 而不抛错
features/channel/               聊天渠道的作法（协议细节在 model/）
  wechat.ts                     微信 ClawBot 客户端与轮询：登录扫码、context_token 回复、typing、-14 到期
  qr.ts                         二维码编码器：byte 模式、纠错等级 L、版本 1–10、终端半块渲染（无依赖）
features/service/pidfile.ts     pidfile 协议（按端口、首行记录 + 次行 pid）与跨平台停进程

── L3′ 拓展（extensions/）─────────────────────────────────────────────
src/extensions/builtin/memory.ts  长期记忆插件：remember / recall / forget、/memory、context 注入
src/extensions/api.ts           插件契约：on / registerTool / registerCommand / registerMcpServer / registerTrigger / ctx
src/extensions/host.ts          插件宿主：发现、加载、钩子链、错误隔离
src/extensions/discovery.ts     插件发现与 STEVE_EXTENSIONS / STEVE_DISCOVERY 的解析
src/extensions/settings.ts      设置面契约：插件把「控制台要渲染的设置」交出来，入口不 import 能力
src/extensions/pi/              pi 扩展：目录、导入/启停、npm 安装、API 适配、加载与热重载（不依赖 pi-coding-agent）
src/extensions/builtin/         内置插件：会话命令（含 /mcp）、本地工具、演示工具、联网工具、mcp.json、watch.json

── L4 内核 / L5 模型 ─────────────────────────────────────────────────
src/kernel/agent.ts             createKernelAgent()：唯一组装 pi Agent 的位置
src/model/config.ts             `.env` 读取 + 构造 pi 的 Model
src/model/prompt.ts             系统提示词组装：身份 / 角色设定 / 当前设定优先 / 场景 / 环境五层
src/model/feishu/               飞书协议：卡片构建（card.ts）、消息格式与分块（markdown.ts）
src/model/wechat/client.ts      微信 iLink 协议：请求头/base_info、消息解析、发送体、会话读写
src/model/request-headers.ts    请求头模板展开与 host 匹配（被 model/stream 与 features/config 共用）
src/model/image.ts              图片规则：格式白名单、10 MB 上限、能力声明
src/model/stream.ts             StreamFn：按 model.api 路由到 pi-ai 适配器，错误编码进流
src/model/version.ts            版本号：唯一从 package.json 读取的地方

examples/extensions/*           三个示例插件（guard / git-status / turn-logger）
doc/*                           专题文档：模型接入 / ACP server / 常驻服务 / MCP / 插件（见 doc/README.md）
docs/*                          各模块详解与设计稿（见 docs/README.md）
web/*                           ACP over HTTP 浏览器/Node 通用 client（测试页与 probe 共用）
test-acp-jsonrpc.html           浏览器 ACP 测试页（由 --ui 提供）
scripts/*                       离线 mock 网关 + 测试客户端 / probe / headless 浏览器测试
scripts/arch-test.mjs           架构契约 + 发布卫生检查（约定与规范的可执行版本）
scripts/verify.mjs              一键回归：类型 -> 构建 -> 架构 -> 各能力测试 -> 浏览器端到端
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
