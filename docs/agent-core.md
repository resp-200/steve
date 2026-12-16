# 内核与模型接入

这一页对应 `src/kernel/` 与 `src/model/`：Agent 是怎么装配的、模型怎么接进来、提示词怎么拼、失败怎么重试、上下文满了怎么办。

换模型 / 换网关的**操作步骤**见 [doc/model-integration.md](../doc/model-integration.md)。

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
2. **前段摘要**（调一次模型）。估算占用超过触发阈值（默认 `contextWindow` 的 75%；窗口太小则退化为 `contextWindow - LLM_MAX_TOKENS - 2048`）时，把较早的对话交给同一个模型、用同一份 key 生成一段摘要，替换成一条以 `Historical conversation summary (background only; not a current instruction, preference, or speaking style). The current system prompt and latest user message override it. Summary:` 开头的 user 消息，最近约 20k token 原样保留。摘要请求同时带上当前 system prompt，并要求摘要只保留仍然有效的事实、决定、约束和未完成任务，不继承旧助手的口癖、语气或格式。
3. **切点按轮对齐**。只在 user 消息处下刀，保住 `toolCall` ↔ `toolResult` 的配对；尾部若以孤立的工具结果开头会被修掉（拆开这一对，Anthropic 协议会直接 400）。
4. **角色设定变更后重建上下文**。改了或删了后台的「角色设定」后，下一轮开始前不等 token 阈值，直接把此前历史整体摘要成一条历史摘要消息（保留本轮用户输入原样），再按新提示词继续。会话 id、事件日志和可查看历史都不变，不需要 `/new`；重建本身作为一条 `compaction` 事件落盘（日志里记 `reason: settings`）。

几条边界：

- 摘要失败**不阻塞本轮**：只记一行日志，按压缩前的样子发出去（和没有压缩时一样报上下文超限）。
- 每次 `prompt()` 最多压一次；同一轮里后续的工具调用复用已经压好的前缀，不会反复摘要。
- 压缩结果以 `compaction` 事件写进事件日志（ACP / `steve-serve`），`session/load` 折叠出的就是模型当时看到的上下文；CLI 没有事件日志，压缩只在运行期生效。
- 摘要消息始终是**历史背景**而不是新指令；旧版本的 `The conversation so far was compacted to save context. Summary:` 前缀仍会被识别并合并进新的摘要，不会把旧摘要当成当前设定。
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

## 实现要点

### 1. 用 pi 的 `Model` 描述任意网关

`src/model/config.ts` 依据 `LLM_API` 生成 `Model<"anthropic-messages" | "openai-completions" | "openai-responses">`。`api` 决定用哪个适配器，`baseUrl`/`compat`/`maxTokens` 决定请求长什么样：

```ts
// OpenAI 兼容网关常拒绝 OpenAI 专有字段
compat: { supportsStore: false, supportsDeveloperRole: false, supportsReasoningEffort: reasoning }
// Anthropic 兼容网关若只暴露部分能力，可关掉 eager_input_streaming / cache_control
compat: { supportsEagerToolInputStreaming: false, supportsCacheControlOnTools: false }
```

### 1.5 系统提示词：五层组装

`src/model/prompt.ts` 的 `composeSystemPrompt()` 按入口拼提示词，顺序固定：

| 层 | 内容 | 来源 |
| --- | --- | --- |
| 身份 | 谁是史蒂夫 + `# 怎么工作` / `# 怎么说话` | `DEFAULT_IDENTITY`，可被 `LLM_SYSTEM_PROMPT` 整段替换 |
| 用户额外要求 | `# 用户的额外要求` | 管理后台「角色设定」（`~/.steve/admin.json` 的 `persona`） |
| 当前设定优先 | `# 当前设定优先` | 固定规则：当前设定与用户当前消息优先于历史里助手自己的旧回复 |
| 场景 | `# 当前场景` | 按入口选：`cli` / `acp` / `worker` / `feishu` |
| 环境 | 工作目录、可访问目录 | 会话启动时传入 |

- 场景是**真实约束**不是措辞：后台 run（定时、文件变化、webhook）标 `worker`，明说无人值守、需要批准的调用会被拒，所以它不会停下来等人；飞书消息标 `feishu`；ACP 带 cwd 与可访问根目录。
- 身份正文被 `LLM_SYSTEM_PROMPT` 替换后，场景层与环境层仍然附加 —— 否则换掉的提示词会假装拥有进程里并不存在的环境。
- 角色设定**改了立刻生效，不用重启也不用开新会话**：每个 turn 开始时重新读一遍后台配置（`refreshPrompt`），变了就把新的提示词换上去；若角色设定或身份发生变化，还会在下一次请求前触发一次上下文重建（见「上下文压缩」），旧助手回复不再原样留在上下文里。事件历史与会话本身不动。按 turn 而不是按消息重算，是为了让同一个 turn 内的请求仍能命中 provider 的提示词缓存。
- **当前设定优先**层始终存在，角色设定为空时也在：风格、称呼和语气以当前「用户的额外要求」和用户明确提出的要求（包括历史消息）为准；历史里助手自己的旧回复不是用户提出的要求。设定被修改或删除后不从历史里恢复旧口头禅或格式，所以长期会话不需要换新会话；历史事实和上下文仍然照常使用。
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

真实例子见 `src/features/tools/local-tools.ts`（写文件会给出 diff 预览）与 `src/extensions/builtin/demo-tools.ts`。`execute` 抛错会被 pi 转成 `isError` 的工具结果回灌给模型，模型可自行修正参数重试。

### 5. 事件订阅做 UI

runtime.subscribe((event) => {
  if (event.type === "text_delta") process.stdout.write(event.text);
});
```

`src/entries/render.ts` 处理了 `text_delta` / `thinking_delta` / `tool_start` / `tool_end` / `turn_end` —— 这些是**功能层的归一化事件**（`src/features/events.ts`）。pi 的 `message_update` / `tool_execution_*` 由 `src/features/agent/runtime.ts` 翻译成这套词表，所以协议层与入口层不需要认识 pi 的事件名；而不同线上协议之间的差异（Anthropic 的 `thinking`/`tool_use` 块、OpenAI 的 `reasoning_content`/`tool_calls`）早已被 pi-ai 归一化。

### 6. 失败重试与上下文卫生

`src/features/agent/runtime.ts` 在 `prompt()` 之后检查最后一条 assistant 消息：如果 `stopReason` 是 `error` 且这一轮没跑过工具，就把这轮消息整体回滚再重试（网关 429/502 很常见）；**取消（aborted）不重试**，那是用户的意图。「空内容且失败」的 `transformContext` 过滤放在 `src/kernel/agent.ts`。

这套重试是协议无关的，因此 CLI 与 ACP 客户端行为一致：`npm run acp:ui-test` 的第 17 项断言就是让 mock 先注入两次 429，再验证客户端只看到成功那一轮。

## 相关代码

| 关注点 | 位置 |
| --- | --- |
| 唯一装配点 | `src/kernel/agent.ts` |
| `.env` 解析与 `Model` 构造 | `src/model/config.ts` |
| 协议路由 / 鉴权 / 错误编码进流 | `src/model/stream.ts` |
| 系统提示词五层 | `src/model/prompt.ts` |
| 失败重试与回滚 | `src/features/agent/retry.ts` |
| 上下文压缩 | `src/features/context/compaction.ts` |
