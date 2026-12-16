# ACP 服务端

通过 **ACP（Agent Client Protocol）** 把同一个 Agent 暴露给任意 ACP 客户端（编辑器、终端 / TUI、桌面与 Web 应用、聊天机器人等都算）：stdio + Streamable HTTP/WebSocket 两种传输。

启动参数的完整清单与客户端接入步骤见 [doc/acp-server.md](../doc/acp-server.md)。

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

`bin` 六个入口：`steve`（终端对话，另有 `start` / `stop` / `status` 三个后台服务子命令）、`steve-acp`（ACP server）、`steve-acp-serve`（把 HTTP 服务那串参数固定下来的启动脚本，`--daemon` / `--stop` / 日志见 [acp-server.md](../doc/acp-server.md) §2.1）、`steve-serve`（常驻 Personal Agent 服务，见 [serve.md](../doc/serve.md)）、`steve-reload`（后台重启：先停后启，见 [后台服务](#后台服务steve-start--stop--steve-reload)）、`steve-wechat`（扫码登录微信 ClawBot，`--status` / `--logout`，见 [serve.md](../doc/serve.md#微信clawbot)）。`steve --version`（`-v`）只打印版本号，便于脚本比对；`steve-acp --help` 的表头同样带版本。**版本号只有 `package.json` 一处**（`src/model/version.ts` 运行时读它），`--version`、ACP `initialize` 握手与 MCP `clientInfo` 都走这里，所以不会出现「包发了 0.1.2、握手还自报 0.1.0」这种走岔。于是客户端配置可以简单到：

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
| `npm run serve:test` | 常驻服务 49 项断言：health/version、token 鉴权（缺失/错误/非回环无 token 拒绝启动）、流创建与列表、SSE 头（`text/event-stream` 与 `X-Accel-Buffering: no`）、用户投影（无工具参数/无 details/无 `run.turn.settled`）、历史回放与实时一致、消息投递 `202 {runId}`、非法/未知流报错、取消活动 run 与未知 run 404、审批端点、webhook 签名接受与拒绝、触发后台 run 落盘（`trigger.fired`/`[watch:name]` 前缀/background 模式）、`--no-watch` 关闭 hooks（定时提醒仍然工作）、微信无主人登录的首条消息认主（回的是发送者不是 bot、写盘 `owner_id`、从流里学到 `bot_id`、保留原 token） |
| `npm run feishu-markdown:test` | 飞书消息格式 38 项断言：markdown 检测（表格/标题/列表/代码块/行内代码/粗体/链接/引用各一，散文与 `2 * 3` 不误判）、`post` 正文（单行、围栏单独成行、首尾空白、空文本、元素都是 md）、纯文本降级（标题/粗体/行内代码/代码块/表格/链接/引用/删除线/空行压缩）、分块（短消息不切、超长切分、每块不超限、`(1/N)` 标号、优先换行处切、跨块代码块重新围栏且闭合、跨块表格重复表头、结尾不被截断） |
| `npm run feishu-card:test` | 飞书卡片 41 项断言：构建器（无标题不产生 header、Markdown 原样透传、颜色白名单与回落、标题超长截断、空正文/超长正文拒绝、上限边界可用；含代码时升到卡片 JSON 2.0 且元素在 `body` 里、围栏拆成 `code_block` 元素、语言归一化与未知语言回落、多代码块各自成元素、未闭合围栏不吞正文、无代码时保持 1.0、`toCardV1` 降级后代码以围栏 markdown 保留且幂等）与工具（走注入的 reply、模型收到的是构建出的卡片而非原始 JSON、失败以工具结果返回而不抛出、失败不计入"已发送"、发卡成功后宿主不再补纯文本） |
| `npm run image:test` | 图片规则 31 项断言：格式白名单（PNG/JPEG/GIF/WebP 通过，HEIC/SVG/空内容/无类型拒绝）、mime 大小写与参数归一、10 MB 上限边界（正好通过、超一字节拒绝、拒绝信息带具体大小）、批量里一张坏就整批拒收并指出第几张、能力声明识别、扩展名映射与 base64 字节计算 |
| `npm run wechat:test` | 微信 ClawBot 98 项断言：发送体（`msg` 包裹、上下文令牌、消息类型、幂等键、空发送者）；解析（机器人自己的消息与 `@im.bot` 镜像被丢弃、多条 text 拼接、媒体归为不支持并报类型、没有 `context_token` 只忽略不回复、游标只在服务端给新 buf 时推进、消息 id 缺失时不退化成空串且每条 key 互不相同、id 在 `msg_id`/`new_msg_id`/`seq` 上也能认出、无 id 的同一消息两解析同名可去重）；权限（扫码号放行、陌生人拒绝、白名单放行、无主人的旧会话一律拒绝、白名单解析）；机器人 id（消息的 `to_user_id` 从文本与媒体消息里都能取到、不是 `@im.bot` 的收件人不会被当成自己、缺字段时留空、只补空缺不覆盖已记录的值、学到后能落盘读回）；假 iLink 服务端（扫码登录、过期码自动换一张、`bot_type=3`、每次调用都带 `base_info` 与 `X-WECHAT-UIN`、状态轮询是长轮询所以按登录剩余预算等而不会被 15s 超时打断、预算短于轮询下限时立即结束且只取一次码、轮询带 Bearer 与新游标、`-14` 抛 `WechatSessionExpired` 且提示重新登录、网络失败重试而非退出、回复真的走到 `sendmessage` 且每条 `client_id` 不同、typing 票据只取一次）；终端二维码（登录 URL 用低版本符号、三个定位角、时序图案交替、同文本同矩阵、超长增长版本、放不下时拒绝而不是截断、半块渲染行数与字符；PNG data URL 可被 `<img>` 直画、PNG 签名与 1-bit 灰度头、尺寸够扫、四周 4 模块静区、矩阵与编码器逐格一致）；登录文件（缺文件/坏 JSON/无 token 都算未登录、权限 600、snake_case 落盘、登出删文件、序列化往返） |
| `npm run service:test` | 后台服务 40 项断言：pidfile 路径按端口分开、记录格式往返、裸 pid 兼容、垃圾文件不当服务、`steve start` 退出码/后台确实在应答/重复 start 被拒且不动 pidfile、`status` 的三种结果、`steve-reload restart` 换了 pid 且旧进程消失、后台重启按钮（202 → 新 pid → 服务回来）、`stop` 清 pidfile 并真的停掉、重复 stop、过期 pidfile 被视为未运行并被清掉、`steve restart` 的提示、Windows 上 `stopProcess` 走 taskkill 能收掉进程树、**有消息正在跑时后台重启也不会卡住**（旧进程 5 秒后放弃剩余 run 退出、新进程接管、服务重新可用） |
| `npm run live-config:test` | 模型配置热更新 32 项断言：没有任何配置时服务照样启动（控制台可访问、`configState.source=none` 且带原因）、启动日志明确提示去控制台配、没模型时仍能开会话并受理消息（那一轮以 `run.failed` 结束而不是静默成功、事件里没有内部异常名）、保存供应商 `restartRequired=false` 且未激活时仍是 `none`、激活后变成 `console` 并显示供应商名、`/admin/api/overview` 的 `configState` 不含明文 apiKey 也无 `config` 字段、**同一进程内**下一条消息真的拿到 mock 回复（pid 未变）、切换供应商同样立即生效、删掉激活中的供应商后服务仍在且退回 `none`、折腾一圈后控制台仍可访问 |
| `npm run permission:test` | 权限与审批 24 项断言：默认等级是「工作区内可修改」、控制台给出启动目录与三档等级文案、危险命令清单可读；工作区外写入生成一条待审批（带工具名与路径、审批前文件不存在、这一轮还没结束）、`allow_once` 后文件真的写出来、处理过的审批不再挂着、重复回答返回 404、`deny` 后文件没写出来、保存目录后返回新的 roots 且配置目录内写入不再询问、`readonly` 档不弹审批直接拒绝；`full` 档下 `rm -rf /` 也不弹审批而是直接拒绝，日志里写明原因 |
| `npm run reminder:test` | 定时提醒 41 项断言：没有提醒也能启动、控制台读的是 `reminders.json`、聊天里说「1 分钟后提醒我开会」**不花模型轮次**就建好并落盘、一次性提醒只钉日期不钉星期（否则会每周重复）、**到点真的触发**并跑出一次后台 run、`lastFiredAt` 落盘且没有 `lastError`、重复提醒 cron 正确、重启后重新武装、`/reminders` 与取消、控制台增删改与非法输入 400、手写文件热加载、页面有定时提醒页签且说明不用重启、全程服务没有退出 |
| `npm run memory:test` | 长期记忆 55 项断言：`~/.steve/memory` 的空目录、落盘、同文去重与标签合并、按 id 编辑、中文关键词/标签检索、无关查询不带普通记忆但长期记忆始终带上、画像、密钥形态拒收、模糊删除列候选、坏行容忍；插件注册三个工具与 `/memory`、context 钩子只注在用户消息前且不重复；真实服务里模型能调 `remember`/`recall`、注入块到达 provider、控制台 API 增删改画像/事实且需要 token |
| `npm run feishu:test` | 飞书机器人 96 项断言：HTTP 模式下 URL 校验 challenge（正确/错误/缺失 token）、消息回调 3 秒内 ACK、chat 映射到确定性 stream、worker 执行后经 `messages/:id/reply` 回复（tenant token 缓存只换一次）、事件落盘、重复 `event_id` 去重、非文本与 app 消息忽略、回调免 Bearer token、加密回调（AES + `X-Lark-Signature`）；卡片回复（`msg_type: interactive`、标题栏颜色、Markdown 原样下发、发卡后不再补纯文本）；图片消息（关掉图片支持时回「这张图没有发给模型」、`LLM_IMAGES=1` 时图片真的进 provider payload 且 mime/字节数与原图一致、`user.message` 事件带 images、纯图片消息补提示文本、HEIC 回具体原因、下载失败有回复、富文本 post 的文字与图片分别抽出并一起送到 provider、取图走 `messages/{id}/resources/{key}` 且只带一个 `type=image`、超过 2 MiB 按 Range 分块取回、服务端忽略 Range 也能取到、key 不可用时只请求一次、大图的 `user.message` 不被截断且日志里存的是 `blob:<sha256>` 引用、后续消息仍能正常处理）；消息格式（结构化回答走 `msg_type: post` 且正文是 `zh_cn/content` 的 md 元素、标题表格粗体原样交给 Feishu、纯文本回答仍走 `text`、超长回答拆成多条且带 `(1/N)`、结尾不被截断、含代码的卡片按 2.0 结构发送且代码是 `code_block` 元素、老租户拒绝 2.0（200621）时自动降级 1.0 重试））；长连接模式下用本地 WebSocket 假服务验证发现端点凭据、ping/pong、service_id、分片事件重组、`{"code":200}` ack 与 `biz_rt`、消息落流与回复、长连接模式下 HTTP 回调 404、断线后重新发现并重连、重连后继续收事件、错误凭证只尝试一次即停止（fatal）且不影响 HTTP 服务、停止后连接关闭；`--no-feishu` 关闭 |
| `npm run admin:test` | 管理后台 189 项断言：`/admin` 页面免 token 而 `/admin/api/*` 需 Bearer token、概览（版本/运行时长/激活供应商）、供应商增删改与一键激活（apiKey 掩码、编辑留空保留原值、`admin.json` 持久化、模型选择弹窗调用 `/v1/models`）、网关读取与写回 `~/.steve/.env`（保留未修改字段、保存后立即回显、清空后回显未配置）、模型选择弹窗与规格展示（`/v1/models` 的 `items` 规格解析、页面结构）、定时提醒（读 `~/.steve/reminders.json`、保存返回 `restartRequired:false`、坏 cron 与空内容 400、删除与删不存在的 `ok:false`、`nextAt` 在将来）与「立即运行」落到该提醒自己的后台 run、日志级别热更新与持久化、配置文件的默认掩码/`reveal=1`/白名单外 400、重启接口返回 202 后以退出码 75 退出、重启后 steve-reload 拉起的新进程被清理且端口重新空闲、系统信息报出实际读取的 `admin.json` 路径（配置搬家用）、页面不重复序列化请求体（`api()` 自己 stringify，传字符串会让每个 POST 报 `body must be a JSON object`）、没有 `.env` 时仅凭控制台里激活的供应商也能启动、MCP 面板（读配置、保存返回 `restartRequired:false`、写进 `mcp.json`、拒绝没命令或空名字的条目、能删、页面有页签与表单）、技能面板（读目录、保存返回 `restartRequired:false`、写成带 front matter 的 `SKILL.md`、详情给出正文、拒绝非法名字与缺描述、能删、页面有页签/表单/详情且走同一套接口）、微信 ClawBot（三种登录状态、从不回传 token、两步扫码：取码立即返回图片 + 轮询状态 + 取消释放锁、重复发起 409、二维码是服务端编码的 PNG data URL） |
| `npm run triggers:test` | 触发器与后台审批 46 项断言：predicate 匹配与不匹配、`trigger.fired` + `[watch:name]` 前缀消息与 causeId、watch.armed、去重窗口/每分钟上限/因果深度三道防线（含 `watch.dedupe` 原因）、cron 假时钟到点触发与 stop() 清 timer、睡过槽位不补跑、`~/.steve/watch.json` 合法条目登记与坏条目跳过；fs 真实文件变化与 debounce 合并、stop() 关闭 watcher；webhook 签名校验/拒绝/开放路径/未注册路径；后台审批挂起、allow_once 放行、deny 拒绝、超时按拒绝 |
| `npm run projections:test` | 事件投影 42 项断言：full/internal/audit 恒等透传（ACP 行为不变）、user 档隐藏 thinking/工具参数/工具输出并保留标题与摘要、`turn_end`/`run.failed` 去掉 provider 原文、`run.turn.settled` 不外发、审批事件收窄、`oneLine`/`truncateText` 边界 |
| `npm run environments:test` | 环境快照 25 项断言：JSON 往返与 `structuredClone` 无损、快照里没有函数/运行时对象、roots 去重与顺序、tools 排序去重与权限/kind 透传、plugins 排序去重、投影与 workspace 的深拷贝隔离、CLI 与 ACP 两入口同策略产出相同快照 |
| `npm run workers:test` | 运行执行器 70 项断言：submit 立即返回但输入与 `run.started` 已落盘、事件顺序与 seq 连续、一次性 Agent 从日志重建上下文、`wait(runId)` 等终态、重试失败不进 transcript、取消（`run.cancel_requested` -> `run.cancelled`，不重试）、serial 顶掉 / queue 排队、后台 run 的审批闸门（未配 approvals 拒绝执行、allow 放行、deny 拒绝、timeout 取消）、工具目录可随 MCP 后接动态增长、非法 stream id 被拒、persona 刷新后下一轮换提示词并重建旧上下文 |
| `npm run mcp-hot:test` | MCP 热加载 21 项断言：`mcp.json` 里的 server 启动即连上并报出工具、控制台保存后新 server 热加载完成且 **pid 不变**、原样再存一次不会重连（避免工具表抖动丢 prompt cache）、手工改文件走同一套 reload（日志里能看到）、`/mcp` 不进入模型而由插件直接回答且列出全部 server/工具/来源、未知命令给出可用命令列表、删掉的 server 从列表消失、缺 `command` 的条目被报出来且不影响其它 server、控制台拒绝保存坏条目、整个过程中服务没有退出 |
| `npm run trace:test` | 执行轨迹 55 项断言：日志里的因果边真的能走（`run.started` 指向引发它的消息、`turn_start`/`tool_start`/`tool_end`/`run.settled` 指向该次运行或该轮，且都指向真实存在的事件）、`GET /admin/api/traces` 能还原「一条请求 → 运行 → 轮 → 工具」（含参数、返回、耗时、来自工具注册表的标题）、**轨迹默认脱敏而 `reveal=1` 才给原文**、**运行中补的一句话折进同一次运行**（`steered:true`、runId 相同、只有一个 `run.started`、没有 `run.cancel_requested`、补的消息带 `steerOf`、轨迹里仍是一条请求且正文带着补的那句）、不存在的会话 404 且带中文原因、非法 streamId 400、页面有执行轨迹页签/手输框/渠道下拉/原文开关并走同一套接口、全程服务没有退出 |
| `npm run skill:test` | 技能 42 项断言：目录列表与详情（正文、附件清单、坏技能被点名但不在可用列表）、系统提示里有名字和描述而**没有正文**、模型通过 `skill` 工具拿到正文与附件、工具声明的 title/kind 出现在控制台事件上、问不存在的技能时报错并列出已装的、控制台保存后**下一条消息就能用且 pid 不变**、手写进目录的技能靠文件监听也能用、改过的正文立刻读到、删除与非法名字/缺描述/未知 action 的 400、`/skills` 不进入模型、页面有技能页签与表单且走同一套接口、全程服务没有退出 |
| `npm run prompt:test` | 系统提示词 33 项断言：五层顺序（身份→角色设定→当前设定优先→场景→环境）、当前设定优先于历史里助手自己的旧回复且空角色设定时仍在、空串等同缺省且不改变提示词、`LLM_SYSTEM_PROMPT` 只换身份正文而场景层和当前设定优先层仍在、四个场景各不相同、`worker` 场景明说无人值守/审批会被拒/不做不可逆操作/用最终回复说明卡点，并断言提示词里不出现任何渲染相关的说法 |
| `npm run prompt:test`（热更新） | `scripts/prompt-hot-test.mjs` 17 项断言：运行中的 runtime 改了 `admin.json` 的 `persona` 后，下一 turn 的提示词带上新角色、再改会替换而不是叠加、身份与场景层仍在、清空后该层消失、当前设定优先层始终保留、显式 `systemPrompt` 不被覆盖；角色设定变化会重建并压缩旧助手历史（保留最新用户消息、摘要带当前设定、记录为 settings 重建） |
| `npm run web:test` | 联网工具 85 项断言：SSRF（回环/内网/元数据地址拒绝、DNS 重绑定、重定向到内网、curl 风格简写被拒）、抓取（HTML→markdown、纯文本、charset、二进制拒绝、404、字符截断、同源重定向、跨域重定向拒绝、重定向环、超时、`allowPrivateHosts` 开关前后对照）、搜索（四家 provider 的请求与解析、DuckDuckGo 重定向解包、`maxResults` 上限、无 key 时只剩 `web_fetch`）、**工具失败一律抛错**（HTTP 错误、内网地址、空参数、调用方中止）与控制台设置面（`ctx.admin.provide("search")`） |
| `npm run headers:test` | 服务商请求头 34 项断言：模板展开与 `${sessionId}` 别名、未知占位符/非法头名/换行被拒、按 host 匹配（`hosts` 与 Base URL 自身）、会话头「自动优先手填兜底」、已有头不被覆盖、控制台往返（`admin.json` 落盘、坏条目只丢请求头不丢供应商）、`.env` 供应商与"没配会话头的 OpenCode 供应商"都不多发一个头，以及真实 stream 打到本地 mock 网关时头的落点 |
| `npm run config:test` | 凭据来源 10 项：`.steve/.env` 查找链（安装目录 / `~/.steve` / `$PWD`）、真实环境变量优先、**裸 `.env` 被忽略**、引号与注释处理 |
| `npm run compaction:test` | 上下文压缩 73 项断言：估算（中英文按不同字节率、图片按固定开销、工具结果计入）、阈值（`compact` 剩余预算低于 20% 才触发、`trim` 更早触发）、切点（保留最近 N 个 user turn、不切开工具调用对、超长单条降级为截断）、摘要（走同一个 streamFn、结构化提示、当前设定参与、历史摘要标记、失败时退回截断而不是丢上下文）、落盘（`context.compacted` 事件、续跑时用摘要替代原历史）、强制重建（不等阈值、保留最新用户消息、兼容旧摘要前缀、settings 原因）与 worker 后台 run 的配合 |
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
- **会话持久化**：每个 session 的真相是**可追加事件日志**（`~/.steve/streams/<id>/*.jsonl`，每行一个事件、`seq` 单调递增、8 MiB 轮转、fsync 落盘）；`<session-dir>/<id>.json`（默认 `~/.steve/sessions`，`--session-dir` 可改，`--no-sessions` 关闭）在过渡期继续写，作为旧读路径的兼容产物，读侧优先用日志折叠、没有日志时回退读 json。**CLI 与 ACP 共用同一个 store**（`features/session/session-store.ts` 的 `sessionRecord()` 是唯一的记录装配处），所以终端里也能续聊。客户端 `session/load` 时 agent 回放历史（`user_message_chunk` / `agent_message_chunk` / `agent_thought_chunk` / `tool_call*`）并把该 session 重新挂上，客户端重启后可以接着聊。initialize 里的 `loadSession` 能力就取决于有没有开持久化。
- **会话管理**：`session/list`（可按 `cwd` 过滤，返回 `sessionId`/`cwd`/`updatedAt`）与 `session/delete`（先 dispose 活会话——顺带 abort 并关掉它的 MCP 子进程——再删文件）。两者都在 initialize 的 `sessionCapabilities` 里声明。
- **MCP 透传**：来源有两个 —— ACP 客户端在 `session/new` / `session/load` 传的 `mcpServers`，以及插件用 `registerMcpServer()` 声明的（**这是 CLI 侧唯一入口**，终端里没有客户端可传）。两者都连（**stdio 传输**，零依赖实现），工具以 `mcp__<server>__<tool>` 命名进工具表；`/mcp` 会列出每个 server 的来源（`plugin` / `client`）、传输、命令行与工具，连不上的把原因也列出来，MCP 的 `inputSchema` 直接当参数 schema 用；`isError` 结果变成工具错误，图片结果摘要成文本。坏 server 只记日志跳过，不影响会话；**MCP 工具一律先问权限**（它们能做的事和 server 一样多）。`http`/`sse`/`acp` 传输目前明确报「不支持」而不是静默忽略。
