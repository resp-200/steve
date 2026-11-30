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

## 分层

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
## 快速开始

```bash
npm install
mkdir -p ~/.steve && cp .env.example ~/.steve/.env   # 填 LLM_API_KEY / LLM_MODEL_ID / LLM_BASE_URL（唯一位置，首次启动也会自动建目录）
npm run dev               # 交互式对话
npm run dev "现在几点？顺便算一下 128*37+15"   # 单次提问
npm run dev -- --read-only      # 只读模式（默认写/执行前会在终端问 y/n）
npm run dev -- --version         # 打印版本号（装好后即 steve --version）
npm run build && npm start
```

当前 `~/.steve/.env` 指向 Anthropic Messages 格式的网关（`https://your-gateway.example.com/anthropic`），`LLM_API` 未设置时会根据 `LLM_BASE_URL` 自动判定为 `anthropic-messages`。

**没配模型也能先把服务跑起来。** `steve start` / `steve-serve` 不会因为缺 `LLM_API_KEY` 就退出：服务照常监听、控制台照常可访问，日志里一条

```
[warn] no model configured yet: the service is running and the console works. Open http://127.0.0.1:8892/admin → 「模型供应商」…
```

发消息会失败并说明缺什么。到控制台的「模型供应商」里加一个、点激活，**下一条消息就会用上，不需要重启**——新机器上装完包的第一步就是这条路径。CLI（`steve`）与 ACP 入口仍然要求启动时就有可用模型：交互式会话没模型无从谈起，而服务有一个控制台可以配。

`npm run mock` 会用自带的离线 mock server（`scripts/mock-server.mjs`）替代真实网关，三种协议都支持，无需 key、不联网：

```bash
npm run mock &            # 监听 127.0.0.1:8899
# Anthropic Messages
LLM_API_KEY=mock LLM_MODEL_ID=mock LLM_BASE_URL=http://127.0.0.1:8899/anthropic npm run dev
# OpenAI chat completions
LLM_API_KEY=mock LLM_MODEL_ID=mock LLM_BASE_URL=http://127.0.0.1:8899/v1 npm run dev
# OpenAI responses
LLM_API=openai-responses LLM_API_KEY=mock LLM_MODEL_ID=mock LLM_BASE_URL=http://127.0.0.1:8899/v1 npm run dev
# 问"现在几点了"触发 get_current_time 工具调用；"boom" 触发工具报错路径；"flaky" 触发两次 429 的重试路径；"rm -rf" 触发危险命令规划（给 guard 插件用）
```

## 环境变量

凭据只从 **`~/.steve/.env`** 读（**唯一**位置，与 cwd、与安装目录都无关）。真实环境变量永远最优先，其次是这个文件：

| 位置 | 用途 |
| --- | --- |
| `~/.steve/.env` | 唯一的配置文件：CLI / ACP / `steve-serve` 都读它，任何 cwd 下启动都一样 |
| `$STEVE_HOME/.env` | 想换一个状态目录时用（`STEVE_HOME=/path/to/dir`，测试也用它做隔离） |
| 客户端 `env` 块 | 只想在某个客户端里用某套凭据 |

`~/.steve/` 同时是**全部本地状态**的家（首次启动自动创建）：`.env`（凭据）、`admin.json`（管理后台）、`watch.json`（定时任务/触发器）、`mcp.json`、`extensions/`、`streams/`、`sessions/`、`logs/`、`blobs/`（图片字节，按 sha256 命名）、`audit.jsonl`。换工作目录不会换配置。

设计稿与实施记录：[`docs/personal-agent.md`](docs/personal-agent.md)（把 steve 改造成 Personal Agent 的技术方案，含阶段划分与兼容矩阵；S0–S8 已全部落地，常驻服务的用法见 [`doc/serve.md`](doc/serve.md)，其后的管理后台见 [`doc/admin.md`](doc/admin.md)）。

专题文档都在 [`doc/`](doc/README.md)：**[模型接入](doc/model-integration.md)**（每个变量的含义、三种协议、常见配方）、
**[ACP server](doc/acp-server.md)**（客户端接入、线协议、排查）、**[MCP](doc/mcp.md)**（来源与优先级、`/mcp`、没实现什么）、
**[插件](doc/plugins.md)**（API、钩子、失败语义、判据）、**[常驻服务](doc/serve.md)**（`steve-serve` 的 HTTP/SSE、watch、审批）、**[管理后台](doc/admin.md)**（`/admin` 的供应商/网关/定时任务/系统与重启语义）。

> 旧的写法（项目根目录/安装目录下的裸 `.env`，以及 `<cwd>/.steve/.env`）**已不再读取** —— 留着不会报错，只是被忽略；缺变量时的报错信息会直接指向 `.steve/.env`（`config:test` 有断言盯着这件事）。

> **升级提示**：从「状态目录统一到 `~/.steve`」之前的版本升上来，旧的 `admin.json` 可能还躺在 `<cwd>/.steve/` 或安装目录下。它不会被自动迁移，表现是管理后台「模型供应商」列表为空、概览里没有激活供应商（`.env` 里的 `LLM_*` 仍然生效，所以 CLI 看着正常，只是后台为空）。把它搬到 `~/.steve/admin.json` 即可，格式没变：
>
> ```bash
> cp .steve/admin.json ~/.steve/admin.json
> ```
>
> 不确定服务读的是哪个文件，让 serve 告诉你就好：`curl -s localhost:<端口>/admin/api/system` 返回的 `adminFile` 就是它实际读取的路径。

`~/.steve/` 在用户主目录下，天然不进仓库；仓库里的 `.steve/` 也在 `.gitignore` 里（`npm run arch:test` 会机检这一点）。

| 变量 | 必填 | 说明 |
| --- | --- | --- |
| `LLM_API_KEY` | ✅ | 鉴权用 key |
| `LLM_MODEL_ID` | ✅ | 模型名 |
| `LLM_BASE_URL` | ✅ | Anthropic 形如 `https://host/anthropic`（自动拼 `/v1/messages`）；OpenAI 形如 `https://host/v1` |
| `LLM_API` | | `anthropic-messages` / `openai-completions` / `openai-responses`，留空则按 baseUrl 自动判定 |
| `LLM_AUTH_STYLE` | | `auto`（默认）/ `bearer` / `api-key`，见下文「鉴权」 |
| `LLM_PROVIDER` | | 传给 pi 的 provider id，默认 `custom` |
| `LLM_REASONING` | | `true` 时显式请求 reasoning/thinking（网关自带思考的模型不设也会输出） |
| `LLM_IMAGES` | | 默认开启：声明模型能看图，图片才会真的发出去。只有接的是纯文本模型时才设 `0` |
| `LLM_CONTEXT_WINDOW` | | 上下文窗口。不设时用 `~/.steve/admin.json` 的 `contextWindow`（默认 **350000**，后台可改）；设了就优先于它，适合单机临时覆盖 |
| `LLM_MAX_TOKENS` | | 单次回复上限。不设时用 `~/.steve/admin.json` 的 `maxTokens`（默认 8192，后台可改）；设了就优先于它。Anthropic 协议必须带 `max_tokens`，它和窗口一起决定压缩触发点 |
| `LLM_SYSTEM_PROMPT` | | 替换提示词的身份正文（身份+工作方式）；场景层与环境信息仍会附加，见下文「系统提示词」 |
| `WEB_SEARCH_PROVIDER` | | `tavily` / `exa` / `brave` / `duckduckgo` / `wikipedia` / `none`；不设时有 key 用那家、没 key 用 DuckDuckGo。详见[联网](#联网web_search-与-web_fetch) |
| `TAVILY_API_KEY` / `EXA_API_KEY` / `BRAVE_API_KEY` | | 搜索厂商的 key；在 `/admin` →「系统 → 联网搜索」里也能填（写回 `~/.steve/.env`） |

## 上下文窗口

模型一次能装下多少 token，是**史蒂夫自己的配置**，不是从服务商那里查来的：它在规划压缩时机时要用这个数。默认 **350000**，存在 `~/.steve/admin.json`：

```json
{ "providers": [], "logLevel": "info", "contextWindow": 350000, "maxTokens": 8192 }
```

`contextWindow` 是窗口，`maxTokens` 是**单次回复的上限**——两者各管一件事，但同属一个「一次请求能放多少」的决策，所以放在同一张卡片里改：

- **后台可改**：`/admin` →「系统」→「上下文窗口」。卡片上会写清当前生效值、触发压缩的大致位置，以及这个数从哪来（默认值 / `admin.json` / 环境变量）。
- **保存后要重启**才生效——窗口在进程启动、组装 agent 的时候读一次，运行中的对话不会中途换尺子。后台保存后会直接弹出「需重启」横幅，提供「立即重启」。
- 取值范围都是 1000 ～ 10000000；后台填错会当场报 400，手改 `admin.json` 填错则回落到默认值，不会拦启动。
- **环境变量优先**：`LLM_CONTEXT_WINDOW` / `LLM_MAX_TOKENS` 设了哪个，后台对应的那一项就显示「来自环境变量」、改 `admin.json` 不生效——要改就先把那行从 `~/.steve/.env` 删掉再重启。

不用后台也可以直接改文件，或嵌入调用时自己算：`resolveRuntimeConfig()` 已经把窗口合并进最终配置，任何入口（CLI / ACP / serve）读到的都是同一个数。

## 上下文压缩

Steve 每一轮都把整条历史发给模型，所以历史只增不减，迟早会撞上 `LLM_CONTEXT_WINDOW`。撞上之前，`transformContext` 会先把它压掉：

1. **超长工具结果就地截断**（不调模型）。单条 `toolResult` 超过 16k 字符时只保留前 1200 字符，并写明被省略了多少——省得最便宜，也常常足以让下一步不必再压。
2. **前段摘要**（调一次模型）。估算占用超过触发阈值（默认 `contextWindow` 的 75%；窗口太小则退化为 `contextWindow - LLM_MAX_TOKENS - 2048`）时，把较早的对话交给同一个模型、用同一份 key 生成一段摘要，替换成一条以 `The conversation so far was compacted to save context. Summary:` 开头的 user 消息，最近约 20k token 原样保留。
3. **切点按轮对齐**。只在 user 消息处下刀，保住 `toolCall` ↔ `toolResult` 的配对；尾部若以孤立的工具结果开头会被修掉（拆开这一对，Anthropic 协议会直接 400）。

几条边界：

- 摘要失败**不阻塞本轮**：只记一行日志，按压缩前的样子发出去（和没有压缩时一样报上下文超限）。
- 每次 `prompt()` 最多压一次；同一轮里后续的工具调用复用已经压好的前缀，不会反复摘要。
- 压缩结果以 `compaction` 事件写进事件日志（ACP / `steve-serve`），`session/load` 折叠出的就是模型当时看到的上下文；CLI 没有事件日志，压缩只在运行期生效。
- `/stats` 里的 `context ~140k/350k` 就是当前估算占用与窗口，靠近阈值时就会发生下一次压缩。

想看细节就找日志里的 `compaction:` 行。目前没有开关——压缩默认生效；嵌入调用可以传 `createAgentRuntime({compaction: false})` 关掉，或在 `assembleAgent()` 里换成自己的摘要函数。

## REPL 命令

CLI 的会话是**显式续期**，不会自动接上上次的上下文：每次运行分配一个新 id（banner 里显示 `session  9f3a1c7e`），退出时（`/exit`、`/quit`、空闲时 `Ctrl+C`）打印

```
Resume this session with:
  steve --resume 9f3a1c7e
```

再用 `--resume <id>` 回来（banner 会显示 `· resumed N message(s)`，统计接着算）。相关参数：`--resume <id>`、`--session-dir <dir>`（默认 `~/.steve/sessions`）、`--no-sessions`。每轮结束与 `/new` 之后落盘；**空会话不落盘、也不提示续期**（否则每次跑一下都会留下垃圾文件）。

续期失败一律**报错退出**，不会静默开新会话（否则打错一个 id 就会以为回到了旧对话）：

| 情况 | 行为 |
| --- | --- |
| `--resume` 不带值 / 后面跟的是另一个 flag | `--resume needs a value`，退出码 **2** |
| id 非法（含 `/`、空格等） | `"..." is not a session id`，退出码 **2** |
| `--resume` 与 `--no-sessions` 同时给 | `cannot be combined`，退出码 **2** |
| id 合法但找不到 | `no session "<id>" in <dir>` + 列出已有会话，退出码 **1** |

`/exit` `/quit` `/plugins` 由 CLI 自己实现（host 级）；`/help` `/new` `/tools` `/model` `/stats` `/mcp` 由 `session-commands` 插件提供 —— 所以终端与 ACP 客户端里行为一致，CLI 的 `/help` 也不会像以前那样过期（它现在就是插件生成的命令列表）。流式输出时按 `Ctrl+C` 中断本轮，空闲时退出。

`/mcp` 列出当前配置的 MCP server（来源、传输、命令行、连上的工具，或失败原因）：

```
mockmcp [plugin] stdio — /usr/bin/node scripts/mock-mcp-server.mjs
  4 tool(s): echo, sum, fail, image
broken [plugin] stdio — /definitely/not/a/binary
  failed — MCP server "broken": spawn /definitely/not/a/binary ENOENT
```

## 关键实现说明

### 1. 用 pi 的 `Model` 描述任意网关

`src/model/config.ts` 依据 `LLM_API` 生成 `Model<"anthropic-messages" | "openai-completions" | "openai-responses">`。`api` 决定用哪个适配器，`baseUrl`/`compat`/`maxTokens` 决定请求长什么样：

```ts
// OpenAI 兼容网关常拒绝 OpenAI 专有字段
compat: { supportsStore: false, supportsDeveloperRole: false, supportsReasoningEffort: reasoning }
// Anthropic 兼容网关若只暴露部分能力，可关掉 eager_input_streaming / cache_control
compat: { supportsEagerToolInputStreaming: false, supportsCacheControlOnTools: false }
```

### 1.5 系统提示词：四层组装

`src/model/prompt.ts` 的 `composeSystemPrompt()` 按入口拼提示词，顺序固定：

| 层 | 内容 | 来源 |
| --- | --- | --- |
| 身份 | 谁是史蒂夫 + `# 怎么工作` / `# 怎么说话` | `DEFAULT_IDENTITY`，可被 `LLM_SYSTEM_PROMPT` 整段替换 |
| 用户额外要求 | `# 用户的额外要求` | 管理后台「角色设定」（`~/.steve/admin.json` 的 `persona`） |
| 场景 | `# 当前场景` | 按入口选：`cli` / `acp` / `worker` / `feishu` |
| 环境 | 工作目录、可访问目录 | 会话启动时传入 |

- 场景是**真实约束**不是措辞：后台 run（定时、文件变化、webhook）标 `worker`，明说无人值守、需要批准的调用会被拒，所以它不会停下来等人；飞书消息标 `feishu`；ACP 带 cwd 与可访问根目录。
- 身份正文被 `LLM_SYSTEM_PROMPT` 替换后，场景层与环境层仍然附加 —— 否则换掉的提示词会假装拥有进程里并不存在的环境。
- 角色设定**改了立刻生效，不用重启也不用开新会话**：每个 turn 开始时重新读一遍后台配置（`refreshPrompt`），变了就把新的提示词换上去，历史消息不动。按 turn 而不是按消息重算，是为了让同一个 turn 内的请求仍能命中 provider 的提示词缓存。
- 命令行会话、后台 run、飞书消息走同一条规则；显式传入 `systemPrompt` 时以调用方为准（那是写死的覆盖，不再热更新）。
- 空字符串等同于没填，不会产生空的 `#` 标题，也不会破坏可缓存的提示词前缀。

### 2. 鉴权：Anthropic SDK 的 `x-api-key` vs 网关的 `Authorization: Bearer`

Anthropic 官方 SDK 默认发 `x-api-key`，但很多 Anthropic 兼容网关只认 `Authorization: Bearer`（本仓库用的网关就是这种，单独发 `x-api-key` 会 401）。`src/model/stream.ts` 因此在需要时额外补一个 Bearer 头（SDK 仍会照发 `x-api-key`，两者并存已被验证可用）：

```ts
// auto: 除 api.anthropic.com 之外的 anthropic-messages 端点都补 Bearer
{ ...options?.headers, Authorization: `Bearer ${apiKey}` }
```

真实 Anthropic API、纯 x-api-key 网关可用 `LLM_AUTH_STYLE=api-key` 关掉该行为。

### 3. `streamFn` 是 pi-ai 与 pi-agent-core 的接缝

`Agent` 只认 `StreamFn = (model, context, options) => AssistantMessageEventStream`，而 pi-ai 的 `api/*` 模块导出的 `streamSimple` 正好符合这个形状，所以按 `model.api` 分支即可（`hasApi()` 负责类型收窄）。注意契约要求 **streamFn 不能抛异常**，失败必须以 `{ type: "error", error }` 事件收尾，因此 `src/model/stream.ts` 里做了 `try/catch` 兜底。

### 3.5 飞书消息渲染：`text` 与 `post` 是两套渲染器

同一个回答，发成 `text` 用户读到的是 `## 标题` 和 `| 列 | 列 |` 源码；发成 `post` 才会渲染成标题和表格。这不是 Markdown 写法的问题，是 `msg_type` 选错了——之前的实现一律发 `text`，所以任何带结构的回答在飞书里都是源码。

规则集中在 `src/model/feishu-markdown.ts`：

- `looksLikeMarkdown(text)` 决定用哪种：表格、标题、列表、代码块、行内代码、加粗、删除线、链接、引用任一出现就发 `post`，否则 `text`。散文里的 `2 * 3` 不会误判成 Markdown。
- `buildPostContent(text)` 产出 `post` 的 `{"zh_cn":{"content":[[{"tag":"md","text":…}]]}}`。含围栏代码块时按围栏切行——飞书的 `md` 渲染器在同一个元素里遇到围栏会吞掉后续内容。
- `stripMarkdown(text)` 是降级路径：飞书拒绝 `post`（老租户、某些构造）时改发 `text`，内容是剥掉符号的纯文本，表格变成可读的几行、链接保留地址。
- `splitMessage(text, 8000)`：超长回答拆成多条并标 `(1/N)`，跨块的代码块重新围栏、跨块的表格重复表头。截断会让用户丢掉结论，而这通常是长回答唯一有用的部分。

### 3.6 图片（多模态）走同一条缝

图片从三个地方进来，形态各不相同：飞书是 `image_key`（要先走消息资源接口 `GET /open-apis/im/v1/messages/:message_id/resources/:image_key?type=image` 取回，大图还要按 Range 分块）、命令行是磁盘上的文件路径、ACP 客户端是内联的 base64 block。三种都会先过 `src/model/image.ts` 的同一套规则，再变成本项目里通用的 `PromptImage { mimeType, data }`，一路往下都是这一种形状：

```
入口（下载 / 读盘 / 解 block）→ checkImage(s)（格式 + 10MB）→ PromptImage
  → RunInput.images → user.message 事件（带 images 字段）
  → foldTranscript 还原成 { type: "image", data, mimeType } 内容块
  → agent.state.messages → pi-ai 按 provider 协议编码
```

- **默认支持图片**：`Model.input` 默认含 `image`。想成"要不要把图发给这个模型"这个开关默认是开的 —— 2026 年还要求每个用户先去发现一个勾选框才能发图，是设计错误。供应商后台的「支持图片」取消勾选、或 `.env` 的 `LLM_IMAGES=0`，才关掉。
- **关掉时说明，失败时翻译**：模型被显式关掉图片时，飞书回一句、ACP 推一条警告，不静默丢图 —— "模型没看见"和"模型不愿意看"用户分不出来。勾着但对方其实不认图时，网关的 400 会被翻成「这张图没能发给模型 + 你该怎么办」，原话附在最后，不让人对着 `image_url is not supported` 猜。
- **规则集中一处**：格式白名单（PNG/JPEG/GIF/WebP，HEIC 特意不收 —— 网关不认）、单张 10 MB 上限、批量里一张坏就整批拒收。三个入口各写一份迟早会漂移。
- **图片带引用进事件日志，字节落在 `~/.steve/blobs/`**：base64 动辄几 MB，留在日志里会撞爆 64 KiB 的单事件上限、把整条消息一起截断（截断后的消息还会从 transcript 消失，下一次 run 就接不上）。写入时替换成 `{ ref: "blob:<sha256>", mimeType }`，按内容寻址、天然去重；折叠时读回来，所以重启、续聊、ACP 重连之后模型仍然看得见之前那张图。blob 被清掉只会少那张图，消息和文字都还在。

### 4. 工具就是一个普通对象

```ts
export const myTool: AnnotatedTool<typeof MyParams> = {
  name: "my_tool", label: "My tool",
  description: "…",                            // 给模型看
  parameters: MyParams,                        // TypeBox schema（pi-ai 重新导出了 Type）
  // 除 pi 要求的字段外，工具还能自己声明三件事（见「约定与规范 / 工具与安全」）
  permission: "ask",                            // 执行前是否要用户批准
  metadata: { kind: "edit", title: (args) => `Touch ${args.path}` },   // 客户端怎么呈现
  describe: (args) => ({ summary: `touch ${args.path}` }),             // 审批预览
  execute: async (toolCallId, params) => ({ content: [{ type: "text", text: "…" }], details: {} }),
};
```

真实例子见 `src/features/local-tools.ts`（写文件会给出 diff 预览）与 `src/extensions/builtin/demo-tools.ts`。`execute` 抛错会被 pi 转成 `isError` 的工具结果回灌给模型，模型可自行修正参数重试。

### 5. 事件订阅做 UI

runtime.subscribe((event) => {
  if (event.type === "text_delta") process.stdout.write(event.text);
});
```

`src/entries/render.ts` 处理了 `text_delta` / `thinking_delta` / `tool_start` / `tool_end` / `turn_end` —— 这些是**功能层的归一化事件**（`src/features/events.ts`）。pi 的 `message_update` / `tool_execution_*` 由 `src/features/runtime.ts` 翻译成这套词表，所以协议层与入口层不需要认识 pi 的事件名；而不同线上协议之间的差异（Anthropic 的 `thinking`/`tool_use` 块、OpenAI 的 `reasoning_content`/`tool_calls`）早已被 pi-ai 归一化。

### 6. 失败重试与上下文卫生

`src/features/runtime.ts` 在 `prompt()` 之后检查最后一条 assistant 消息：如果 `stopReason` 是 `error` 且这一轮没跑过工具，就把这轮消息整体回滚再重试（网关 429/502 很常见）；**取消（aborted）不重试**，那是用户的意图。「空内容且失败」的 `transformContext` 过滤放在 `src/kernel/agent.ts`。

这套重试是协议无关的，因此 CLI 与 ACP 客户端行为一致：`npm run acp:ui-test` 的第 17 项断言就是让 mock 先注入两次 429，再验证客户端只看到成功那一轮。

## 本地文件与命令工具

`pi-agent-core` 只提供工具的**形状**（`AgentTool` + 参数校验 + 执行 + 结果回灌），**不带任何内置工具**；内置的 read/write/edit/bash 属于 `pi-coding-agent`，而本仓库刻意不依赖它。所以本地工具在 `src/features/local-tools.ts` 自己实现：

| 工具 | 说明 | 需要批准 |
| --- | --- | --- |
| `read_file` | 读 UTF-8 文本（行号区间、截断标记、二进制拒绝）；图片文件在模型支持视觉时以 image 内容返回（默认上限 4 MiB） | 否 |
| `glob` | `src/**/*.ts` 这类模式列文件（跳过 .git/node_modules/dist 与隐藏项） | 否 |
| `grep` | 正则搜内容，返回 `path:line: text`，可用 `glob` 过滤文件名 | 否 |
| `write_file` | 建目录 + 覆盖写 | **是**（带 diff 预览） |
| `edit_file` | 精确替换，要求唯一匹配，否则报错让模型补充上下文 | **是**（带 diff 预览） |
| `run_command` | `sh -lc` 执行，带超时与输出上限 | **是** |

审批不是盲批：功能层会算出**将要发生什么**（`src/features/change-preview.ts`），两端各取所需——

- CLI 打印 `--- / +++` 形式的 diff（改动行绿/红）；
- ACP 把预览放进 `session/request_permission`：`toolCall.title` 是一行摘要，`toolCall.content` 是 `{ type: "diff", path, oldText, newText }`，客户端可直接渲染（内置测试页就会把 diff 画在授权卡片上）。

预览读取“改动前内容”的后端与工具一致：本地工具读磁盘，ACP 走客户端的 `fs/read_text_file`；读不到就当新建处理。预览失败不会阻塞审批，只会退化成一行说明。

安全边界（都有断言覆盖，见 `npm run tools:test`）：

- **路径收敛**：所有路径解析后必须落在 workspace roots 内（CLI 是 `cwd`，ACP 是 `cwd` + `additionalDirectories`），并解析软链——macOS 的 `/var` → `/private/var` 不会被误判为越界。越界直接拒绝，模型收到可读的错误。
- **不扫隐藏项**：`glob`/`grep` 跳过 `.` 开头的文件与目录，`.env` 不会意外进上下文（显式 `read_file .env` 仍可读，这是有意的）。
- **截断**：读文件与命令输出都有字节上限，命令默认 30s 超时。

## 权限与审批

写操作默认会问一句，问的方式取决于**在哪跑**：CLI 打在终端上；ACP 走客户端的 `session/request_permission`；常驻服务（飞书 / 微信 / 后台）走审批中心——这就是以前「申请了权限但收不到申请」的地方，现在三条渠道都会收到。

### 三个等级

在控制台「🛡️ 权限与审批」里选，**改完立即生效**（下一次工具调用就按新等级判定，不用重启）：

| 等级 | 读 | 工作区内写 | 工作区外写 | 危险命令 |
| --- | --- | --- | --- | --- |
| ① 仅查看 `readonly` | 允许 | 直接拒绝（不询问） | 直接拒绝 | 拒绝 |
| ② 工作区内可修改 `workspace`（默认） | 允许 | 允许 | **发申请** | 拒绝 |
| ③ 完全权限 `full` | 允许 | 允许 | 允许 | **仍然拒绝** |

- **工作区 = 启动目录 ∪ 控制台里配置的目录**。启动目录永远是工作区的一部分——agent 就起在这个项目里，如果连它都要先配置才能读写，那没人会配置对。
- 「工作区外读」在 ②③ 下不拦：读是模型判断"要不要往那儿写"的前提。
- ③ 不是"什么都允许"：会毁灭机器的命令在任何等级下都被拒绝，而且不是提问，是**直接拒绝**（`permission` 闸门里这一步在 `mode === "allow"` 之前，`--permissions allow` 也绕不过去）。判据在 `src/features/access-policy.ts` 的 `DESTRUCTIVE_RULES`，控制台会把同一份清单列出来：删根、`--no-preserve-root`、格式化/分区（`mkfs`、`fdisk`、`diskpart`、`format X:`）、往裸设备写（`dd of=/dev/...`、`> /dev/sda`）、删系统目录、fork bomb、`kill -1` / `killall -9`、关机重启、`chmod -R 777 /`、`shred` / `wipefs`、Windows 的 `rd /s C:\`、`cipher /w`。命令先按 `&&` `||` `;` `|` 换行切段再匹配，所以 `grep -r "rm -rf /" docs` 这种**只是提到**的不会被误伤。

### 申请长什么样

工作区外写触发后，请求挂在审批中心（`src/features/approval-broker.ts`），同时推给已经跟它说过话的飞书会话与微信用户（`src/features/approval-channels.ts`），三处任选其一回答：

- **控制台**：「🛡️ 权限与审批」顶部的待审批卡片，三个按钮；
- **飞书 / 微信**：一条消息带三个编号选项，**直接回复 `1` / `2` / `3`**（也认「允许」「不允许」「以后都允许」）。

| 选项 | 效果 |
| --- | --- |
| 允许（`allow_once`） | 只放行这一次 |
| 不允许（`deny`） | 拒绝，模型收到可读的拒绝原因 |
| 允许此类以后不再询问（`allow_always`） | 记住「**这个工具** + **这个目录**」：以后同一目录下的同类写入不再问，换个目录还会问 |

「允许此类」按工具+目录记而不是按工具名记：允许写一次 `~/notes` 不该等于允许以后所有 `run_command`。申请 10 分钟没人回答按拒绝处理（`DEFAULT_TIMEOUT_MS`），入口那边收到的是 `deny`，不会一直挂着。

### 不弹窗口的原因

- **配置过的目录里写** — 目录内不算"工作区外"，`classify` 直接给出结论，不会再回落去问工具自己的声明（这是之前「配了目录还是弹窗」的原因）；
- **`readonly` 档** — 写操作连问都不问，直接拒绝；
- **危险命令** — 直接拒绝（见上）；
- **`allow_always` 记过的工具+目录** — 不再问。

### 实现

| 文件 | 职责 |
| --- | --- |
| `src/features/access-policy.ts` | 等级、目录、`classify`（这次调用该不该问）、`destructiveReason`（危险命令判据） |
| `src/features/permissions.ts` | 权限闸门：危险命令 → 策略拒绝 → 等级 → 工具声明 → `allow_always` 缓存 |
| `src/features/approval-broker.ts` | 待审批队列：挂起 promise、超时拒绝、幂等回答 |
| `src/features/approval-channels.ts` | 把申请推到飞书/微信，并把回复解析成选项 |
| `src/entries/admin.ts` / `admin-page.ts` | 控制台 API 与「权限与审批」页面 |
| `src/entries/serve.ts` | 串起来：读 `admin.json` 建策略、按会话记住渠道、收到回复后 `answer` |

## 联网：web_search 与 web_fetch

实现同样在功能层，由内置插件 `builtin:web-tools` 注册——入口层不知道 provider、也不知道工具名。一个能力拆成四个文件（同一能力内部互引，`arch:test` 放行）：

| 文件 | 管什么 |
| --- | --- |
| `src/features/web-tools.ts` | 对本地机器必须正确的部分：URL 卫生、SSRF、超时与取消、大小上限、两个工具的装配 |
| `src/features/search-providers.ts` | 厂商适配：tavily / exa / brave / DuckDuckGo / Wikipedia 与 `WEB_SEARCH_PROVIDER` 的解析 |
| `src/features/search-config.ts` | 控制台「系统 → 联网搜索」用的配置读写（写 `~/.steve/.env`） |
| `src/features/html-to-markdown.ts` | 手写的 HTML→markdown 转换器 |两个工具都**不需要审批**：查询不改动本机任何东西，而每次都弹窗只会让模型放弃查证——真正要守的边界在工具内部。

| 工具 | 说明 | 需要 key |
| --- | --- | --- |
| `web_search` | 返回最多 8 条来源（标题 / URL / 摘要 / 日期），并附上「引用来源」的指令 | 否，但配了 key 更好 |
| `web_fetch` | 抓一个 URL，HTML 转成 markdown、文本原样返回；带出处头（状态码 + 类型） | 否 |

**开箱即用**：什么都不配也有 `web_search`，走无 key 的 DuckDuckGo；配了 `TAVILY_API_KEY` / `EXA_API_KEY` / `BRAVE_API_KEY` 任一，就自动换成那一家（有 key 的优先于无 key 的，不需要改别的）。

| `WEB_SEARCH_PROVIDER` | 需要的 key | 说明 |
| --- | --- | --- |
| 不设 | 无 | 有 key 用那家，没有就用 `duckduckgo` |
| `duckduckgo`（`ddg`） | 无 | 通用网页结果。抓的是它自己的页面接口，被限流时会明说并建议改走 wikipedia |
| `wikipedia` | 无 | 中英维基并发查询后合并。只有百科内容，查不到版本号、价格、新发布 |
| `tavily` | `TAVILY_API_KEY` | 带一段总结 + 来源，最适合「直接给答案」 |
| `exa` | `EXA_API_KEY` | 语义检索，返回页面正文片段 |
| `brave` | `BRAVE_API_KEY` | 单次最便宜的独立索引 |
| `none` | — | 关掉 `web_search`，只留 `web_fetch` |

**点名是绑定的**：写了 `WEB_SEARCH_PROVIDER=brave` 却没配 `BRAVE_API_KEY`，就不注册搜索工具，不会偷偷去用别家——静默降级会让人以为在用 Brave 的结果。不点名时的降级只发生在「无 key → 有 key」这一层。

provider 是表驱动：`SEARCH_PROVIDERS` 里加一个 `search()` 就是接入一家，核心不认识任何厂商的字段。`web_search` 的工具描述会写明当前数据源（`via DuckDuckGo` 等），模型据此知道自己拿到的是什么来源。

**抓取的边界**（都有断言覆盖，见 `npm run web:test`）：

- **只抓 http(s)**，URL 内嵌凭据直接拒绝。
- **拒绝内网地址**。steve 常常跑在内网机器上，`169.254.169.254` 就能读到云主机凭据，所以回环、私网、链路本地、CGNAT、组播、IPv6 私有段与 IPv4-mapped IPv6 全部拒绝；域名先解析再判定，解析出多个地址时**任一**是私有就整体拒绝。
- **重定向只跟同源**，且每一跳重新校验，最多 3 跳。公网页面 302 到 `169.254.169.254` 是读元数据最经典的一招。
- **只读 HTML / 文本**，二进制类型直接拒绝；正文最多读 5 MB，交给模型的最多 200 000 字符（截断会明说）。
- HTML→markdown 是手写的小转换器（标题 / 段落 / 列表 / 代码块 / 表格 / 链接 / 加粗），不引第三方库以保住零依赖；畸形页面降级成纯文本而不是报错，超深嵌套（>512 层）直接放弃结构，避免未闭合标签把事件循环卡死。

**失败一律抛错**：工具契约是「返回即成功、抛错即失败」——运行时把抛出的错误变成 `isError` 的工具结果回灌给模型。所以这两把工具的取消、超时、HTTP 状态码、内网地址、空参数全部 `throw`，返回的 `content` 里只有真正的结果；把错误写进 `content` 会被当成成功，模型就会以为「查到了」。

系统提示词里另有一段「什么时候该上网查」：会过时的东西先查再答、手边能查到的不搜、一次查一层（先 search 再 fetch 最相关的一两个页面）、用了就给 markdown 链接、搜不到就说搜不到。

CLI 的三种审批模式：

```bash
npm run dev                     # 默认：写/执行前在终端问 y/n（非交互运行时默认拒绝）
npm run dev -- --resume 9f3a1c7e  # 续上次的会话（id 在退出时打印）
npm run dev -- --yes            # 自动批准所有写/执行（危险，慎用）
npm run dev -- --read-only      # 只注册读工具，没有审批提示
npm run dev -- --audience full  # 显示 thinking 与原始工具参数/输出（默认 user 只给摘要）
```

终端默认用 `user` 受众投影（`features/projection.ts`）：模型思考、工具参数原文与工具输出原文都不上屏，只留 `tool › read_file` 这样的标题与一行结果摘要；`--audience full` 恢复成改造前的完整视图，`--audience audit` 另外把原始事件追加到 `~/.steve/audit.jsonl`。ACP 端固定 `full`，客户端行为逐条不变。

ACP 侧沿用客户端提供的授权弹窗；只有客户端**没有**声明 `fs`/`terminal` 能力时，才可用 `--allow-local-tools` 让会话回退到本地工具（默认关闭，避免客户端环境里的 agent 绕过沙箱改本机文件）。同名工具不会重复注册：客户端提供了就用客户端的。

## 跨平台

核心逻辑不依赖平台：零原生模块、路径全走 `node:path`（glob/grep 匹配时统一成 `/`，但喂给 `fs.watch`/`statSync` 的目录一律换回原生分隔符）、`clean` 脚本用 `node -e` 而不是 `rm -rf`、临时目录走 `os.tmpdir()`、MCP 分帧对 CRLF 容错、`%COMSPEC%`/`PATHEXT`/`taskkill /T` 这些 Windows 语义已按平台分支。

| 能力 | Linux | macOS | Windows |
| --- | --- | --- | --- |
| CLI / ACP / 插件 / MCP / 会话持久化 | ✅ | ✅（已实测） | ⚠️ 已按平台语义分支，未在真机验证 |
| `read_file` / `glob` / `grep` / `write_file` / `edit_file` | ✅ | ✅ | ⚠️ 路径收敛按大小写不敏感比较 |
| `run_command` | `$SHELL -lc` | `$SHELL -lc` | `%COMSPEC% /d /s /c`（默认 `cmd.exe`） |
| MCP server 子进程 | 进程组 | 进程组 | `taskkill /T /F` 连孙进程一起收 |
| 后台服务（`steve start` / `stop` / `steve-reload` / 后台重启按钮） | ✅ | ✅（已实测） | ⚠️ 按平台语义分支（`taskkill /T`），未在真机验证 |
| `npm run acp:ui-test` | ✅（需 chrome/chromium） | ✅（Chrome / Chromium / Edge） | ⚠️ 已加 `Program Files` 候选，或设 `CHROME_PATH` |

已知差异与应对：

- **shell**：`run_command` 默认取 `$SHELL`（POSIX）/ `%COMSPEC%`（Windows）。想固定用别的 shell（Git Bash、pwsh 等）就设这两个环境变量，或在代码里给 `createLocalTools({ shell: { file, args } })` 传值。
- **路径大小写**：Windows 与默认的 macOS 文件系统不区分大小写，路径收敛会先 `toLowerCase()` 再比；Linux 保持敏感，边界不放宽。
- **环境变量前缀写法**：文档里的 `LLM_API_KEY=mock npm run dev` 是 POSIX 语法；PowerShell 用 `$env:LLM_API_KEY="mock"; npm run dev`。
- **隐藏项**：`glob`/`grep` 靠 `.` 前缀跳过隐藏文件，Windows 的"隐藏"属性不生效（安全边界仍由路径收敛保证）。
- **测试脚本**：收尾在 Windows 上走 `taskkill /T`（`SIGTERM` 在 Windows 上没有可发送的对应物），`npm run verify` 里的 `npm` 会换成 `npm.cmd` 并套一层 shell，`HOME` 与 `STEVE_HOME` 都指向临时目录（Windows 上 `os.homedir()` 读 `USERPROFILE`）。
- **重启**：不需要自己写 supervisor。`steve start` 起的服务自带一层看管（退出码 75 → 重新拉起），后台的重启按钮因此在三个平台都一样；没走 `steve start`（比如终端里直接 `steve-serve`）时，按钮会派生一个 `steve-reload restart` 先停后启。细节见 [后台服务](#后台服务steve-start--stop--steve-reload)。
- **信号**：Windows 上 Ctrl+C 会映射成 `SIGINT`，`steve-serve` 的优雅退出正常；`SIGTERM` 在该平台上不存在，所以 `steve stop` 在 Windows 上走 `taskkill /PID <pid> /T /F`（`src/features/service-runtime.ts` 的 `stopProcess`），进程树一起收，不会留下 MCP server 之类的子进程。

> 所有验证都在 macOS 上跑过（29 个测试脚本 + headless Chrome）；Windows 分支是按平台语义写的，**未在真机实测**——首次在 Windows 上跑请先 `npm run verify -- --fast`。

## 拓展（插件）

插件是构建之外的独立 ES module，按约定发现：

| 位置 | 作用 |
| --- | --- |
| `~/.steve/extensions/*.mjs` | 全局（唯一的自动发现目录，与 cwd 无关） |
| `--extension <path>`（ACP）/ `STEVE_EXTENSIONS=a,b`（两端） | 显式指定 |
| `STEVE_DISCOVERY=off` / `--no-discovery`（ACP） | 只加载显式指定的插件，跳过上面的目录（CI、排查插件冲突时用） |

```js
// examples/extensions/git-status.mjs
export default function gitStatus(pi) {
  pi.registerTool({
    name: "git_status",
    description: "Show the git working tree status.",
    parameters: pi.Type.Object({ short: pi.Type.Optional(pi.Type.Boolean({})) }),
    execute: async (_id, params) => ({ content: [{ type: "text", text: (await pi.ctx.exec("git", ["status"])).stdout }] }),
  });
  pi.registerCommand({ name: "git-status", description: "git status --short --branch", run: async () => (await pi.ctx.exec("git", ["status", "--short", "--branch"])).stdout });
}
```

插件能挂的接缝（全部定义在 `src/extensions/api.ts`）：

| 接缝 | 语义 | 落到哪里 |
| --- | --- | --- |
| `on("tool_call")` | 返回 `{ block: true }` 直接拒绝这次工具调用 | pi 的 `beforeToolCall`（在权限闸门**之前**） |
| `on("tool_result")` | 改写工具结果（`text` / `details` / `isError`） | pi 的 `afterToolCall` |
| `on("context")` | 改写发给模型的消息数组 | pi 的 `transformContext`（在内置失败轮过滤之后） |
| `on("before_provider_headers")` | 就地改请求头（**同步**：streamFn 不能 await） | `src/model/stream.ts` 的 header 钩子 |
| `on("text_delta" … "turn_end")` | 观察归一化事件（`src/features/events.ts` 那套词表） | 功能层事件派发 |
| `registerTool` / `registerCommand` | 加工具、加斜杠命令 | 工具表；CLI 斜杠命令 + ACP `available_commands_update` |

**原则：插件优先（plugin-first），而不是插件唯一。** 一切**能力**都由插件贡献；核心只保留三件不可插件化的东西（判据与 Tier 划分见「约定与规范」第 2 节）：

| 核心保留 | 为什么 |
| --- | --- |
| 引导：`kernel/`、`model/`、`extensions/host.ts` | 插件宿主不能加载自己；没有模型就没有 agent |
| 边界：`features/permissions.ts`、路径收敛、截断 | 插件只能**加**约束，永远不能放宽安全边界 |
| 协议：`protocols/`、`entries/` | 插件 API 协议中立，协议层是宿主，插件不该认识 ACP |

判据是 **dogfooding**：如果内置能力写不成插件，那是 API 不够用。目前已经这样搬过三轮 ——

1. 内置命令（`/tools` `/stats` `/model` `/new` `/mcp` `/help`）→ `src/extensions/builtin/session-commands.ts`
2. MCP → 插件用 `registerMcpServer()` 声明，核心负责连接（CLI 侧唯一的 MCP 入口）
3. 演示工具（`get_current_time`）→ `src/extensions/builtin/demo-tools.ts`，`src/features/tools.ts` 已删除
4. 本地工具（6 个）→ `src/extensions/builtin/local-tools.ts`：入口只发布策略（`workspace.access` 阶梯 `none → read → write → exec`），
   插件按策略注册；`features/local-tools.ts` 只剩实现。**默认不注册**：前端不发布策略就没有本地能力

**核心工具和插件工具用同一套声明**（`src/features/tool-annotations.ts`）：`read_file` / `write_file` / `run_command` 这些核心工具也是自己声明 `permission`、`metadata`、`describe`；**协议层现在不认识任何工具名**（连兜底名字表都删了，只保留 `protocols/acp/tools.ts` 里"定义"客户端工具的那三处），权限闸门也只看声明。`arch:test` 会挡住回退。

插件能贡献的东西：

| 能力 | API | 核心做什么 |
| --- | --- | --- |
| 工具 | `registerTool({ name, description, parameters, execute, permission?, metadata? })` | 校验、执行、结果回灌；`permission: "ask"` 交给权限闸门 |
| 斜杠命令 | `registerCommand({ name, description, run })` | CLI 斜杠命令 + ACP `available_commands_update` |
| MCP server | `registerMcpServer({ name, command, args, env })` | 连接、工具并入工具表（`mcp__server__tool`）、会话结束关闭子进程 |
| 呈现元数据 | `registerTool({ metadata: { kind, title } })` | ACP 工具卡片完全按声明渲染（协议层不认识工具名，没有兜底表） |
| 审批预览 | `registerTool({ describe: (args) => ToolChangePreview })` | 权限闸门优先用工具自己的预览，宿主回调只是兜底 |
| 会话内省 | `ctx.session.{ tools, commands, model, mcp, stats(), reset() }` | 只读视图，够写 `/tools`、`/stats`、`/mcp` 这类命令 |
| 会话策略（只读） | `ctx.workspace.{ roots, access, shell? }`、`ctx.session.model.supportsImages` | **前端发布、插件只读**：决定注册哪些工具；边界（路径收敛、权限闸门）仍在核心 |

### MCP 接入

只实现了 **stdio** 传输（`http`/`sse`/`acp` 明确报「不支持」，不静默忽略）。接入方式两种：

**1. `~/.steve/mcp.json`（内置插件，无需写代码）** —— 仓库根目录有模板 `mcp.example.json`，直接复制：

```bash
mkdir -p ~/.steve && cp mcp.example.json ~/.steve/mcp.json
```

格式和 Claude Desktop / Cursor 一样，可以直接抄过来（`"//"` 字段是注释，会被忽略）：

```jsonc
// .steve/mcp.json（项目级）或 ~/.steve/mcp.json（全局）
{
  "mcpServers": {
    "amap-maps": {
      "command": "npx",
      "args": ["-y", "@amap/amap-maps-mcp-server"],
      "env": { "AMAP_MAPS_API_KEY": "..." },   // 不支持 ${VAR} 插值，这里就是字面量
      "timeoutMs": 120000
    }
  }
}
```

三条规则：**同名时插件/客户端声明优先**（配置里那条在 `/mcp` 里显示为 `skipped` 并说明原因）；**项目级优先于全局**；**坏文件、坏条目只记日志跳过**，不影响会话。

server 进程**在会话的 cwd 里启动**，所以 `args: ["."]`、相对脚本路径都指向你当前的项目（客户端从别处启动 ACP server 时也一样）。

**2. 插件里声明** —— 终端与 ACP 客户端都生效，需要读环境变量或用条件逻辑时用它（完整示例：`examples/extensions/mcp-server.mjs`）：

```js
// ~/.steve/extensions/mcp-server.mjs
export default function (pi) {
  pi.registerMcpServer({
    name: "amap-maps",
    command: "npx",
    args: ["-y", "@amap/amap-maps-mcp-server"],
    env: [{ name: "AMAP_MAPS_API_KEY", value: process.env.AMAP_MAPS_API_KEY ?? "" }],
    timeoutMs: 120_000,          // npx 首次要下载包，默认 20s 握手超时可能不够
  });
}
```

**3. 客户端在 `session/new` 里传（ACP）** —— ACP 客户端把它自己的 MCP 配置随会话送进来，`/mcp` 里来源标成 `client`。终端里没有客户端，所以 CLI 只有前两条路。

接入后核心负责这些事：

| 行为 | 说明 |
| --- | --- |
| 命名 | 工具叫 `mcp__<server>__<tool>`（`/tools` 能看到），MCP 的 `inputSchema` 直接当参数 schema 用 |
| 权限 | **一律先问**（MCP server 能做的事和它自己一样多），拒绝就是一次 `isError` 工具结果 |
| 失败隔离 | 连不上只记日志并跳过，不影响会话；`/mcp` 会写出原因（含 server 的 stderr 末行） |
| 连接时机 | **`session/new` 不会被 MCP 阻塞**：后台连接，**每个 server 一连上就挂到会话**（客户端对初始化有超时，IDEA 等不及会杀进程：`exit code 143`）。所以第一个问题可能还没有 MCP 工具，`/mcp` 里能看到它陆续就绪 |
| 生命周期 | 会话结束 / `session/delete` 时关掉子进程 |

排查顺序：`/mcp` 看状态 → 看 `[mcp <name>] ...` 日志里 server 自己的输出 → 手动跑一遍 `command + args` 确认它能起来。

| 现象 | 原因与处理 |
| --- | --- |
| `failed — ... exited (code 1): <原因>` | server 自己启动失败，多半缺 env（API key） |
| `failed — MCP initialize timed out` | `npx -y` 首次下载太慢 → 加 `timeoutMs`，或先 `npm i -g` |
| `unsupported — transport "http"` | 只实现了 stdio |
| `skipped — the plugin declaration wins` | 同名 server 在插件/mcp.json 里各声明了一次，按优先级只连一个 |
| 客户端报 `Failed to initialize ACP process` / 进程被 SIGTERM（143） | 初始化太慢被杀：升级到会后台连 MCP 的版本（现在 `session/new` 约 20ms 返回）；或先把慢 server（`npx -y ...`）预热 |
| `[extensions] failed to load ...` | `registerMcpServer` 校验失败（缺 name/command）会让整个插件加载报错 |
| `[mcp.json] ...: missing "command"` | mcp.json 的条目缺 command（stdio 必需），该条被跳过 |

实测（走真实 npx）：`@amap/amap-maps-mcp-server` 12 个工具、`@modelcontextprotocol/server-filesystem` 14 个工具，都能被模型调用并拿到结果。

三条设计约束：

- **插件只说功能层的词汇**，不吐协议专属事件，所以同一个插件在两端行为一致：`/git-status` 在终端是斜杠命令，在 ACP 客户端里由 `available_commands_update` 播报、由 ACP 本地执行。
- **隔离**：加载期抛错的插件被记录并跳过；钩子抛错只写日志，不会中断 agent 循环（`npm run plugins:test` 有专门断言）。
- **不是 pi 扩展的兼容层**：pi 的扩展由 `pi-coding-agent` 的 extension runner 加载，本仓库刻意不依赖它；这里的 API 只是「pi 风格」（同名 `on(...)`、`ctx.hasUI`），因此不保证能直接跑 pi 的扩展文件。

## ACP：把 Agent 暴露给 ACP 客户端

`src/protocols/acp/` 是一个基于 [`@agentclientprotocol/sdk`](https://www.npmjs.com/package/@agentclientprotocol/sdk) 的 ACP **服务端**（agent 侧）：客户端作为 client 启动/连接它，就能拿 pi 当后端对话。

**客户端不限于编辑器**。ACP 生态里既有编辑器/IDE（IDEA、VS Code 扩展、Neovim、Emacs 等），也有终端/TUI 客户端、桌面与 Web 应用、移动端、聊天机器人桥（Slack / Telegram / 飞书）和笔记本内核。steve 只实现 agent 侧，对客户端类型没有假设；真正的差异在 `initialize` 里**声明的能力**：

- 声明了 `fs` / `terminal` 的客户端，文件与命令工具由**客户端**执行（改的是编辑器里的缓冲区/它的终端）；
- 没声明的（多数 TUI、桥接机器人、自建 Web UI），会话里就没有这些工具 —— 需要本地能力时加 `--allow-local-tools` 回退到本机实现。

所以下面出现的「客户端配置」以 IDEA 为例，其他客户端照同样的 `agent_servers` 约定填即可。

```
src/protocols/acp/main.ts      CLI：--transport stdio|http、--port、--token、--permissions、--ui、--cors
src/protocols/acp/transport.ts 传输层：stdio（ndJsonStream）/ Streamable HTTP + WebSocket（experimental/server + node 适配器）/ 静态托管测试页
src/protocols/acp/agent.ts     每个连接一个 AgentApp：initialize / session/new / session/prompt / session/cancel
src/protocols/acp/session.ts   一个 ACP session = 一条事件流 + 一个 worker 执行器；session/prompt = submit + 等终态，事件经投影变成 session/update，权限走 hooks.beforeToolCall
src/protocols/acp/tools.ts     由**客户端**执行的工具：read_file / write_file / run_command
src/protocols/acp/content.ts   ACP ContentBlock <-> 与 provider 无关的文本/图片
src/protocols/acp/tool-call.ts 工具卡片呈现：kind / 标题 / 内容块（含终端内嵌）
web/acp-http-client.js   ACP over Streamable HTTP client（浏览器与 Node 共用，测试页和 probe 都跑它）

会话状态：ACP 与 CLI 写的是同一份事件日志（`~/.steve/streams/`）。`session/load` 回放的是折叠后的事件流；如果目标会话只有旧版 `<id>.json`（S1 之前的产物），加载时会先把它导入事件日志再回放，续聊也走新日志。`--no-sessions` 或没有 session-dir 时退回内存内的 runtime 路径，行为与改造前一致。
test-acp-jsonrpc.html    浏览器测试页：连接、对话、原始 JSON-RPC 日志、client 能力模拟
```

### 启动

```bash
npm run build
npm run acp                                   # stdio（客户端默认方式）
npm run acp -- --port 8890 --token secret     # TCP 端口：Streamable HTTP + WebSocket
npm run acp -- --port 8890 --cors "*"          # 额外允许跨域浏览器调用（默认关闭，见下）
npm run acp -- --port 8890 --allow-local-tools  # 客户端没有 fs/terminal 能力时回退到本地工具
```

`--port` 模式下默认还会在 `/` 提供内置的浏览器测试页（`--no-ui` 关闭）。

客户端侧的配置（以 IDEA 的 `~/.jetbrains/acp.json` 为例）：

```jsonc
// ~/.jetbrains/acp.json
{
  "default_mcp_settings": {},
  "agent_servers": {
    "steve": {
      "command": "node",
      "args": ["/绝对路径/steve/dist/protocols/acp/main.js"],
      "env": { "LLM_API_KEY": "..." }   // 不设也能读同目录的 .env
    }
  }
}
```

### 打包与分发（装到别处怎么连）

没有打包器：`npm run build` 用 `tsc` 直接输出 `dist/`（60 个文件、456 KB），入口都带 shebang。要分发给别人或装到别的机器，用 tarball：

```bash
npm run build
npm pack                      # → zhyoung-steve-0.1.0.tgz（126 KB，files 字段已限定内容）
npm i -g ./zhyoung-steve-0.1.0.tgz   # 装上三个命令：steve（CLI）/ steve-acp（ACP server）/ steve-acp-serve（一键起 HTTP 服务）
npm i -g @zhyoung/steve       # 已发布的话，直接从 registry 装
# 或者只在本机试用：npm link
```

`bin` 六个入口：`steve`（终端对话，另有 `start` / `stop` / `status` 三个后台服务子命令）、`steve-acp`（ACP server）、`steve-acp-serve`（把 HTTP 服务那串参数固定下来的启动脚本，`--daemon` / `--stop` / 日志见 [acp-server.md](./doc/acp-server.md) §2.1）、`steve-serve`（常驻 Personal Agent 服务，见 [serve.md](./doc/serve.md)）、`steve-reload`（后台重启：先停后启，见 [后台服务](#后台服务steve-start--stop--steve-reload)）、`steve-wechat`（扫码登录微信 ClawBot，`--status` / `--logout`，见 [serve.md](./doc/serve.md#微信clawbot)）。`steve --version`（`-v`）只打印版本号，便于脚本比对；`steve-acp --help` 的表头同样带版本。**版本号只有 `package.json` 一处**（`src/model/version.ts` 运行时读它），`--version`、ACP `initialize` 握手与 MCP `clientInfo` 都走这里，所以不会出现「包发了 0.1.2、握手还自报 0.1.0」这种走岔。于是客户端配置可以简单到：

```jsonc
// ~/.jetbrains/acp.json
{
  "agent_servers": {
    "steve": {
      "command": "steve-acp",                       // 或用绝对路径：/usr/local/bin/steve-acp
      "args": [],
      "env": { "LLM_API_KEY": "...", "LLM_BASE_URL": "...", "LLM_MODEL_ID": "..." }  // 不写则读下面的文件
    }
  }
}
```

**凭据从哪来**（按优先级，真实环境变量最优先）—— 装到别处后最常用的两种：

| 放哪 | 适用 |
| --- | --- |
| `~/.steve/.env` | **唯一**的配置文件位置：任何 entry、任何 cwd 都读这一份（首次启动会自动创建 `~/.steve`） |
| `STEVE_HOME` 环境变量 | 把整个状态目录换到别处（测试、非常规安装） |
| 客户端 `env` 块 | 只想在某个客户端里用某套凭据 |

ACP 的 `session/new` 会带上工作目录（工具与权限按它生效），但 MCP 配置（`~/.steve/mcp.json`）与插件（`~/.steve/extensions/`）是**全局**的：换目录不会换配置。

HTTP / WebSocket 模式（客户端支持远程连接时用）：

```bash
steve-acp --port 8890 --token secret --cors "*"   # 端点 http://127.0.0.1:8890/acp，页面 http://127.0.0.1:8890/
npm run acp:serve                                  # 一键启动：8891 + token 取自 ~/.steve/.env 的 ACP_TOKEN（见 doc/acp-server.md §2.1）
npm run acp:serve -- --daemon                      # 后台跑，日志/pidfile 在 ~/.steve/log/（--stop 停）
```

验证连接（`acp:client` 可以从任意目录运行，agent 路径按脚本位置解析）：

```bash
node /path/to/steve/scripts/acp-client.mjs --command steve-acp --agent-args "" "现在几点？"
node /path/to/steve/scripts/acp-http-probe.mjs --url http://127.0.0.1:8890/acp --token secret "run ls"
```

两个坑：

- **别只拷 `dist/`**：产物是 ESM，需要同级的 `package.json`（`"type": "module"`）以及三个运行时依赖（pi 两个包 + ACP SDK，约 18 MB）。用 `npm pack` + `npm i -g` 就没这个问题。
- **UI 页面随包走**：HTTP 模式的 `/` 由 `test-acp-jsonrpc.html` 提供，`files` 里已经包含它（`arch:test` 会检查，防止漏掉）。

### 发布到 npm

包名是 scoped 的 `@zhyoung/steve`（`steve` 这个无 scope 的名字在 npm 上已被占用），发布相关字段都已经填好：
`license` / `repository` / `homepage` / `bugs` / `keywords` / `publishConfig.access=public`，以及
`prepublishOnly: npm run build`（`files` 里只有构建产物 `dist`，不构建就会发一个空包）。

发布有两条路：**第一次必须手工发**（npm 的 trusted publisher 配置页在「包已有的 Settings」里，包必须先存在于 registry 上），
之后交给 GitHub Actions：**合入 `main` 就自动检查并发布**，仓库里不放任何长期凭据。

```bash
# 仅第一次（把包先发上去，顺便验证会发什么）
npm login --registry=https://registry.npmjs.org/   # 注意别登录到公司内网镜像上
npm whoami --registry=https://registry.npmjs.org/  # 确认是 zhyoung
npm run verify:ci             # = npm run verify -- --fast（CI 用的那个独立入口）
npm publish --dry-run         # 先看会发什么（会跑 prepublishOnly → build）
npm publish                   # access/registry 都由 publishConfig 定好，直接发
npm view @zhyoung/steve --registry=https://registry.npmjs.org/   # 确认上线
```

发上去之后，在 npmjs.com 上做**一次性**配置：包 → Settings → **Trusted Publisher** → GitHub Actions，填
Organization or user `resp-200`、Repository `steve`、Workflow filename `release.yml`（**文件名必须和
`.github/workflows/release.yml` 完全一致，改名会静默失去发布权限**）、Environment 留空。

之后每次发版只有两步：**改 `package.json` 的 `version`，合入 `main`**。

```bash
npm version patch --no-git-tag-version   # 只改 version，不建本地 tag
git commit -am "chore: 0.1.4" && git push
# 合并进 main 后，.github/workflows/release.yml 自动：
#   校验类型/构建 → npm run verify:ci（和本地同一套 30 步）→ 版本号不在 npm 上就发布
```

合并进 `main` 但不改版本号时，workflow 走同一条链路但**跳过发布**（`npm view` 查到版本已存在就只验证），
所以日常合并不会因为它把 CI 变红——「要不要发版」这件事由「版本号有没有变」决定，不需要记 tag 规则。
发布凭据由 OIDC 现换（workflow 里只需要 `id-token: write` 权限），不涉及 `NPM_TOKEN`，所以没有
「token 过期发版失败」和「token 泄漏」这两类问题。npm 的 trusted publishing 要求 npm ≥ 11.5.1，
workflow 里显式 `npm install -g npm@latest`，不猜 runner 自带哪个版本。

**CI 起不来时的手工兜底**：直接 `npm publish` 仍然可用（需要 `npm login`），也就是上面第一次那套命令。

四个容易踩的点：

- **registry**：`publishConfig.registry` 已经写死成公共 registry，所以就算本机 `~/.npmrc` 指向公司内网镜像（很常见），
  `npm publish` 也不会发错地方。但 `npm login` / `npm whoami` **不受 publishConfig 影响**，必须自己带上 `--registry`。
- **版本号**：同一个版本不能重复发布，所以每次发版前先改 `version`。忘了改的后果不是 CI 变红，而是"这次不发版"——
  看 workflow 日志里的 `已跳过发布` 那一行即可。
- **触发条件**：只有 push 到 `main` 才触发。特性分支上的推送只跑你自己的 CI（本仓库当前没有），不发布。
- **`npm ci --ignore-scripts`**：本仓库没有需要编译的原生模块（`ws` 是纯 JS），装依赖不跑生命周期脚本更安全。
  以后要是加了原生依赖，记得把这行改回去。

`arch:test` 有一条断言盯着「可发布」这件事（`private` 不能是 `true`、license/repository/prepublishOnly 必须在），
免得以后不小心改回去。

### 自带的测试客户端

`scripts/acp-client.mjs` 是一个完整实现的 ACP client（含 fs / terminal 回调），既能验证服务端，也能当接入参考：

```bash
npm run acp:client -- "用一句话介绍这个项目"
npm run acp:client -- --deny "把 hello 写到 /tmp/x.txt"          # 拒绝权限，观察工具被拦截
npm run acp:client -- --cancel-after 1000 "数到 100"             # 中断本轮
npm run acp:client -- --http http://127.0.0.1:8890/acp --token secret "hi"
npm run acp:client -- --ws ws://127.0.0.1:8890/acp --token secret "hi"
npm run mock &                                        # 离线：不消耗真实模型额度
LLM_API_KEY=mock LLM_MODEL_ID=mock LLM_BASE_URL=http://127.0.0.1:8899/anthropic npm run acp:client -- "现在几点了？"
```

### 抓客户端与 agent 之间的流量

客户端只会把 agent 的 stderr 转出来，看不到自己发了什么 —— 排查「客户端里一直卡在 Starting…」时，把客户端指到探针上，双向 JSON-RPC 都会落盘：

```jsonc
// ~/.jetbrains/acp.json
{ "agent_servers": { "steve": { "command": "node",
    "args": ["/path/to/steve/scripts/acp-tap.mjs"] } } }
```

```bash
tail -f ~/.steve/acp-tap.log      # → client / ← agent，一行一条消息
```

可选环境变量：`STEVE_ACP_TARGET`（默认 `steve-acp`）、`STEVE_ACP_TARGET_ARGS`、`STEVE_ACP_TAP`。看完记得把客户端指回 agent。

### 浏览器测试页 `test-acp-jsonrpc.html`

```bash
npm run build
npm run acp -- --port 8890        # 打开 http://127.0.0.1:8890/ （同源，无需 CORS）
```

也可以**直接双击打开** `test-acp-jsonrpc.html`（`file://`）——页面内的 ACP client 是内联的，不依赖 ES module：

```bash
npm run acp -- --port 8890 --cors "*"          # file:// 是跨域请求，必须开 CORS
open test-acp-jsonrpc.html                       # 端点默认 http://127.0.0.1:8890/acp
```

`file://` 打开时会提示需要 `--cors`：浏览器以 `Origin: null` 发跨域请求，而且访问 localhost 属于 Private Network Access，服务端会在预检响应里补 `Access-Control-Allow-Private-Network: true`。想连别的端口/带 token，可以用查询参数覆盖：`test-acp-jsonrpc.html?endpoint=http://127.0.0.1:9000/acp&token=secret`。

页面本身就是一个真实的 ACP client（`web/acp-http-client.js`，浏览器 / Node 通用；页面里那份由 `npm run acp:ui-sync` 从模块生成，`npm run acp:ui-test` 会校验两者一致）：

- **Streamable HTTP 正确姿势**：`POST initialize` 拿到 `Acp-Connection-Id` → `GET` 开连接级 SSE → `session/new`（响应从连接 SSE 回）→ 每个 session 再开一条 `Acp-Session-Id` 的 SSE，`session/update` 与 `session/prompt` 的响应都从这条流回来；`POST` 本身只返回 202。
- **server → client 请求**：`session/request_permission` 渲染成页面里的授权按钮（允许一次 / 总是允许 / 拒绝），`fs/read_text_file`、`fs/write_text_file`、`terminal/*` 由页面用「内存文件系统 + 模拟终端」实现，写入结果实时显示在页面底部。
- **原始 JSON-RPC 面板**：可手发改任意方法，右上角日志按方向（→ / ←）记录全部双向消息，方便对着协议排查。
- **`window.acpTest`**：暴露 `connect / newSession / sendText / chatText / logText` 等，可在 DevTools 控制台或自动化脚本里驱动页面。

### 测试脚本

| 脚本 | 作用 |
| --- | --- |
| `npm run acp:client` | 完整 ACP client，走 **stdio** 或 `--http` / `--ws`，可在编辑器等真实客户端之外验证服务端 |
| `npm run acp:probe` | Node 版 HTTP client（import 浏览器同一份 `web/acp-http-client.js`），带真实的 fs/terminal 回调 |
| `npm run acp:ui-test` | 用 headless Chrome + CDP 驱动 **真实测试页**（`http://` 或 `file://` 都行），17 项断言覆盖流式输出、授权/拒绝、虚拟 FS、取消、429 重试等 |
| `npm run acp:ui-sync` | 从 `web/acp-http-client.js` 重新生成页面里内联的那份 client |
| `npm run plugins:test` | 插件层 26 项断言：发现/加载/隔离、四个钩子、事件派发，以及 ACP 端到端（命令播报、`/command` 本地执行、guard 在权限询问前拦下危险命令） |
| `npm run tools:test` | 本地工具 52 项断言：路径收敛（读/写/cwd/相对逃逸）、读写改、glob/grep、二进制与图片、命令退出码与超时、审批 diff 预览、CLI `--yes`/默认拒绝/`--read-only`/交互式审批、ACP 无能力时的本地回退与 diff 审批 |
| `npm run sessions:test` | 会话持久化 38 项断言：store 往返/列表/删除/id 安全/损坏文件、runtime 快照与 transcript 归一化、ACP `session/load`（落盘、历史回放、用户消息文本、续聊、未知 id 报错、只有 `<id>.json` 的旧会话被导入事件日志）、CLI 的 sessionId 展示、退出续期提示、显式 `--resume`（含无值/非法 id/未知 id/与 `--no-sessions` 冲突四种报错）、`/new` 清空、`--no-sessions` |
| `npm run streams:test` | 事件日志 63 项断言：append/read/seq 连续性、`fromSeq` 增量、订阅补历史与取消、轮转跨文件、崩溃撕裂行跳过与续写、fork 独立编号、超限事件截断后消息仍留在 transcript（只丢被裁掉的负载），图片字节落 `blobs/<sha256>` 且日志只存引用（去重、删掉 blob 只少图不丢消息），以及兼容层双写/旧 json 回退/两条读路径折叠一致 |
| `npm run folds:test` | 状态折叠 35 项断言：每类事件产不产消息逐条、`run.failed` 不产生消息（等价旧回滚）、截断事件跳过、图片/详情/错误透传、`foldStatus` 的 activeRun/queued/usage/turnCount/toolCallCount、`forkEvents` 截断与重排、真实 mock 对话折叠结果与旧 `runtime.snapshot()` 逐条相等（toolCallId 链接一致）、重放流续跑与连续两轮结果相同 |
| `npm run serve:test` | 常驻服务 49 项断言：health/version、token 鉴权（缺失/错误/非回环无 token 拒绝启动）、流创建与列表、SSE 头（`text/event-stream` 与 `X-Accel-Buffering: no`）、用户投影（无工具参数/无 details/无 `run.turn.settled`）、历史回放与实时一致、消息投递 `202 {runId}`、非法/未知流报错、取消活动 run 与未知 run 404、审批端点、webhook 签名接受与拒绝、触发后台 run 落盘（`trigger.fired`/`[watch:name]` 前缀/background 模式）、`--no-watch` 关闭 hooks、微信无主人登录的首条消息认主（回的是发送者不是 bot、写盘 `owner_id`、从流里学到 `bot_id`、保留原 token） |
| `npm run feishu-markdown:test` | 飞书消息格式 38 项断言：markdown 检测（表格/标题/列表/代码块/行内代码/粗体/链接/引用各一，散文与 `2 * 3` 不误判）、`post` 正文（单行、围栏单独成行、首尾空白、空文本、元素都是 md）、纯文本降级（标题/粗体/行内代码/代码块/表格/链接/引用/删除线/空行压缩）、分块（短消息不切、超长切分、每块不超限、`(1/N)` 标号、优先换行处切、跨块代码块重新围栏且闭合、跨块表格重复表头、结尾不被截断） |
| `npm run feishu-card:test` | 飞书卡片 41 项断言：构建器（无标题不产生 header、Markdown 原样透传、颜色白名单与回落、标题超长截断、空正文/超长正文拒绝、上限边界可用；含代码时升到卡片 JSON 2.0 且元素在 `body` 里、围栏拆成 `code_block` 元素、语言归一化与未知语言回落、多代码块各自成元素、未闭合围栏不吞正文、无代码时保持 1.0、`toCardV1` 降级后代码以围栏 markdown 保留且幂等）与工具（走注入的 reply、模型收到的是构建出的卡片而非原始 JSON、失败以工具结果返回而不抛出、失败不计入"已发送"、发卡成功后宿主不再补纯文本） |
| `npm run image:test` | 图片规则 31 项断言：格式白名单（PNG/JPEG/GIF/WebP 通过，HEIC/SVG/空内容/无类型拒绝）、mime 大小写与参数归一、10 MB 上限边界（正好通过、超一字节拒绝、拒绝信息带具体大小）、批量里一张坏就整批拒收并指出第几张、能力声明识别、扩展名映射与 base64 字节计算 |
| `npm run wechat:test` | 微信 ClawBot 98 项断言：发送体（`msg` 包裹、上下文令牌、消息类型、幂等键、空发送者）；解析（机器人自己的消息与 `@im.bot` 镜像被丢弃、多条 text 拼接、媒体归为不支持并报类型、没有 `context_token` 只忽略不回复、游标只在服务端给新 buf 时推进、消息 id 缺失时不退化成空串且每条 key 互不相同、id 在 `msg_id`/`new_msg_id`/`seq` 上也能认出、无 id 的同一消息两解析同名可去重）；权限（扫码号放行、陌生人拒绝、白名单放行、无主人的旧会话一律拒绝、白名单解析）；机器人 id（消息的 `to_user_id` 从文本与媒体消息里都能取到、不是 `@im.bot` 的收件人不会被当成自己、缺字段时留空、只补空缺不覆盖已记录的值、学到后能落盘读回）；假 iLink 服务端（扫码登录、过期码自动换一张、`bot_type=3`、每次调用都带 `base_info` 与 `X-WECHAT-UIN`、状态轮询是长轮询所以按登录剩余预算等而不会被 15s 超时打断、预算短于轮询下限时立即结束且只取一次码、轮询带 Bearer 与新游标、`-14` 抛 `WechatSessionExpired` 且提示重新登录、网络失败重试而非退出、回复真的走到 `sendmessage` 且每条 `client_id` 不同、typing 票据只取一次）；终端二维码（登录 URL 用低版本符号、三个定位角、时序图案交替、同文本同矩阵、超长增长版本、放不下时拒绝而不是截断、半块渲染行数与字符；PNG data URL 可被 `<img>` 直画、PNG 签名与 1-bit 灰度头、尺寸够扫、四周 4 模块静区、矩阵与编码器逐格一致）；登录文件（缺文件/坏 JSON/无 token 都算未登录、权限 600、snake_case 落盘、登出删文件、序列化往返） |
| `npm run service:test` | 后台服务 37 项断言：pidfile 路径按端口分开、记录格式往返、裸 pid 兼容、垃圾文件不当服务、`steve start` 退出码/后台确实在应答/重复 start 被拒且不动 pidfile、`status` 的三种结果、`steve-reload restart` 换了 pid 且旧进程消失、后台重启按钮（202 → 新 pid → 服务回来）、`stop` 清 pidfile 并真的停掉、重复 stop、过期 pidfile 被视为未运行并被清掉、`steve restart` 的提示、Windows 上 `stopProcess` 走 taskkill 能收掉进程树 |
| `npm run live-config:test` | 模型配置热更新 32 项断言：没有任何配置时服务照样启动（控制台可访问、`configState.source=none` 且带原因）、启动日志明确提示去控制台配、没模型时仍能开会话并受理消息（那一轮以 `run.failed` 结束而不是静默成功、事件里没有内部异常名）、保存供应商 `restartRequired=false` 且未激活时仍是 `none`、激活后变成 `console` 并显示供应商名、`/admin/api/overview` 的 `configState` 不含明文 apiKey 也无 `config` 字段、**同一进程内**下一条消息真的拿到 mock 回复（pid 未变）、切换供应商同样立即生效、删掉激活中的供应商后服务仍在且退回 `none`、折腾一圈后控制台仍可访问 |
| `npm run permission:test` | 权限与审批 24 项断言：默认等级是「工作区内可修改」、控制台给出启动目录与三档等级文案、危险命令清单可读；工作区外写入生成一条待审批（带工具名与路径、审批前文件不存在、这一轮还没结束）、`allow_once` 后文件真的写出来、处理过的审批不再挂着、重复回答返回 404、`deny` 后文件没写出来、保存目录后返回新的 roots 且配置目录内写入不再询问、`readonly` 档不弹审批直接拒绝；`full` 档下 `rm -rf /` 也不弹审批而是直接拒绝，日志里写明原因 |
| `npm run feishu:test` | 飞书机器人 96 项断言：HTTP 模式下 URL 校验 challenge（正确/错误/缺失 token）、消息回调 3 秒内 ACK、chat 映射到确定性 stream、worker 执行后经 `messages/:id/reply` 回复（tenant token 缓存只换一次）、事件落盘、重复 `event_id` 去重、非文本与 app 消息忽略、回调免 Bearer token、加密回调（AES + `X-Lark-Signature`）；卡片回复（`msg_type: interactive`、标题栏颜色、Markdown 原样下发、发卡后不再补纯文本）；图片消息（关掉图片支持时回「这张图没有发给模型」、`LLM_IMAGES=1` 时图片真的进 provider payload 且 mime/字节数与原图一致、`user.message` 事件带 images、纯图片消息补提示文本、HEIC 回具体原因、下载失败有回复、富文本 post 的文字与图片分别抽出并一起送到 provider、取图走 `messages/{id}/resources/{key}` 且只带一个 `type=image`、超过 2 MiB 按 Range 分块取回、服务端忽略 Range 也能取到、key 不可用时只请求一次、大图的 `user.message` 不被截断且日志里存的是 `blob:<sha256>` 引用、后续消息仍能正常处理）；消息格式（结构化回答走 `msg_type: post` 且正文是 `zh_cn/content` 的 md 元素、标题表格粗体原样交给 Feishu、纯文本回答仍走 `text`、超长回答拆成多条且带 `(1/N)`、结尾不被截断、含代码的卡片按 2.0 结构发送且代码是 `code_block` 元素、老租户拒绝 2.0（200621）时自动降级 1.0 重试））；长连接模式下用本地 WebSocket 假服务验证发现端点凭据、ping/pong、service_id、分片事件重组、`{"code":200}` ack 与 `biz_rt`、消息落流与回复、长连接模式下 HTTP 回调 404、断线后重新发现并重连、重连后继续收事件、错误凭证只尝试一次即停止（fatal）且不影响 HTTP 服务、停止后连接关闭；`--no-feishu` 关闭 |
| `npm run admin:test` | 管理后台 148 项断言：`/admin` 页面免 token 而 `/admin/api/*` 需 Bearer token、概览（版本/运行时长/激活供应商）、供应商增删改与一键激活（apiKey 掩码、编辑留空保留原值、`admin.json` 持久化、模型选择弹窗调用 `/v1/models`）、网关读取与写回 `~/.steve/.env`（保留未修改字段、保存后立即回显、清空后回显未配置）、模型选择弹窗与规格展示（`/v1/models` 的 `items` 规格解析、页面结构）、定时任务写 `~/.steve/watch.json` 的 cron 触发器与「立即运行」落到后台 run、日志级别热更新与持久化、配置文件的默认掩码/`reveal=1`/白名单外 400、重启接口返回 202 后以退出码 75 退出、重启后 steve-reload 拉起的新进程被清理且端口重新空闲、系统信息报出实际读取的 `admin.json` 路径（配置搬家用）、页面不重复序列化请求体（`api()` 自己 stringify，传字符串会让每个 POST 报 `body must be a JSON object`）、没有 `.env` 时仅凭控制台里激活的供应商也能启动、微信 ClawBot（三种登录状态、从不回传 token、两步扫码：取码立即返回图片 + 轮询状态 + 取消释放锁、重复发起 409、二维码是服务端编码的 PNG data URL） |
| `npm run triggers:test` | 触发器与后台审批 46 项断言：predicate 匹配与不匹配、`trigger.fired` + `[watch:name]` 前缀消息与 causeId、watch.armed、去重窗口/每分钟上限/因果深度三道防线（含 `watch.dedupe` 原因）、cron 假时钟到点触发与 stop() 清 timer、睡过槽位不补跑、`~/.steve/watch.json` 合法条目登记与坏条目跳过；fs 真实文件变化与 debounce 合并、stop() 关闭 watcher；webhook 签名校验/拒绝/开放路径/未注册路径；后台审批挂起、allow_once 放行、deny 拒绝、超时按拒绝 |
| `npm run projections:test` | 事件投影 42 项断言：full/internal/audit 恒等透传（ACP 行为不变）、user 档隐藏 thinking/工具参数/工具输出并保留标题与摘要、`turn_end`/`run.failed` 去掉 provider 原文、`run.turn.settled` 不外发、审批事件收窄、`oneLine`/`truncateText` 边界 |
| `npm run environments:test` | 环境快照 25 项断言：JSON 往返与 `structuredClone` 无损、快照里没有函数/运行时对象、roots 去重与顺序、tools 排序去重与权限/kind 透传、plugins 排序去重、投影与 workspace 的深拷贝隔离、CLI 与 ACP 两入口同策略产出相同快照 |
| `npm run workers:test` | 运行执行器 53 项断言：submit 立即返回但输入与 `run.started` 已落盘、事件顺序与 seq 连续、一次性 Agent 从日志重建上下文、`wait(runId)` 等终态、重试失败不进 transcript、取消（`run.cancel_requested` -> `run.cancelled`，不重试）、serial 顶掉 / queue 排队、后台 run 的审批闸门（未配 approvals 拒绝执行、allow 放行、deny 拒绝、timeout 取消）、工具目录可随 MCP 后接动态增长、非法 stream id 被拒 |
| `npm run prompt:test` | 系统提示词 27 项断言：四层顺序（身份→角色设定→场景→环境）、空串等同缺省且不改变提示词、`LLM_SYSTEM_PROMPT` 只换身份正文而场景层仍在、四个场景各不相同、`worker` 场景明说无人值守/审批会被拒/不做不可逆操作/用最终回复说明卡点，并断言提示词里不出现任何渲染相关的说法 |
| `npm run prompt:test`（热更新） | `scripts/prompt-hot-test.mjs` 10 项断言：运行中的 runtime 改了 `admin.json` 的 `persona` 后，下一 turn 的提示词带上新角色、再改会替换而不是叠加、身份与场景层仍在、清空后该层消失、显式 `systemPrompt` 不被覆盖 |
| `npm run web:test` | 联网工具 85 项断言：SSRF（回环/内网/元数据地址拒绝、DNS 重绑定、重定向到内网、curl 风格简写被拒）、抓取（HTML→markdown、纯文本、charset、二进制拒绝、404、字符截断、同源重定向、跨域重定向拒绝、重定向环、超时、`allowPrivateHosts` 开关前后对照）、搜索（四家 provider 的请求与解析、DuckDuckGo 重定向解包、`maxResults` 上限、无 key 时只剩 `web_fetch`）、**工具失败一律抛错**（HTTP 错误、内网地址、空参数、调用方中止）与控制台设置面（`ctx.admin.provide("search")`） |
| `npm run headers:test` | 服务商请求头 34 项断言：模板展开与 `${sessionId}` 别名、未知占位符/非法头名/换行被拒、按 host 匹配（`hosts` 与 Base URL 自身）、会话头「自动优先手填兜底」、已有头不被覆盖、控制台往返（`admin.json` 落盘、坏条目只丢请求头不丢供应商）、`.env` 供应商与"没配会话头的 OpenCode 供应商"都不多发一个头，以及真实 stream 打到本地 mock 网关时头的落点 |
| `npm run config:test` | 凭据来源 10 项：`.steve/.env` 查找链（安装目录 / `~/.steve` / `$PWD`）、真实环境变量优先、**裸 `.env` 被忽略**、引号与注释处理 |
| `npm run compaction:test` | 上下文压缩 58 项断言：估算（中英文按不同字节率、图片按固定开销、工具结果计入）、阈值（`compact` 剩余预算低于 20% 才触发、`trim` 更早触发）、切点（保留最近 N 个 user turn、不切开工具调用对、超长单条降级为截断）、摘要（走同一个 streamFn、结构化提示、失败时退回截断而不是丢上下文）、落盘（`context.compacted` 事件、续跑时用摘要替代原历史）、与 worker 后台 run 的配合 |
| `npm run arch:test` | 架构契约与发布卫生 25 项：依赖方向、pi 只在 model/kernel/contract、协议层不认识工具名、能力只能被它的插件引用、入口不实现插件命令、唯一装配点、依赖白名单、`bin` 与 `files` 完整、版本号只有 `package.json` 一处且 `steve --version` 打印它、`.env` 与 `.steve/` 不入库、内网信息不泄露 |
| `npm run verify` | 一键回归：上面全部 + 类型检查 + 构建 + UI 同步 + 浏览器端到端（`-- --fast` 跳过浏览器） |
| `npm run mcp:test` | MCP 与会话管理 42 项断言：stdio 连接与工具映射（文本/schema/错误/图片）、坏 server 隔离、非 stdio 传输的明确拒绝、ACP 端到端（工具进表、模型调用、权限确认）、`session/list` 过滤与 `session/delete` 幂等 |

```bash
npm run acp:probe    -- --url http://127.0.0.1:8890/acp "run ls"
npm run acp:ui-test  -- --url http://127.0.0.1:8890/                        # 离线 mock：17 项断言
npm run acp:ui-test  -- --url file://$PWD/test-acp-jsonrpc.html             # 直接开本地文件（需 --cors "*"）
npm run acp:ui-test  -- --url http://127.0.0.1:8890/ --smoke "用一句话介绍你自己"   # 真实网关：只验证一轮往返
```

### 协议 <-> pi 的映射

| ACP | pi |
| --- | --- |
| `session/new` | 新建一个 `Agent`（经 `createKernelAgent`；systemPrompt 里带上 cwd / workspace roots，工具 = 本地工具 + 客户端能力允许的工具） |
| `session/prompt` | `agent.prompt(text, images)`，返回 `stopReason` + 累计 usage |
| `agent_message_chunk` / `agent_thought_chunk` | `message_update` 的 `text_delta` / `thinking_delta` |
| `tool_call` / `tool_call_update` | `tool_execution_start` / `tool_execution_end`（含 kind、locations、终端内嵌内容） |
| `session/request_permission` | 功能层的权限闸门（内部就是 pi 的 `beforeToolCall`）：拒绝时返回 `{ block: true }`，变成 `isError` 的工具结果回灌给模型 |
| 失败重试 | 功能层 `prompt()` 里的回滚重试：只有 429/5xx 这类**未跑工具**的失败才重试，客户端只看到最后成功那一轮 |
| `session/cancel` | `agent.abort()`；本轮 `stopReason=cancelled` |
| `usage_update` | 每轮 assistant 的 `usage`（used = 本轮上下文 tokens，size = `contextWindow`） |
| `fs/read_text_file` `fs/write_text_file` `terminal/*` | 反向调用：pi 的工具通过 ACP 请求客户端的文件系统/终端 |

几个刻意设计：

- **客户端能力决定工具集**：`initialize` 里客户端没声明 `fs` / `terminal` 能力，对应的 `read_file` / `run_command` 就不会注册，模型看不到也用不了。
- **权限交给客户端**：`write_file` / `run_command` 默认走 `session/request_permission`（`--permissions allow` 可关闭），UI 上是标准的 ACP 授权弹窗。「总是允许」只记在当前 session 的闸门里，不会串到别的会话。
- **重试与协议无关**：429/5xx 的回滚重试在功能层，所以 ACP 客户端里也能吃到（客户端看不到失败轮）；取消不会被重试。
- **每条连接独立**：HTTP/WS 传输下每个连接有自己的 `AgentApp` 和 session 表，session 之间不串上下文。
- **stdout 只走协议**：stdio 模式下所有日志都写到 stderr，`--quiet` 可只留错误。
- **斜杠命令**：`session/new` 之后 agent 会发 `available_commands_update`，把 `/help` `/tools` `/model` `/stats` `/mcp` `/new` 与插件命令一起播报；这些命令由会话本地执行，不消耗模型调用。
- **会话持久化**：每个 session 的真相是**可追加事件日志**（`~/.steve/streams/<id>/*.jsonl`，每行一个事件、`seq` 单调递增、8 MiB 轮转、fsync 落盘）；`<session-dir>/<id>.json`（默认 `~/.steve/sessions`，`--session-dir` 可改，`--no-sessions` 关闭）在过渡期继续写，作为旧读路径的兼容产物，读侧优先用日志折叠、没有日志时回退读 json。**CLI 与 ACP 共用同一个 store**（`features/session-store.ts` 的 `sessionRecord()` 是唯一的记录装配处），所以终端里也能续聊。客户端 `session/load` 时 agent 回放历史（`user_message_chunk` / `agent_message_chunk` / `agent_thought_chunk` / `tool_call*`）并把该 session 重新挂上，客户端重启后可以接着聊。initialize 里的 `loadSession` 能力就取决于有没有开持久化。
- **会话管理**：`session/list`（可按 `cwd` 过滤，返回 `sessionId`/`cwd`/`updatedAt`）与 `session/delete`（先 dispose 活会话——顺带 abort 并关掉它的 MCP 子进程——再删文件）。两者都在 initialize 的 `sessionCapabilities` 里声明。
- **MCP 透传**：来源有两个 —— ACP 客户端在 `session/new` / `session/load` 传的 `mcpServers`，以及插件用 `registerMcpServer()` 声明的（**这是 CLI 侧唯一入口**，终端里没有客户端可传）。两者都连（**stdio 传输**，零依赖实现），工具以 `mcp__<server>__<tool>` 命名进工具表；`/mcp` 会列出每个 server 的来源（`plugin` / `client`）、传输、命令行与工具，连不上的把原因也列出来，MCP 的 `inputSchema` 直接当参数 schema 用；`isError` 结果变成工具错误，图片结果摘要成文本。坏 server 只记日志跳过，不影响会话；**MCP 工具一律先问权限**（它们能做的事和 server 一样多）。`http`/`sse`/`acp` 传输目前明确报「不支持」而不是静默忽略。

## 常驻服务：`steve-serve`（HTTP/SSE + Watch）

`npm run build && npm run serve`（或 `steve-serve`）起一个长驻进程：事件日志、运行执行器、watch 触发器与 HTTP/SSE 接口都在一个进程里，任何前端只要能发 HTTP 就能用，不要求编辑器或 ACP 客户端。

```bash
steve-serve --port 8892 --token "$STEVE_TOKEN"   # 非回环地址必须给 token
steve-serve --no-watch                            # 不加载 ~/.steve/watch.json
steve-serve --audience full                       # SSE 给完整事件（默认 user 只给摘要）
steve-serve --no-admin                            # 不挂管理后台 /admin
steve-serve --log-level debug --log-dir ~/.steve/logs      # 日志级别与目录（后台里也能改；按小时切分）
steve-serve --feishu-mode ws                      # 飞书事件传输：ws（默认长连接）/ http（回调）/ off
steve-serve --no-wechat                           # 不接微信（默认在 ~/.steve/wechat.json 存在时启用）
```

接口：`GET /health`、`GET/POST /streams`、`GET /streams/:id/events?from=N`（SSE，先回放历史再推增量）、`POST /streams/:id/messages`（立即返回 `runId`）、`POST /streams/:id/cancel`、`POST /streams/:id/approvals`、`POST /hooks/:name`（watch webhook），以及可选的 `POST /feishu/events`（飞书 HTTP 回调；长连接模式不注册）。SSE 默认按 **user 投影**，隐藏思考与原始工具参数/输出，并带 `X-Accel-Buffering: no` 以便反代；token 走 `Authorization: Bearer`。

管理后台在 `GET /admin`：一个内嵌的单文件页面（无前端构建、无新依赖），覆盖**概览**（版本/运行时长/当前模型来源/网关状态）、**模型供应商**（增删改 + 一键激活，**保存和切换都在下一条消息生效，不需要重启**）、**网关**（飞书 `FEISHU_*`，其余留架子）、**定时任务**（写 `~/.steve/watch.json` 的 cron 触发器，可立即运行一次）、**系统**（日志级别热更新、日志文件、原始配置文件查看/掩码、重启服务）以及日/夜间主题。接口在 `/admin/api/*`，与其它接口共用 Bearer token（页面本身免 token）。**重启按钮**先回 202 再动手，具体谁去拉起新进程见下一节的「重启」；页面随后每秒轮询 `/admin/api/system`，服务回来了就提示「服务已重启」（60 秒没回来会提示用 `steve status` 去终端确认）。详见 [`doc/admin.md`](doc/admin.md)。

watch 触发命中后，引擎追加 `trigger.fired` 与 `[watch:<name>] …` 开头的输入，常驻进程把它交给 worker 以 `background` 模式执行；后台 run 遇到需要审批的工具会挂起为 `approval.pending`，由 `POST /streams/:id/approvals` 放行，默认 10 分钟超时按拒绝处理。详见 [doc/serve.md](./doc/serve.md)。

**飞书机器人**（可选）：配置 `FEISHU_APP_ID` / `FEISHU_APP_SECRET` 后，`steve-serve` 默认用**长连接**（WebSocket）主动连飞书接收事件——不需要公网地址、回调 URL 或 Verification Token；把飞书开放平台的事件订阅方式设为「长连接」即可。也可用 `--feishu-mode http`（或 `FEISHU_MODE=http`）切回旧的回调模式（此时需要 `FEISHU_VERIFICATION_TOKEN`，可选 `FEISHU_ENCRYPT_KEY`），进程会挂上 `POST /feishu/events`。两种方式都把飞书私聊/群聊消息映射到一条事件流并跑 worker，回答通过 Open API 回复到原消息线程（需要时 agent 可用 `send_feishu_card` 发结构化卡片）；一个 chat 固定一条流，按 `event_id` 去重，`--no-feishu` 可关闭。设置步骤见 [doc/serve.md](./doc/serve.md#飞书机器人)。

**微信 ClawBot**（可选）：先扫码登录一次——终端里跑 `steve-wechat` 扫终端里的二维码，或者在管理后台「网关 → 微信 ClawBot → 扫码登录」扫网页里的弹窗二维码，两种方式写的是同一个 `~/.steve/wechat.json`（权限 600）；之后每次 `steve-serve` 启动都会自动接上，收微信私聊消息并回复纯文本回答，`--no-wechat` 可关闭。**agent 有 shell 权限，所以默认只回答扫码的那个号**——别人给这个机器人发消息只会收到一句「只服务主人」；真要放开就在 `STEVE_WECHAT_ALLOW` 里列白名单。第一版只处理文字：图片、语音、文件会回一句「暂时只能处理文字消息」，不会静默吞掉。详见 [doc/serve.md](./doc/serve.md#微信clawbot)。

## 后台服务：`steve start` / `stop` / `steve-reload`

`steve-serve` 跑在你当前那个终端里，关掉窗口服务就没了。想让它常驻，用 `steve start`——它把一个服务放进后台、写下 pidfile，之后 `stop` / 重启都认这一个名字：

```bash
steve start --port 8892                    # 后台启动；关掉终端也继续跑
steve status                               # 还活着吗、pid 多少、控制台在哪
steve stop                                 # 停掉（POSIX 发 SIGTERM 走优雅退出；Windows 用 taskkill /T）
steve-reload restart                       # 重启：先停后启，命令本身马上返回
steve start --cwd ~/work/steve --foreground   # 不脱离终端，等同直接跑 steve-serve
```

`--port` / `--host` / `--cwd` 之外的参数原样交给 `steve-serve`（`--no-feishu`、`--token`、`--access` 都能用）。三个命令的退出码：`0` 成功，`3` 状态不符（已经在跑 / 根本不在跑），`1` 出错。

**文件**：`~/.steve/run/steve-<port>.pid`（pidfile，按端口分开，所以 8892 和 9000 互不干扰；首行是 `#steve-serve {json}` 记录，次行是裸 pid，`cat` 就能看），启动初期的输出在 `~/.steve/run/steve-<port>.startup.log`（服务起来失败时 `steve start` 会把它的尾巴打给你），日常日志照旧在 `~/.steve/logs/`。

**重启**（三个平台同一套语义，不需要自己写 supervisor）：

| 服务是多少起的 | 后台按钮做什么 |
| --- | --- |
| `steve start`（自带看管） | 服务以退出码 **75** 退出，父进程 300ms 后重新拉起它——同一个 supervisor 进程，新 pid |
| `steve-serve --supervised` | 同上（自己套一层看管，方便在 systemd/launchd 里再包） |
| 终端里直接 `steve-serve` | 派生一个脱离终端的 `steve-reload restart`：读 pidfile → 停旧进程 → 拉起新进程写新 pidfile。请求方本身就是被替换的进程，所以这件事必须由别人做 |

Windows 没有 systemd，也**没有 `SIGTERM` 可发**，所以这块是按平台语义分支的：停进程走 `taskkill /PID <pid> /T /F`（连 MCP server 这类子进程一起收），启动用 `detached: true` + `windowsHide: true` 得到"没有控制台、和 shell 不共命运"的后台进程。实现都在 `src/features/service-runtime.ts`（pidfile 协议与停进程）、`src/entries/service.ts`（start/stop/status）、`src/entries/supervisor.ts`（看管循环与 reload）、`src/entries/reload.ts`（`steve-reload` 入口）。

## 约定与规范

> 下面这些不是口头承诺：**架构契约与发布卫生由 `npm run arch:test` 机检，全套回归由 `npm run verify` 一键跑**（改坏了必须变红——检查脚本本身也反向验证过：故意在协议层 import 一次 pi、或让功能层反向依赖入口层，都会报错）。
> 新增能力时，本节与 README 里对应的表格要跟着一起改。

### 1. 分层契约

五层依赖**只向下**（`model` → `kernel` → `features` → `protocols` → `entries`，层号见上文「分层」），同层内可以互相引用。

| 规则 | 为什么 | 检查 |
| --- | --- | --- |
| 只允许上层 import 下层，禁止反向 | 反向依赖意味着内核/功能层知道协议，换个协议就得改内核 | `arch:test` |
| 横向边只有两条：`features/{runtime,worker,agent-assembly}.ts → extensions/*`（必须 `import type`）、`extensions/* → features/{contract,events,tool-annotations,settings,trigger,environment}.ts`（或它自己的能力实现，如 `local-tools.ts`；反过来 `features/* → extensions/settings.ts` 只允许 `import type`） | 插件宿主必须能被功能层调用；插件只能用「契约文件」里的词汇，不能碰运行时实现 | `arch:test` |
| `protocols/` 与 `entries/` 零 `@earendil-works/*` | 协议层与入口层不认识 pi；换掉 pi 时这两层不用动 | `arch:test` |
| `@agentclientprotocol/sdk` 只出现在 `protocols/` | ACP 只是「一种」协议实现，不能渗进功能层 | `arch:test` |
| `new Agent({ ... })` 只允许出现在 `kernel/agent.ts` | 「接 pi 的位置」只有一处，CLI 与 ACP 客户端行为天然一致 | `arch:test` |
| `src/types.ts` 零依赖 | 它是跨层共享类型，不能变成隐性依赖源 | `arch:test` |
| 协议层拿工具/类型只走 `features/contract.ts` | 类型也走契约，别各自 `import` pi | 约定 |
| **pi 只出现在 `model/`、`kernel/`、`features/contract.ts`** | 换掉 pi 时改动面就这三处 | `arch:test` |
| **协议层不认识具体工具名**（只有 `protocols/acp/tools.ts` 定义客户端工具） | 工具名与参数形状属于工具自己的声明，协议层不该有分支 | `arch:test` |
| **能力实现只能被它的插件引用**（如 `features/local-tools.ts` 只被 `extensions/builtin/local-tools.ts` 用；一个能力拆成多个模块时，模块之间可以互引，如 `web-tools.ts` / `search-providers.ts` / `search-config.ts` / `html-to-markdown.ts`） | 否则"能力都走插件"就是假的：入口又会知道它的参数 | `arch:test` |
| **入口不实现插件命令**（`entries/` 里不得出现 `case "/new"` 之类） | 两份实现必然漂移（CLI 的 `/help` 文本就曾漏掉 `/mcp`） | `arch:test` |

四条对应的「实现约定」：

- **契约文件**：`features/contract.ts`（TypeBox / `AgentTool`）、`features/events.ts`（事件词表）、`features/tool-annotations.ts`（工具声明）、`extensions/api.ts`（插件契约）、`extensions/settings.ts`（插件交给控制台的设置面）——它们是层与层之间唯一的词汇表。personal agent 阶段新增 `features/trigger.ts`（触发器 spec）与 `features/environment.ts`（环境快照）两个纯类型 + 纯函数契约：插件要注册触发器、要读环境，但不能拿到功能层的运行时装配。
- **事件词表是唯一的对外语言**：协议层与入口层只说 `features/events.ts` 里那套事件，不吐 pi 的原始事件，也不吐 ACP 专属事件。
- **内核是唯一的装配点**：`createKernelAgent()` 负责 systemPrompt、工具表、hooks 组合（含内置失败轮过滤 + 插件 `transformContext` 的顺序）。
- **错误编码进流**：`StreamFn` 不 throw，见下文第 5 节。

动手前的自检（新增东西时先问这三个问题）：

1. **这属于哪一层？** 能力 → 功能层或插件；协议 → `protocols/`；模型接入 → `model/`。
2. **能不能做成插件？** 只有引导（`kernel/`、`model/`、`extensions/host.ts`）、边界（权限闸门、路径收敛、截断）、协议（`protocols/`、`entries/`）三件事进核心，其余都走插件。
3. **加协议要不要动内核？** 不用：新协议在 `protocols/` 下加目录，新模型协议在 `model/` 里加分支（`streamFn` 按 `model.api` 路由）。

### 2. 插件化判据（要不要做成插件）

"是不是能力"**不是**判据 —— 否则会把权限闸门、会话存储也搬出去。真正决定的是三个问题：

| 问题 | 偏向插件 | 偏向核心 |
| --- | --- | --- |
| ① **有变体预期吗**（多实现、按用户/组织/场景变化） | 会：只读版、编辑器版、组织内部工具集、ripgrep 版 `grep` | 只有唯一实现，看不到变体 |
| ② **装配代码重复吗**（每个前端都要知道它的参数） | 重复：CLI 与 ACP 各装配一遍 | 一处装配、参数固定 |
| ③ **它在边界上吗**（判断者 / 引导 / 协议专属） | 是**能力**（被执行、被拦截的那一侧） | 是边界本身、引导、或协议映射 |

①② 是插件化的**真正收益**：装配代码从每个前端消失 + 走同一套契约（声明式权限/呈现/预览、一条注册路径、一套测试）。"用户能删掉它"通常不是理由。

**三种东西（Tier）**，混在一起谈"万物皆插件"必然得出错误结论：

| Tier | 是什么 | 加载语义 |
| --- | --- | --- |
| 0 核心 | 引导（`model/`、`kernel/`、`extensions/host.ts`）、边界（权限闸门、路径收敛、截断）、协议（`protocols/`、`entries/`） | 编译进去，不可关 |
| 1 内置插件 | 默认能力：会话命令、演示工具、`~/.steve/mcp.json` 读取、本地工具、`~/.steve/watch.json` 触发器 | **必装、失败要响**（不像用户插件那样静默跳过）；可拆卸只是为了测试与替换 |
| 2 发现插件 | 用户插件、组织工具集、MCP server | 失败隔离：记日志并跳过 |

**同名工具**：默认**拒绝**（记日志，先注册者保留）；要替换必须显式 `registerTool({ name, override: true })`。客户端能力插件先加载、本地插件只补空缺 —— 这条规则取代过去写在 `acp/session.ts` 里的"客户端优先"。（`override` 尚未实现，见文末「接下来」。）

**反向判据（这些情况留核心）**：既没有变体预期、装配又不重复、还不在边界上 —— 做成插件只是多一层间接。纯函数库（如 `features/change-preview.ts`）就是这一类。

**API 增长红线**：如果为了搬一个能力，需要公开越来越多的核心配置字段，说明方向错了 —— 停下来重新设计，而不是继续加字段。

### 3. 命名与目录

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

代码风格（仓库没有 lint/format 配置，全靠约定）：**tab 缩进、双引号、语句带分号、`import type` 优先**、ESM 相对导入带 `.js` 后缀（NodeNext）、注释与标识符**英文**、README 与提交信息**中文**。

单文件超过约 300 行就考虑拆（`features/local-tools.ts` 568 行、`features/entries` 里的页面装配是已知的上限；再往里加能力先拆文件）。拆分时**保持对外 API 不变**：`web-tools.ts` 拆出 `search-providers.ts`（厂商适配）、`search-config.ts`（控制台配置）、`html-to-markdown.ts`（页面转换）后，仍在顶部 re-export，插件与测试的 `import` 一行没改。

### 4. 依赖纪律

- 运行时依赖白名单：`@earendil-works/pi-agent-core`、`@earendil-works/pi-ai`、`@agentclientprotocol/sdk`（`arch:test` 会查）。
- `ws` 只能出现在 `optionalDependencies`，且**缺失时必须降级**（WebSocket 传输不可用，HTTP 照常）。
- **不依赖 `pi-coding-agent`**：它会把依赖树从 10.5M 拉到 434M，而且内置工具与扩展宿主都在里面——本项目要自己写这两块。
- 新增运行时依赖要先回答「标准库为什么不够」；`devDependencies` 只放 `tsx` / `typescript` / `@types/node`。

### 5. 错误处理

| 场景 | 约定 |
| --- | --- |
| `StreamFn` | **永不 throw**：错误编码进流（`errorStream()`），否则 Agent 循环会炸 |
| 插件加载失败 | 记录并跳过，不影响其它插件；钩子抛错只写日志，**不中断本轮** |
| 会话持久化失败 | 吞掉 + 日志：丢历史不能影响对话本身 |
| MCP server 起不来 | 记日志跳过，工具不进表；非 stdio 传输明确报「不支持」而不是静默忽略 |
| 权限被拒 | 闸门返回 `{ block: true }` → 变成 `isError` 的工具结果回灌给模型，让模型自己换招 |
| 取消（aborted） | 不是错误：不重试、不报错，`stopReason = cancelled` |
| 日志 | stdio 模式下只写 stderr，**stdout 只走协议**；`--quiet` 只留错误 |

### 6. 工具与安全

- 每个工具自己声明 `permission` / `metadata` / `describe`（`features/tool-annotations.ts`），**核心工具与插件工具共用同一套**；协议层与权限闸门「先问工具，再兜底」，不再维护工具名硬编码表。
- 工具 `execute` 成功时返回 `content`（回灌给模型）+ `details`（给 UI / 日志）；**失败一律 `throw`**——运行时把抛出的错误变成 `isError` 的工具结果，而返回的结果永远读作成功，所以把错误编码进 `content` 会被当成成功（`web-tools` 的失败路径就是这么修过来的：取消、超时、HTTP 状态、内网地址都是抛出的）。
- `permission: "auto"` 只给**只读且无副作用**的工具（如 `web_search` / `web_fetch`）：查资料不改本机任何东西，每次都弹窗只会让模型不敢查。反过来，只要工具有副作用，就必须声明 `permission: "ask"` 并实现 `describe`；`web_fetch` 仍然自己做 SSRF 与大小限制，`auto` 不等于无约束。
- **安全边界在核心，插件只能加约束**：路径收敛（软链解析 + 大小写按平台）、隐藏项跳过、读文件与命令输出截断、命令超时——这些不可被插件放宽。
- 审批要给出**将要发生什么**：`describe` 返回 diff 预览，CLI 打彩色 diff，ACP 塞进 `session/request_permission` 的 `toolCall.content`。
- MCP 工具一律先问权限（它们能做的事和 server 一样多）。
- 审批之外还有一层**不需要人类同意的拒绝**：毁灭性系统命令（删根、格式化、写裸设备、关机…）在任何权限等级下都被拒绝，包括「完全权限」和 `--permissions allow`。判据集中在 `features/access-policy.ts` 的 `DESTRUCTIVE_RULES`，控制台展示的就是它执行的那份清单，见「权限与审批」一节。

### 7. 测试

- **一个能力 = 一个测试脚本**：`scripts/<能力>-test.mjs` + npm script，用 `check(name, ok, detail)` 输出 `✓/✗` 与结尾的 `N/N checks passed`（`npm run verify` 就靠这一行汇总）。
- **离线优先**：所有测试都打到 `scripts/mock-server.mjs`，不联网、不烧真实额度（`verify` 启动 ACP server 时会用 mock 环境变量覆盖 `.env`）。
- **端到端优先**：真浏览器（headless Chrome + CDP）、真子进程、真 HTTP/SSE、真 ACP 客户端；尽量不做「纯 mock 的单测」。
- **自起自停**：脚本自己 spawn mock / ACP server，收尾 `SIGTERM`；端口从环境变量取（见下表），不抢端口。
- **隔离本机配置**：测试用临时 `HOME`，所以 `~/.steve/`（全局插件、`mcp.json`、`.env`）不会影响断言——你自己的插件不该让回归变红。
- **断言要能失败**：写完后故意改坏一次，确认变红（`arch:test` 就是这么验的）。

| 脚本 | mock 端口 | ACP 端口 |
| --- | --- | --- |
| `npm run mock`（默认） | 8899 | — |
| `npm run verify`（起服务给浏览器测试用） | 8899 | 8890 |
| `npm run tools:test` | 8897 | 8894 |
| `npm run plugins:test` | 8898 | 8893 |
| `npm run mcp:test` | 8894 | 8892 |
| `npm run sessions:test` | 8896 | 8895 |
| `npm run streams:test` | — | — |
| `npm run folds:test` | 8898 | — |
| `npm run triggers:test` | — | — |
| `npm run serve:test` | 8903 | 8911 / 8912 |
| `npm run service:test` | 8907 | 8917 |
| `npm run live-config:test` | 8962（mock） | 8961（serve） |
| `npm run permission:test` | 8972（mock） | 8971、8973（两个 serve，分别测 workspace 与 full） |
| `npm run feishu:test` | 8943 | 8941（伪飞书 API）/ 8942、8944、8945、8947、8949（serve）/ 8946（假 WebSocket） |
| `npm run admin:test` | 8951 | 8952（serve）、8953（伪 models API） |
| `npm run projections:test` | — | — |
| `npm run environments:test` | — | — |
| `npm run workers:test` | — | — |
| `npm run web:test` | — | — |
| `npm run compaction:test` | — | — |

### 8. 提交与发布

- 提交信息**中文**、结构化（标题 + 新增 / 改动 / 测试 / 回归分段），**一个提交一个主题**。
- 提交要跳过用户全局的 lefthook：`LEFTHOOK=0 git commit ...`。
- push 必须绕开全局代理（对 `github.com:443` 会 `SSL_ERROR_SYSCALL`）：`git -c http.proxy= -c https.proxy= push origin feat/personal-agent`。
- **发布只由合入 `main` 触发**：`.github/workflows/release.yml` 监听 `push: branches: [main]`，
  版本号是新的就发布、还是旧的只验证。所以"要不要发"体现在「`package.json` 的 version 变没变」上，
  而不是「有没有人记得跑 npm publish」。
- **历史改写只在明确 lease 下**：`--force-with-lease=main:<sha>`，绝不 blind force。
- **发布卫生**（`arch:test` 会查）：`.env` 与整个 `.steve/`（仓库内的本地残留）永不入库，只提交 `.env.example`；运行时状态统一写在 `~/.steve/`，天然在仓库外；公开文件里不出现内网域名、key 片段、真实模型 id——文档里的网关一律写成 `https://your-gateway.example.com`。

### 9. 文档

- **新能力 = 代码 + README 对应表格 + 测试脚本**，三件套缺一不算完成。
- README 中文、代码注释英文；涉及环境变量的命令同时给 POSIX 与 PowerShell 写法。

### 决策记录（为什么是这样）

| 决策 | 原因 | 代价 |
| --- | --- | --- |
| 不依赖 `pi-coding-agent` | 依赖树 10.5M → 434M，且内置工具 / 扩展宿主都在里面 | 本地工具、插件宿主都得自己写 |
| 自己写插件宿主（pi 风格，**不是** pi 扩展兼容层） | pi 的扩展由 `pi-coding-agent` 的 runner 加载；`pi-agent-core` 只暴露 `transformContext` / `beforeToolCall` / `afterToolCall` / `streamFn` 等接缝 | 现成的 pi 扩展文件不能直接用 |
| 插件优先，而非插件唯一 | 一切**能力**走插件；引导、边界、协议三件事留在核心 | 需要不断用 dogfooding 检验 API 是否够用 |
| MCP 实现留在核心、由插件声明 | 子进程生命周期必须被保证（会话结束要关干净） | 插件只能声明，不能自己实现传输 |
| 会话持久化留在核心 | 「存哪里 / 存不存」是引导决策，丢历史不可接受 | 插件无法替换存储实现 |
| 工具声明化（permission / metadata / describe） | 协议层不该认识具体工具名；MCP 与插件工具也需要审批预览 | 多一层注册表；工具不声明就没有好看的工具卡片 |
| 重试放功能层 | 协议无关，ACP 客户端与终端行为一致；取消不重试 | 功能层要处理回滚与上下文净化 |
| 路径收敛放核心 | 这是安全边界，插件只能加约束不能放宽 | 工具无法自行定义「越界」 |
| `--allow-local-tools` 默认关 | 客户端里的 agent 不该悄悄绕过客户端沙箱改本机文件 | 客户端没有 fs/terminal 能力时需要显式开启 |
| 本地工具是 **Tier 1 内置插件** | 判据 ①②：变体真实存在（只读/编辑器/组织版），且两个入口各装配一遍 | 默认能力依赖插件加载 → 内置插件失败要响，并有 `builtins: false` 的测试兜住 |
| 同名工具默认拒绝、替换要显式 `override` | 插件化后客户端工具与本地工具同名，必须有明确语义，不能靠加载顺序 | 想替换的插件要显式声明（待实现） |
| 纯函数库不做插件 | 没有变体、装配不重复、不在边界上 → 插件化只增加间接层 | 调用方直接 import |
| CLI 也持久化会话（与 ACP 同一 store 与文件格式） | 能力不对称会让"终端里聊完就没了"显得像 bug；共用一个 store 后两端行为一致 | CLI 多三个 flag；`/new` 之后也要落盘（否则续期会把刚丢弃的历史接回来） |
| CLI **显式续期**（`--resume <id>`），不自动接上次上下文 | 自动续聊不可预期：想开一个干净会话还得先删文件，而且"为什么模型记得上次的事"很难解释。ACP 那边由客户端管理会话，终端这边把选择权交给用户 | 每次运行多一个 id 要记（退出时打印，可复制） |
| 凭据与全部本地状态只认 `~/.steve/`（不再兼容裸 `.env`、也不再读 `<cwd>/.steve`） | 一份全局状态最容易解释：换目录启动看到的是同一份配置；旧写法留着只是被忽略，不会造成"为什么这个 key 不生效"的困惑 | 已有 `<cwd>/.steve/.env` 的人要搬一次到 `~/.steve/.env`（错误信息会指路）；想隔离用 `STEVE_HOME` |
| 前端只**发布策略**，不装配能力 | 装配代码重复就是插件化的信号：`features/session-policy.ts`（策略形状 + 模型信息）与 `extensions/discovery.ts`（插件路径/发现开关）都是"一份实现、两个前端调用" | 前端多一层间接调用（换来单一真相） |
| 工具失败只走 `throw`，不把错误编码进 `content` | pi 把抛出的错误变成 `isError` 结果，而返回的结果永远读作成功——两者混用会让"查失败了"看起来像"查到了" | 工具里每个失败分支都得显式抛；`web_search` / `web_fetch` 为此统一加了一层 `run()` |
| 只读工具声明 `permission: "auto"` | 查资料不改本机任何东西；每次弹窗会训练模型不去查证。边界不因此放松：SSRF、大小、超时都在能力内部 | 需要判断"这个工具有没有副作用"，判错就得改声明 |
| 插件把「控制台设置面」交出来，入口不 import 能力 | 入口要渲染搜索配置，但一旦 `import` 能力实现，"能力都走插件"就成了假的（`arch:test` 也查得出来） | 多一层 `ctx.admin.provide(id, surface)`；控制台按 id 取 |
| 一个能力拆多个文件时，能力内部互引是被允许的 | 1365 行的 `web-tools.ts` 明显违反规模口径；拆开后单一职责，但仍只有它的插件能进来 | `arch:test` 的允许名单要随拆分维护（`CAPABILITY_IMPORTERS` 的 `internal`） |
| 插件命令只有一个实现（在插件里） | CLI 曾同时实现 `/new`、`/help`，导致插件的同名命令在终端里永远不生效、`/help` 两端不一致且会过期 | CLI 的 `/help` 走插件；host 级只留 `/exit` `/quit` `/plugins` |

## 换个模型 / 加个工具

- 换模型：改 `.env` 即可。换协议时只需要 `LLM_API`（或让 baseUrl 自动判定），`Agent` 侧代码一行都不用动。
- 加工具：**推荐写插件**（`registerTool`，见上文「拓展」），这样两端同时生效、还能声明权限与呈现。核心内目前还剩两处工具：本地工具 `src/features/local-tools.ts`（按「接下来」第 1、2 项搬成 Tier 1 插件）与依赖客户端能力的 `src/protocols/acp/tools.ts`（协议专属，留协议层）；`execute` 里返回 `content`（回灌给模型）+ `details`（给 UI/日志）。演示工具就是内置插件（`src/extensions/builtin/demo-tools.ts`）。
- 改内核装配（streamFn / 上下文净化 / thinking 等级 / hooks）：只动 `src/kernel/agent.ts` 一处，CLI 与 ACP 同时生效。
- 加能力而不改代码：写个插件（见上文「拓展」），`STEVE_EXTENSIONS=...` 或 `--extension` 加载即可，两端同时生效。

## 接下来（按约定排序）

按上面的判据，当前该做的顺序是：

| # | 做什么 | 依据 | 状态 |
| --- | --- | --- | --- |
| 1 | 给插件 API 补会话策略（`workspace.{roots,access,shell}`、`session.model.supportsImages`） | 判据 ①②：本地工具变体真实存在、两个入口各装配一遍 | ✅ 已做 |
| 2 | 本地工具变成 Tier 1 内置插件，入口只发布策略 | 同上；也是唯一的 dogfooding 检验 | ✅ 已做（它当场暴露了一个真 bug：插件工具的声明在进运行时被丢掉） |
| 3 | `registerTool({ override: true })`：显式替换宿主工具 | 同名冲突已规则化（前端优先 + 记日志），但"故意替换"还没有出口 | 待做 |
| 4 | 拆超长文件：`runtime.ts` / `acp/session.ts` 已在 S0 拆分；`web-tools.ts` 1365 行拆成 4 个文件（503 / 366 / 153 / 429）；`features/local-tools.ts`（>500 行）按 fs/search/exec 拆仍待做；`entries/admin-page.ts` 2787 行待拆 | 命名与目录一节的规模口径 | 部分完成 |
| 4b | 客户端工具也做成插件（需要 `ctx.client.{fs,terminal}`） | 判据 ①②：它俩现在仍写在协议层；但协议层是宿主，暂可接受 | 待定 |
| 5b | ~~消除前端重复配置~~ | 已完成：`modelInfo`/`workspacePolicy` 收进 `features/session-policy.ts`，env 解析收进 `extensions/discovery.ts`，CLI 不再重复实现插件命令 | ✅ 已做 |
| 5c | ~~CLI 会话持久化 + 显式续期~~ | 已完成：每次运行新 id、退出打印 `steve --resume <id>`、`--resume` 恢复；与 ACP 共用 `sessionRecord()` 与同一份 store | ✅ 已做 |
| 5 | 插件影响 system prompt 的契约（`contributePrompt`：限长、顺序、能否覆盖） | 先定契约再实现：这是提示词注入面 | 待定 |
| 6 | 能力补齐：MCP `http` 传输、`session/fork`、`session/resume` | 功能缺口，不涉及分层 | 待定 |
| 7 | 真机验证：Windows | 平台语义已补齐（glob 根目录换回原生分隔符、MCP `taskkill /T`、`verify` 的 `npm.cmd`/`STEVE_HOME`/`taskkill`、`steve start/stop` 的 pidfile 与 `taskkill /T`），跨平台一节仍标注"未在真机验证" | 待真机 |

不做清单（避免反复讨论）：权限闸门、路径收敛、截断、会话存储、MCP 客户端实现、ACP 客户端工具 —— 见「决策记录」的理由。
