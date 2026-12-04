# 管理后台（`/admin`）

`steve-serve` 自带一个单页管理后台：不依赖额外进程、不引入前端构建，页面由服务端作为
一个内嵌 HTML 直接返回。它面向的是**这台机器上的运维者**，用来配置模型供应商、网关、
记忆、定时提醒、日志和服务重启。

> 设计原则：后台只改**配置文件**（`~/.steve/admin.json`、`~/.steve/.env`、
> `~/.steve/mcp.json`、`~/.steve/reminders.json`、`~/.steve/skills/`、`~/.steve/memory/`），
> 不绕过任何功能层。**模型供应商、权限、MCP、技能、记忆、定时提醒都是热更新的**：保存即在下一步生效，
> 不需要重启。仍在进程启动时注册的只有网关（飞书/微信凭据）与 watch 触发器的文件，
> 写完会提示重启，重启由服务自己的看管进程（`steve start`）或 `steve-reload` 完成。

## 启动与访问

```bash
# 和平时一样启动，后台默认启用
npm run serve:dev -- --port 8892 --token <你的-token>

# 生产
steve-serve --port 8892 --token <你的-token>
```

打开 <http://127.0.0.1:8892/admin>。第一次会要求输入 token（即 `--token`；也可以用
`STEVE_SERVE_TOKEN` 环境变量）。token 存在浏览器 `localStorage`，不会写入页面。

- 页面本身**不需要** token（浏览器直接导航无法带 `Authorization` 头），但所有
  `/admin/api/*` 接口都要求 `Authorization: Bearer <token>`；没有配置 token
  （仅回环地址允许）时接口直接开放。
- 不想启用后台时加 `--no-admin`。

## 板块

### 1. 概览

版本号、Node 版本、运行时长、PID、工作目录、streams 目录、当前激活的供应商、供应商
数量、飞书网关状态、Watch 开关、日志级别与文件、流总数（5 秒轮询）。

### 2. 模型供应商

每个供应商包含：名称、Base URL、API Key、默认模型、可用模型列表、是否开启思考
（reasoning）、是否支持图片（vision）。可以新增 / 编辑 / 删除，并**一键激活**一个供应商。

「支持图片」是一个**声明**，不是探测，而且**默认勾上**：图片本来就应该能发出去，要关的是少数
纯文本模型。取消勾选后，收到图片会回一条「这张图没有发给模型」并说明怎么打开，而不是把图发过去
等网关报 400。用 `.env` 里的 `LLM_*` 直连时，对应开关是 `LLM_IMAGES`（默认开，`LLM_IMAGES=0` 才关）。
图片格式限 PNG / JPEG / GIF / WebP，单张上限 10 MB。

勾着但对方其实不认图时，网关返回的 400 会被翻译成「这张图没能发给模型 + 你该怎么办」，网关原话
附在最后 —— 直接甩 `image_url is not supported` 谁也看不出该去点哪个开关。

「可用模型」是一张可编辑列表，每行是模型 ID 与它的规格（上下文长度 / 最大输出，
供应商返回时展示，否则显示「规格未知」）。

- **选择模型**：调用供应商的 `GET {baseUrl}/v1/models`（Base URL 已以 `/v1` 结尾时
  直接拼 `/models`；Anthropic 兼容端点改用 `x-api-key` 与 `anthropic-version`），
  弹窗里按 ID / 厂商搜索、多选，确认后只把勾选的模型填回列表，并带出规格。
  这个请求会带上该供应商配置的自定义请求头（表单里尚未保存的也算），否则需要
  会话头才能路由的网关会把这个列表请求一直 400。
- **手动添加**：供应商不提供 `/v1/models` 时直接填模型 ID，规格列留空即可。
- 编辑供应商时 API Key 留空会复用已保存的 Key；上游不可达或鉴权失败时弹窗给出
  可读错误，不影响手动填写。

- 数据保存在 `~/.steve/admin.json` 的 `providers` 与 `activeProviderId`。
- 激活的供应商优先于 `~/.steve/.env` 里的 `LLM_*`，**所有入口**都这样解析（`steve`、
  `steve-acp`、`steve-serve`）：后台里配好一次，CLI 与编辑器插件也跟着用同一个模型。
- 第一次部署时甚至可以**什么都没有**：服务照样启动（控制台照常可访问），只是发消息会
  失败并在日志里说明缺什么。此时日志有一条 `no model configured yet: ...` 的 warn，
  页面顶部有一条黄色横幅把你指到「模型供应商」。配好并激活之后横幅自己消失，下一条
  消息就会用上，不需要重启。
- 仍有 `.env` 时两者会合并（保留 `.env` 的上下文窗口/最大输出，换上供应商的 key 与模型）。
- 编辑时 API Key 留空表示**保持原值**；列表和接口只返回 `****xxxx` 掩码。
- **保存 / 激活 / 删除都立即生效，不需要重启**：每一轮对话开始时重新解析一次配置
  （`src/features/config/live.ts`），所以下一个会话、甚至正在进行中的会话的下一条消息
  都会用上新的供应商。接口返回的 `restartRequired` 恒为 `false`。
- 控制台看到的「当前模型来源」（`/admin/api/overview` 的 `configState`）有三种：
  `console`（来自激活的供应商）、`env`（来自 `~/.steve/.env`）、`none`（还不能用，带
  `reason` 说明缺什么）。`configState` 永远不含 API Key。

#### 自定义请求头

有些网关要求在请求里带自己的头（路由、归因、配额分桶、会话亲和）。供应商表单里的
「自定义请求头」就是这件事的标准入口：

- **写法**：每行一个 `名称: 值`，存成 `~/.steve/admin.json` 里的 `headers` 对象。
- **模板**：值支持占位符 `${sessionId}`（别名 `${session}`、`${conversationId}`、
  `${threadId}`、`${chatId}`），发送时替换成当前会话 id。其他 `${...}` 一律在保存时报错，
  避免把手误写成的字面量发给网关。
- **会话头 `x-opencode-session`（OpenCode Go 要求）**：只有**显式配置过**这个头的供应商才会发送，
  所以没配的网关（以及只用 `.env` 的部署）一个字节都不会变。取值规则是「自动优先，手填兜底」：

  | 配置的值 | 发送的值 |
  | --- | --- |
  | 空 / `${sessionId}` | 当前会话 id；没有会话（一次性 CLI 运行）时用下面的手填值；再没有就用供应商 id |
  | 固定字符串 | 原样发送 |

  想要手填兜底又想让真实会话优先，写 `${sessionId}` 并把兜底值交给会话 id 的来源即可；
  需要完全固定就填固定字符串。
- **生效域名**：留空 = 只在请求发往 Base URL 自己的域名时发送；填了就以填的为准（逗号分隔）。
  这条规则保证改过 Base URL、或指向代理的供应商不会把别家的请求头带出去。
- **不覆盖已有头**：`Authorization`、`Accept` 等已被鉴权层或调用方设置的头不会被覆盖。
- 「一键获取可用模型」也会带上配置的请求头——需要会话头的网关否则永远返回 400。
- 保存接口的响应里有 `sentHeaders`，是用 `sample-session` 展开后的预览，用来确认占位符有没有写对。
- 请求头值是连接信息（和 Base URL 同级，不做掩码）；只有 API Key 仍然是密钥。

### 3. 网关

目前有两个可用的网关：**飞书机器人**和**微信 ClawBot**；企业微信 / QQ 是灰掉的「规划中」占位，架子已经按
`available / planned` 返回，后续新增网关不需要改页面结构。

**飞书机器人**

- 展示飞书是否已配置、App ID 掩码、secret / verification token / encrypt key 是否已
  设置、API Base，以及**事件接收方式**（长连接 / HTTP 回调）与长连接实时状态
  （已连接 / 重试中 / 凭据错误导致的「已停止（配置错误）」）。
- 事件接收方式可选「长连接」（默认，不需要公网地址与 Verification Token）或
  「HTTP 回调」（需要公网地址与 Verification Token），保存时写 `FEISHU_MODE`。
- 表单保存写入 `~/.steve/.env` 的 `FEISHU_*`，留空表示保持不变；「清空网关配置」会删掉
  全部 `FEISHU_*` 行（含 `FEISHU_MODE`）。
- 建应用与事件订阅步骤见 [serve.md](./serve.md#飞书机器人)。保存后需重启。

**微信 ClawBot**

- 「扫码登录」按钮会在弹窗里显示 ClawBot 的二维码（服务端把登录网址编码成 PNG 后以 data URL 下发——接口给的 `qrcode_img_content` 本身是个用 JavaScript 画码的网页，塞进 `<img>` 只会显示空白），
  手机扫完确认后服务端把登录写进 `~/.steve/wechat.json`（权限 600），页面提示重启生效。和终端里
  跑 `steve-wechat` 写的是同一个文件，两边可以任选。扫码是**两步**：先取二维码立刻返回，再轮询
  状态——写成一次阻塞请求会让弹窗在扫码完成前一直空转。二维码过期会自动换一张，关掉弹窗会
  取消这次登录并释放独占锁。
- 卡片展示：登录状态、「本进程是否启用」（`--no-wechat` 启动时这里是「未启用」）、扫码的
  号、机器人 ID、服务地址、登录时间、`STEVE_WECHAT_ALLOW` 额外白名单，以及一句提示。
- 三种状态一眼能分辨：**未登录** / **登录了但谁都不答**（登录文件里没有扫码人身份，
  按 fail-closed 拒绝所有人，提示重新扫一次）/ **已登录**。
- 「退出登录」删掉登录文件（幂等）。登录态**从不回传 token**，只回 `enabled`、
  `ownerId`、`botId` 等展示字段。
- 同一时刻只允许一次扫码登录：第二次请求返回 409，因为两次扫码会互相覆盖 token，而后台
  的重启读的正好是这一个文件。详见 [serve.md](./serve.md#微信-clawbot)。

### 4. 联网搜索

决定 `web_search` 用谁的数据。默认**不开箱即用也开箱即用**：一个 key 都不配时走
DuckDuckGo，配了任一 key 就自动换成那一家。

- 列出五个源（Tavily / Exa / Brave / DuckDuckGo / Wikipedia），标出哪些已配 key、
  当前实际用的是哪个。**key 本身不回传**，只显示「已配置 / 未配置」。
- 三个输入框写 `TAVILY_API_KEY` / `EXA_API_KEY` / `BRAVE_API_KEY` 到 `~/.steve/.env`，
  留空表示保持不变；有 key 的行可以单独「清除」。
- 「优先使用」写 `WEB_SEARCH_PROVIDER`。**点名是绑定的**：选了 Brave 却没配 key，
  搜索直接被关掉而不是偷换成别家——页面会明说「不会注册」，而不是假装在用 Brave。
- 每行有「测试」按钮，发一次真实查询并回报条数、耗时与前三条标题；还没保存的 key 也
  可以先测（只用于这一次请求，不落盘）。失败时原样显示对方的错误，比如
  `Tavily returned HTTP 401`。
- **不需要重启**：插件在会话启动时解析 provider，所以下一个会话就生效，正在进行的
  会话继续用旧的。

### 5. 权限与审批

两件事在同一个页面：**规定 agent 能碰什么**，以及**处理它想问的那些**。

- **等级**三选一，**改完立即生效**（下一次工具调用就按新等级判定，不用重启）：
  - ① 仅查看：可以读，改不了任何东西（写操作直接拒绝，连问都不问）；
  - ② 工作区内可修改（默认）：工作区内直接读写；**工作区外的写**会发申请，**工作区外的读**不受影响；
  - ③ 完全权限：不再询问写操作——但**会毁灭机器的命令永远拒绝**（不是询问，是直接拒绝，
    连 `--permissions allow` 也绕不过去）。
- **可操作目录**：列表可增删、可临时停用（停用保留但忽略）。**启动目录永远是工作区的一部分**，
  不用配置。保存接口返回 `roots`，即策略实际使用的绝对路径。
- **待审批**：顶部横幅 + 卡片列表，三个按钮——允许 / 不允许 / 允许此类以后不再询问。
  「此类」按**工具 + 目录**记：允许写一次 `~/notes` 不等于允许以后所有 `run_command`。
  同一份申请也会推给飞书与微信（已经跟它说过话的会话 / 用户），在那边直接回 `1` / `2` / `3`
  即可，三处谁先答算谁的。10 分钟没人回答按拒绝处理。页面每 3 秒刷新一次待审批。
- **被拒命令清单**：页面直接展示 `access-policy.ts` 里那份规则的同一条目，
  所以「为什么被拦」不用凭记忆回答——展示的就是执行的那份。

对应接口见下面 API 表；文件职责见 [README 权限与审批一节](../README.md#权限与审批)。

### 6. 定时提醒

> 这一节是**热更新**的：保存、删除、改文件都**不用重启**，下一分钟就到点。

这里的「定时提醒」和聊天里说的「1 分钟后提醒我开会」**是同一份数据**：`~/.steve/reminders.json`。
谁建的都一样，控制台只是这份文件的另一个编辑入口。

- 字段：名称、cron（5 段：分 时 日 月 周）、时区（可选，如 `Asia/Shanghai`）、到点要做的事
  （提示词）、**计划工具**、**推送方式**。
- 两种收尾（`deliver`）：
  - **推送到聊天**（飞书 / 微信）：到点跑完，结果推到会话 ID 指定的聊天；会话 ID 是聊天本身，
    不是流，**换会话也不会投递失败**。
  - **静默执行**：不推送，只在后台留执行记录，适合「每天早上整理文件」「定时跑脚本」。
- **执行时不审批**：定时任务是无人值守的后台运行，所有工具都可用、不会弹审批。计划工具只是
  记下这次任务预期用什么，方便之后对照执行记录；留空也能用全部工具。
- 列表显示 名称 / 时间 / 下次触发 / 推送目标 / 上次结果 / 执行记录，`上次结果` 为空表示还没触发过，
  有红色标记表示上次投递失败（原因紧随其后，例如微信 contextToken 过期）。点「记录」看每次跑完的
  做了什么、用了哪些工具、写了哪些文件（`~/.steve/reminder-runs.json`，每个任务最多留 20 条）；
  每条记录还带「查看执行轨迹」，打开这次运行的提示词、每轮输出、工具参数与结果（和「轨迹」页同一套视图）。
- 「立即运行」和到点触发走同一条路（计划生效、记执行记录），返回 `runId`，方便验证提示词效果。
- 删除立即卸掉定时器，不影响同文件里的其它提醒。
- **只钉日期不钉星期**：一次性提醒（「10 分钟后」）会被翻译成 `分 时 日 月 *`。标准 cron 里
  日期和星期是或关系，两个都钉住会变成每周重复。
- 生产建议：后台任务会真的读写文件和执行命令，而不再逐次审批——建任务时把「到点要做的事」
  写清楚，跑完用执行记录和轨迹核对它到底做了什么。
- 细节（一次性提醒怎么转 cron、投递怎么回原渠道、引擎里 32 位定时器的坑）见
  [docs/reminders.md](../docs/reminders.md)。

### 7. MCP 服务

> 这一节是**热加载**的：保存后不需要重启，下一条消息就能用上新工具。

- **已配置的服务**：列出 `~/.steve/mcp.json` 里的每个 server，显示连接状态、命令与环境变量
  名（不显示值）、它提供的工具个数与工具名，失败时显示原因。
- **添加 / 修改**：名字（工具前缀 `mcp__<名字>__<工具>`）、命令、参数（空格分隔，带空格的
  值用双引号）、环境变量（每行 `KEY=VALUE`）。同名保存即覆盖。
- **移除**：立即下架它的工具；正在跑的那一轮不受影响。
- **文件里有坏条目**：页头会提示，坏的那条只跳过、不连线，其它照常工作。
- **改文件等于改控制台**：手工编辑 `~/.steve/mcp.json` 同样一秒内生效，两条路径走的是同一个
  重载函数，所以不会出现「页面显示的」和「实际连着的」不一样。
- 细节（指纹去重、为什么不抖工具表、`/mcp` 怎么看）见 [mcp.md](./mcp.md#65-常驻服务里的热加载steve-serve)。

### 8. 技能

> 同样是热更新的：保存、删除、改文件都**不用重启**，下一条消息就生效。

- **已装的技能**：列出 `~/.steve/skills` 下每个目录的名字、描述、体积；没有 front matter 的
  目录会在页头「问题」里点名，而不是悄悄消失。
- **详情**：点开就是模型会读到的正文原样，加上附件清单——控制台看什么，模型就读什么，
  不存在两套数据。
- **新建 / 修改**：名字（小写字母、数字、`.`、`_`、`-`）、描述（模型靠它判断什么时候该打开，
  所以写「什么时候用」而不是「是什么」）、正文。同名保存即覆盖。
- **删除**：立即从可用列表里消失；正在跑的那一轮不受影响。
- 细节（渐进式披露的三层、热部署怎么监听、`/skills` 指令）见 [docs/skills.md](../docs/skills.md)。

### 9. 扩展

> 跑的是**为 pi 写的扩展**（`export default (pi) => {}`）：能注册工具、注册命令、挂钩子。
> 导入、启停、删除都是**立即重载**，不用重启。

- **已配置的扩展**：文件名、来源（管理目录 `~/.steve/pi-extensions` / `STEVE_PI_EXTENSIONS` / `~/.pi/agent/extensions`）、
  状态（已加载 / 加载失败 / 已停用）、注册出来的工具与命令、体积。加载失败的扩展在页头单独提示，
  其余扩展照常跑。
- **看源码**：点一行显示磁盘上正在生效的那份源码；`~/.pi` 里的扩展只读，但可以点「导入并管理」
  把源码填进导入表单。
- **导入**：粘贴源码 + 文件名，写进管理目录并立即加载；同名覆盖。只认 `.mjs` / `.js` / `.ts` / `.mts`，
  源码里必须有 `export default`。
- **从 npm 安装**：填包名（如 `pi-computer-use`，可带 `@版本`），装进管理目录的 `node_modules` 并立即加载；
  卸载时连包目录一起删。只接受 npm 仓库里的名字，`git:` / `file:` / URL 不开放；安装走 steve 自己的 npm 缓存
  `~/.steve/.npm-cache`，不依赖、也不改你的 `~/.npm`。
- **启停 / 删除**：只对管理目录里的扩展和 npm 包生效（外部文件不动）；停用状态记在
  `~/.steve/pi-extensions.json`。
- 支持哪些 pi API、`.ts` 怎么写、哪些 API 是 no-op，见 [docs/pi-extensions.md](../docs/pi-extensions.md)。

### 10. 会话

> 聊天和会话是两层：飞书群、微信用户是 **surface**，会话是一串事件日志（stream）。绑定决定
> 这个聊天现在跟哪条日志说话；改绑、新建都不重启，**下一条消息**生效。

- **列表**：每行一个 surface（`feishu:oc_…` / `wechat:wxid_…`），显示它绑定的 stream id、
  标题和更新时间；日志找不到时显示「无日志」，其余绑定照常可用。
- **改绑**：选聊天 → 选「目标会话」（下拉是本机最近 10 条），更早的会话可以直接把 stream id 粘进
  「或直接填 stream id」→ 改绑。两个聊天绑**同一条**
  会话时，它们就是同一个对话、共享上下文——把飞书群和某个微信用户接到一起，就是「跨渠道的
  同一个我」。
- **新建**：填聊天 ID（飞书 `chat_id` / 微信 user id）和可选标题，新开一条空会话并立刻绑定。
  旧会话不删，仍能在「执行轨迹」里按 id 打开。
- **解除**：删掉绑定，这个聊天下一条消息回到按 chat id 哈希出来的会话。
- **自动绑定**：聊天第一次发消息时还没有绑定，会先绑到哈希会话并落盘，所以列表里看到的是
  已经生效的那一条，而不是「等你去建」。
- **聊天里的命令**：`/new` 新开并切过去、`/sessions` 列出最近 10 条（标出当前）、
  `/resume <序号|id>` 切回；控制台的流里 `/new` 只回提示、不换流，换会话请用本页。
- 状态存在 `~/.steve/bindings.json`；文件写坏或删掉只会回到「没有绑定」，不影响服务启动。
- 细节（为什么不是 thread、怎么和轨迹页共用一份数据）见 [docs/sessions.md](../docs/sessions.md)。

### 11. 执行轨迹

> 这是**复盘**用的页面，不是监控大盘：读的是会话日志本身，不额外采集。

- **怎么打开**：手输会话 id（`POST /streams` 返回的那个、日志里看到的那个），或者从下拉里
  按飞书／微信分组挑一个——下拉里既有**当前绑定**的对话，也有**绑定过但已经被 `/new` 换走**的
  历史会话（`~/.steve/stream-history.json`），它替你算出对应的 streamId，不用人肉哈希。
- **时间轴**：轨迹上方一条总时间轴，请求、运行、轮次、工具调用各是一根按事件类型着色的色条，
  按住拖动框选一段时间，时间轴立刻缩放到这段、只画这段里的事件，下面也只显示与这段时间有交集的
  事件（可以继续往里拖）；点色条可以直接跳到轨迹里对应的那条事件并高亮（缩放保持不变），双击空白回到全景。
- **思考**：模型的思考（`thinking_delta`）单独记成一栏，画在回复前面、紫色左边框，默认折叠，
  不再被丢掉。
- **提示词**：每次运行单独记一条 `run.prompt`（这次交给模型的系统提示词原文），在运行头下面
  默认折叠着，展开能看到 persona／身份／场景那段到底怎么写的。
- **能看到什么**：一条请求一块，块里每次运行一块，运行里每一轮一段，轮里每次工具调用一个可展开的
  条目，分「参数 / 结果 / 详情」三段。每层都带耗时，失败的调用标红并写明原因。
- **补的话在哪**：干活时补的那句会并进它折进去的那次请求，正文里追加一行，不会显示成第二个任务。
- **密钥**：参数默认是遮着的（`apiKey` / `token` / `secret` / `password` / `authorization` / `cookie`
  这类键的值换成 `***`）。要读原文就勾「显示原文」，页面会带 `reveal=1` 重新请求一次。
- 细节（四层形状、因果边约定、为什么耗时是算出来的）见 [docs/traces.md](../docs/traces.md)。

### 12. 系统

- 版本 / Node / PID / 工作目录 / streams 目录。
- **日志**：级别 `debug|info|warn|error` 与**日志目录**（只接受文件夹路径，留空用默认的
  `~/.steve/logs`）。日志始终同时写 stderr，并按**小时**在目录下切分文件：
  `<dir>/<YYYY-MM-DD>/steve-<YYYY-MM-DD>T<HH>.log`（本地时间，目录按天分层）。级别
  **立即生效**，目录也立即切换（下一次写日志时创建目录与文件）。设置持久化到
  `~/.steve/admin.json` 的 `logLevel` / `logDir`，`--log-level` / `--log-dir` 可临时覆盖。
  路径不可写时只告警一次并退回 stderr，绝不影响进程。
- **角色设定**（`persona`）：用户自己的额外要求，叠加在内置提示词的身份层之后
  （`# 用户的额外要求`）。留空表示不加；清空会从 `admin.json` 删除该字段。保存后**从下一个
  turn 起生效**，不用重启、也不用开新会话：每个 turn 开始时会重新读一遍配置并替换提示词，
  历史消息保留。层级与场景说明见 README「系统提示词：四层组装」。
- **原始配置文件**：查看 `~/.steve/.env`、`~/.steve/admin.json`、`~/.steve/watch.json`、
  `~/.steve/mcp.json`（接口返回绝对路径，`?path=` 也接受裸文件名）。默认掩码 `API_KEY` / `SECRET` / `TOKEN` / `ENCRYPT_KEY` 一类值，
  勾选「显示敏感值」才返回原文。
- **重启服务**：`POST /admin/api/system/restart` 先回 `202`（按钮要立刻有反馈），再按服务是怎么起的
  分两种方式拉起新进程——`steve start` / `--supervised` 起的（有父进程看管）就以退出码 **75** 退出，
  父进程 300ms 后重新拉起；终端里直接 `steve-serve` 起的，就派生一个脱离终端的
  `steve-reload restart`（读 `~/.steve/run/steve-<port>.pid` → 停旧进程 → 起新进程）。两条路都不需要
  systemd / pm2 / docker，macOS、Linux、Windows 一样。页面随后每秒轮询 `/admin/api/system`，
  服务回来就提示「服务已重启」，60 秒没回来提示去终端跑 `steve status`。详见
  [README 的后台服务一节](../README.md#后台服务steve-start--stop--steve-reload)。

## API

所有接口返回 JSON；错误为 `{ "error": "..." }`。

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/admin` | 页面（无需 token） |
| GET | `/admin/api/overview` | 概览 |
| GET | `/admin/api/providers` | 供应商列表（掩码） |
| POST | `/admin/api/providers/models` | 拉取供应商的 `/v1/models`（返回 `models` 与带规格的 `items`） |
| POST | `/admin/api/providers/save` | 新增 / 编辑 `{provider:{id?,name,baseUrl,apiKey?,defaultModel,models,reasoning,images?,headers?,hosts?,requestSessionHeader?}}`，响应带 `sentHeaders` 预览 |
| POST | `/admin/api/providers/delete` | 删除 `{id}` |
| POST | `/admin/api/providers/activate` | 激活 `{id}` |
| GET | `/admin/api/gateways` | 网关状态（`feishu` 与 `wechat`） |
| POST | `/admin/api/gateways/save` | 保存 `{feishu:{appId?,appSecret?,verificationToken?,encryptKey?,apiBase?}}` 或 `{clear:true}` |
| GET | `/admin/api/gateways/wechat` | 微信 ClawBot 登录状态 `{status:{enabled,loginConfigured,ownerId?,botId?,loginTime?,willAnswer,allowList,sessionFile,note?}}`（从不返回 token） |
| POST | `/admin/api/gateways/wechat/login` | 第一步：取一张二维码，**立即返回** `{ok,qr:{image,key},expiresInMs}`（`image` 是 `data:image/png;base64,…`，直接给 `<img src>`）；已有一次登录在进行时返回 409 |
| GET | `/admin/api/gateways/wechat/login/status` | 第二步：查一次扫码状态（长轮询，最多挂 40s）→ `{state:"waiting",qr}` / `{state:"expired",qr}`（已换新码）/ `{state:"confirmed",login:{ownerId,loginTime,restartRequired,willAnswer},status}`；超时 410，没有进行中的登录 409 |
| POST | `/admin/api/gateways/wechat/login/cancel` | 放弃登录并释放锁 → `{ok,cancelled}`（关弹窗时调用，否则下一次点扫码会被 409 挡住） |
| POST | `/admin/api/gateways/wechat/logout` | 删除 `~/.steve/wechat.json`（幂等）→ `{ok,restartRequired,status}` |
| GET | `/admin/api/search` | 联网搜索：`{providers:[{id,label,keyless,envKey?,hasKey,signup?,blurb}],keyless,active,requested,pinned}` |
| POST | `/admin/api/search/save` | 保存 `{tavily?,exa?,brave?,provider?}`（留空保持不变）或 `{clear:"<provider>"}` |
| POST | `/admin/api/search/test` | 用某 provider 发一次真实查询 `{provider,query?,key?}` → `{ok,count,elapsedMs,sample}` |
| GET | `/admin/api/schedules` | 定时提醒：`{ok,file,problems,counts:{total,upcoming,past},reminders:[{name,kind,cron,timezone,prompt,at?,targetStream,channel,key,lastFiredAt?,lastError?,nextAt,description}],restartRequired:false}` |
| POST | `/admin/api/schedules/save` | 保存 `{name,cron,timezone?,prompt}` → `{ok,restartRequired:false}`；坏 cron / 空内容返回 400 `{ok:false,error}`；**立即生效** |
| POST | `/admin/api/schedules/delete` | 删除 `{name}` → `{ok,restartRequired:false}`；删不存在的是 404 `{ok:false,error}` |
| POST | `/admin/api/schedules/run` | 立即运行 `{name}` → `{runId,streamId}` |
| GET | `/admin/api/system` | 系统信息与配置文件列表 |
| GET | `/admin/api/permissions` | `{level,directories,levels,blockedCommands,cwd}`：当前等级、目录、三档文案与危险命令清单 |
| POST | `/admin/api/permissions/save` | `{level,directories:[{path,enabled}]}` → `{ok,restartRequired:false,level,directories,roots}`；**立即生效** |
| GET | `/admin/api/approvals` | `{ok,pending:[{id,createdAt,toolName,summary,preview,args}]}` |
| POST | `/admin/api/approvals/answer` | `{id,choice}`，`choice` 为 `allow_once`/`allow_always`/`deny`；已结算返回 404 |
| GET | `/admin/api/mcp` | `{ok,file,problems,servers:[{name,entry,status}]}`：配置文件路径、读不动的条目、每个 server 的声明与连接状态（`status.status` 为 `connected`/`failed`/`unsupported`/`skipped`，带 `tools` 与 `error`） |
| POST | `/admin/api/mcp/save` | `{servers:[{name,entry:{command,args?,env?,timeoutMs?}}]}` → `{ok,restartRequired:false,file,problems,servers}`；**立即生效**，缺 `command` / 空名字返回 400，坏条目里其余照常保存 |
| GET | `/admin/api/skills` | `{ok,dir,skills:[{name,description,dir,bodyBytes,files,problem?}],problems}` |
| GET | `/admin/api/skills/body?name=<名字>` | `{ok,name,description,body,files}`：正文与附件清单；找不到返回 404 `{ok:false,error}` |
| POST | `/admin/api/skills/save` | `{action:"save",name,description,body}` 或 `{action:"delete",name}` → `{ok,restartRequired:false,dir,skills,problems}`；**立即生效**，名字非法 / 缺描述 / 缺正文返回 400 |
| GET | `/admin/api/memory` | 长期记忆：`{ok,dir,file,profileFile,profile,facts:[{id,text,tags,pinned,createdAt,updatedAt}],problems}`；与模型的 `remember` / `recall` / `forget` 读写同一份文件 |
| POST | `/admin/api/memory/save` | `{action:"save",text,tags?,pinned?,id?}` / `{action:"delete",id}` / `{action:"pin",id,pinned}` / `{action:"profile",profile}` → `{ok,restartRequired:false,…同上}`；**下一条消息生效**，空内容 / 未知 action 返回 400 |
| GET | `/admin/api/bindings` | 会话绑定：`{ok,file,bindings:[{surface,channel,key,streamId,updatedAt,stream}],streams:[{streamId,title,…}]}`；`stream` 是日志摘要，找不到为 `null` |
| POST | `/admin/api/bindings/save` | `{action:"new",channel,key,title?}` / `{action:"bind",surface\|channel+key,streamId}` / `{action:"unbind",surface}` → `{ok,restartRequired:false,…同上}`；非法 surface / 不存在的会话 400；**下一条消息生效** |
| GET | `/admin/api/extensions` | pi 扩展：`{ok,dir,extraPaths,extensions:[{name,file,source,enabled,status,error?,bytes,mtimeMs,tools,commands,hooks,unsupported}]}` |
| GET | `/admin/api/extensions/source?name=<文件名>` | `{ok,name,source,file,bytes,editable,content}`：磁盘上的源码；找不到返回 404 |
| POST | `/admin/api/extensions/save` | `{action:"import",filename,source}` / `{action:"install",spec}` / `{action:"toggle",name,enabled}` / `{action:"delete",name}` → `{ok,restartRequired:false,…列表}`；**立即重载**，路径穿越 / 非法文件名 / 非 npm 包名 400，外部目录的扩展不能启停或删除 |
| GET | `/admin/api/traces?streamId=<id>&from=<seq>&reveal=0\|1` | 一条请求的完整链路 `{ok,streamId,requests,runs…,summary,summaryLine,masked,events}`；不带 `streamId` 时返回 `{ok,streams,channels}` 供页面挑会话；**默认脱敏**，`reveal=1` 才给参数原文；非法 id 400、会话不存在 404 |
| POST | `/admin/api/system/save` | `{logLevel?,logDir?,persona?}`；`persona` 传空串即清除 |
| GET | `/admin/api/files?path=...&reveal=0\|1` | 读取白名单配置文件 |
| POST | `/admin/api/system/restart` | 重启：回 202 `{ok,restarting}`，随后由看管进程或 `steve-reload` 拉起新进程 |

```bash
TOKEN=...
curl -s -H "Authorization: Bearer $TOKEN" http://127.0.0.1:8892/admin/api/overview
curl -s -H "Authorization: Bearer $TOKEN" -H 'content-type: application/json' \
  -d '{"logLevel":"debug"}' http://127.0.0.1:8892/admin/api/system/save
```

## 安全与边界

- 只在回环地址无 token 时开放；`--host` 非回环必须给 token（原有规则不变）。
- 页面/接口都不会把明文 secret 发到浏览器（除显式 `reveal=1`）；API Key 写入后无法从
  列表读回，只能重填或看文件。
- 后台只做配置管理，不提供「删除流 / 直接执行任意命令」之类的高危操作；流内容仍通过
  `/streams` 系列接口访问。
- 重启会中断进行中的 run；有长任务时建议手动挑时间。
- 定时提醒是**单进程内存调度**（与 watch 引擎一致），进程退出期间错过的触发不会补跑
  （触发引擎会记 `watch.dedupe{reason:"missed"}`）；需要严格准点请交给外部调度器调
  `POST /streams/:id/messages`。
