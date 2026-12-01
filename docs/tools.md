# 本地工具

`read_file` / `write_file` / `edit_file` / `glob` / `grep` / `run_command` —— 由内置插件 `local-tools` 按会话策略注册（Tier 1），入口层不再直接使用。

权限与审批单独一页：[permissions.md](./permissions.md)。编码规则见 [specs/05-permissions-and-tools.md](../specs/05-permissions-and-tools.md)。

`pi-agent-core` 只提供工具的**形状**（`AgentTool` + 参数校验 + 执行 + 结果回灌），**不带任何内置工具**；内置的 read/write/edit/bash 属于 `pi-coding-agent`，而本仓库刻意不依赖它。所以本地工具在 `src/features/tools/local-tools.ts` 自己实现：

| 工具 | 说明 | 需要批准 |
| --- | --- | --- |
| `read_file` | 读 UTF-8 文本（行号区间、截断标记、二进制拒绝）；图片文件在模型支持视觉时以 image 内容返回（默认上限 4 MiB） | 否 |
| `glob` | `src/**/*.ts` 这类模式列文件（跳过 .git/node_modules/dist 与隐藏项） | 否 |
| `grep` | 正则搜内容，返回 `path:line: text`，可用 `glob` 过滤文件名 | 否 |
| `write_file` | 建目录 + 覆盖写 | **是**（带 diff 预览） |
| `edit_file` | 精确替换，要求唯一匹配，否则报错让模型补充上下文 | **是**（带 diff 预览） |
| `run_command` | `sh -lc` 执行，带超时与输出上限 | **是** |

审批不是盲批：功能层会算出**将要发生什么**（`src/features/tools/preview.ts`），两端各取所需——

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
- ③ 不是"什么都允许"：会毁灭机器的命令在任何等级下都被拒绝，而且不是提问，是**直接拒绝**（`permission` 闸门里这一步在 `mode === "allow"` 之前，`--permissions allow` 也绕不过去）。判据在 `src/features/policy/access.ts` 的 `DESTRUCTIVE_RULES`，控制台会把同一份清单列出来：删根、`--no-preserve-root`、格式化/分区（`mkfs`、`fdisk`、`diskpart`、`format X:`）、往裸设备写（`dd of=/dev/...`、`> /dev/sda`）、删系统目录、fork bomb、`kill -1` / `killall -9`、关机重启、`chmod -R 777 /`、`shred` / `wipefs`、Windows 的 `rd /s C:\`、`cipher /w`。命令先按 `&&` `||` `;` `|` 换行切段再匹配，所以 `grep -r "rm -rf /" docs` 这种**只是提到**的不会被误伤。

### 申请长什么样

工作区外写触发后，请求挂在审批中心（`src/features/approval/broker.ts`），同时推给已经跟它说过话的飞书会话与微信用户（`src/features/approval/channels.ts`），三处任选其一回答：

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
| `src/features/policy/access.ts` | 等级、目录、`classify`（这次调用该不该问）、`destructiveReason`（危险命令判据） |
| `src/features/policy/permissions.ts` | 权限闸门：危险命令 → 策略拒绝 → 等级 → 工具声明 → `allow_always` 缓存 |
| `src/features/approval/broker.ts` | 待审批队列：挂起 promise、超时拒绝、幂等回答 |
| `src/features/approval/channels.ts` | 把申请推到飞书/微信，并把回复解析成选项 |
| `src/entries/admin/routes.ts` / `admin/page.ts` | 控制台 API 与「权限与审批」页面 |
| `src/entries/serve.ts` | 串起来：读 `admin.json` 建策略、按会话记住渠道、收到回复后 `answer` |

## 实现位置

实现：`src/features/tools/local-tools.ts`（按 fs / search / exec 拆分待做）。注册：`src/extensions/builtin/local-tools.ts`。
