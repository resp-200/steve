# 定时提醒（Reminder）

「1 分钟后提醒我开会」「每天早上九点把待办念一遍」——这类话是个人助手里最常说的需求。它和定时任务（watch）不是一回事：**定时任务是在工作目录里跑一段固定的活，定时提醒是到点让人知道一件事。**

区别体现在三个地方：

- **来源**：提醒通常是人在聊天里顺口说的，不是提前写在配置文件里的。
- **出口**：提醒必须回到**说这句话的那个渠道**（谁问的提醒谁）。
- **时效**：提醒说「10 分钟后」就是 10 分钟后，重启了也不能丢。

## 一份数据：`~/.steve/reminders.json`

没有「聊天里的提醒」和「后台的提醒」两套东西。模型用工具写的、人在控制台填的、手改文件的，都是同一个文件里的同一行：

```json
[
  {
    "name": "reminder-mx4grcjz",
    "kind": "once",
    "cron": "36 17 1 12 *",
    "timezone": "Asia/Shanghai",
    "prompt": "开会",
    "targetStream": "reminder-reminder-mx4grcjz",
    "deliverTo": { "channel": "feishu", "key": "oc_xxx" },
    "createdAt": 1796120690490,
    "lastFiredAt": 1796120760000
  }
]
```

| 字段 | 说明 |
| --- | --- |
| `kind` | `once`（一次性）或 `cron`（重复）。也是人读的标签，真正生效的是 `cron` |
| `cron` | 五段 cron，到点的判断全靠它。一次性提醒是「把那一刻翻译成 cron」，见下 |
| `timezone` | IANA 名；缺省用本机时区 |
| `prompt` | 到点要 AI 做的事，就是那一刻的「用户消息」 |
| `targetStream` | 这条提醒自己的流（`reminder-<name>`），跑出来的东西都在这里 |
| `deliverTo` | **回到哪里**：`{ channel: "feishu" \| "wechat" \| "console" \| "local", key, contextToken? }` |
| `lastFiredAt` / `lastError` | 上一次触发时间 / 上一次投递失败的原因，控制台直接显示 |

同名再写一次就是覆盖；`createdAt` 保留最早那条，`deliverTo` 也保留——在控制台改提示文字不该把一条飞书提醒挪到控制台去。

### 一次性提醒为什么也要写成 cron

一次性提醒没有单独的 `at` 调度器，`parseReminderInput` 把「多久以后 / 哪一刻」算成 `at`，再用 `cronForInstant(at, timezone)` 翻成 cron，然后把**日、月**钉死：

```
0 9 1 12 *      ← 12 月 1 日 9:00
```

**只钉日期，不钉星期**。标准 cron 里日期和星期是「命中任一个」的或关系，两个都钉住的话一条一次性提醒会变成每周重复一次——这是真踩过的坑。`looksOneShot()` 也据此判断：月份段不含 `*` 就是一次性。

好处是重启之后不需要额外状态：进程起来重新读文件，把每条 `cron` 交给引擎算下一次，就重新武装了。

## 三条路都能建提醒

| 入口 | 走什么 | 记下什么 |
| --- | --- | --- |
| 聊天里直接说「1 分钟后提醒我开会」 | `readReminderSentence()` 在服务端解析，**不花模型轮次** | 当前渠道（飞书会话 / 微信用户 / 控制台流） |
| 模型调 `schedule_reminder` 工具 | `parseReminderInput()` | 当前渠道（工具从 `ctx.session.delivery` 读） |
| 控制台「定时提醒」页 | `POST /admin/api/schedules/save` | `console`，key 是 `reminder-<name>` |

聊天那句能被直接认出来的说法：`X 分钟后 / 半小时后 / 明天九点 / 每天早上九点 / 2026-12-01 18:30`，以及 `看提醒`、`取消提醒 <名字>`。认不出来就交给模型，模型手上有 `schedule_reminder` 工具。

三个工具（`src/extensions/builtin/reminder-tools.ts`）：

| 工具 | 参数 | 说明 |
| --- | --- | --- |
| `schedule_reminder` | `prompt` 必填，`in` / `at` / `cron` 三选一；可选 `plan`（工具名数组）、`deliver`（`surface` / `none`） | 失败一律 `throw`（带中文原因：不足 1 分钟、超过一年、时间已过去……） |
| `list_reminders` | — | 列出名称、下次触发、推送到哪 |
| `cancel_reminder` | `name` | 删掉一条 |

它们都在 `READ_ONLY_TOOLS` 里：提醒只是 `~/.steve/reminders.json` 里的一行，不算写工作区，所以不需要审批。

## 执行时不审批：所有工具都能用

定时任务是无人值守的后台运行，没人能半夜点「允许」，所以到点执行时**不弹审批**：

- `startWatchRun` 给 worker 传 `approvedTools: "*"`（`RunInput.approvedTools` → `RunAgentContext.approvedTools`），
  后台钩子遇到它就直接放行，不再走 `approvals`。
- `Reminder.plan` 保留为「这次任务预期用哪些工具」的说明，不再当白名单：留空也能用全部工具。
- 因审批不再是闸门，任务的边界改为**可核对**：每次运行都写执行记录，并且记录里带 `streamId`/`runId`，
  可以从「定时任务」页直接打开这次运行的轨迹（`/admin/api/traces?streamId=…&runId=…`）。

## 两种收尾：推回聊天，或者静默留记录

| 模式 | `deliverTo.channel` | 到点之后 |
| --- | --- | --- |
| 推送到聊天 | `feishu` / `wechat` | 结果推到 `deliverTo.key`（会话 ID）指定的聊天；**不绑 streamId**，换会话不会投递失败 |
| 静默执行 | `console` / `local` | 不推送，结果留在自己的流上，同时写一条执行记录 |

每次执行都写进 `~/.steve/reminder-runs.json`（每个任务最多留 20 条）：`status`（`delivered` / `kept` / `failed`）、
`summary`（这次做了什么）、`tools`（用了哪些工具）、`files`（写过的文件路径）、`detail`（投递结果）、`error`。
控制台「定时提醒」的「记录」按钮就是读它，所以静默任务也能回答「它昨晚到底干了什么」。

## 到点之后：跑一次，再把话说回原处

```
cron 到点
  └─ 引擎 append trigger.fired + user.message("[watch:<name>] <prompt>")
       └─ serve 订阅到这条消息 → worker.submit(stream, { text, append: false }, "background")
            └─ worker.wait(runId) → 读这条流 → 组织成回复文本
                 └─ deliverReminder(reminder, text, { feishu, wechat })
                      └─ 成功：写 lastFiredAt；失败：写 lastError，日志 `[reminder X] NOT delivered`
```

- **谁问的提醒谁**。`deliverTo` 在建提醒那一刻就定死了；飞书会话 id、微信的 `contextToken` 都记在里面。
- **微信需要 contextToken**。微信的被动回复有有效期，过期了只能报错（`no context token for that conversation (it has expired; message the bot once)`），这一条会落到 `lastError` 上让人看见，而不是静默失败。
- **控制台**：`channel: "console"` 的提醒没有外部出口，算作已送达——结果就在它自己的流里，控制台能看到。
- **错过就不补**：进程睡过了某个槽位（`now - scheduledAt > 60s`）记一条 `suppressed: "missed"`，不重放。一条 8 点的提醒 11 点才响没有意义，还可能和后面的提醒叠在一起。

### 引擎里那个 32 位定时器

`setTimeout` 的延迟是 32 位有符号整数，上限约 **24.8 天**；超过就溢出，Node 会把延迟改成 1ms 并打一条 `TimeoutOverflowWarning`。而 `nextCronTime` 会往后搜 366 天——「明年 12 月 1 日」这种槽位天然超限。

溢出之后的 1ms 回调会**不停地重新排**，把 CPU 占满、把真正的投递饿死，表现就是「到了点却什么都没发生」。所以 `scheduleCron` 不直接把剩余时间交给 `setTimeout`，而是走 `waitUntil()`：超过 `MAX_TIMER_MS` 就只睡一整段，醒来再算剩下多久。

## 热部署

跟技能、MCP 一样，没有「重新加载提醒」这一步：

- **改文件**：`watchFile(~/.steve/reminders.json)` 轮询 + `mtimeMs:size` 指纹去抖。提醒文件很小、只有一个，轮询比递归 watch 更省事也更可靠。
- **任何一条变化**：`loadReminders("file changed")` 重读整个文件 → 新增的 `register` 进引擎、消失的 `disarmRegistration` 掉、改了 `cron`/`timezone` 的先停再起。日志 `[reminder] file changed: N reminder(s) armed`。
- **控制台保存**：写完文件先记一次指纹（吞掉自己触发的 watch），再 `reloadReminders("console save")`。
- **重启**：启动时 `reloadReminders("boot")`，所有提醒重新武装，`lastFiredAt` 从文件里读回来。

## 控制台

「定时提醒」页（`#/schedules`）：列表给 名称 / 时间 / 下次触发 / 推送目标 / 上次结果，表单填 名称、cron、时区、到点要做的事。页面上那句「和聊天里说是同一份数据」不是文案修辞，是这份文件的所有权说明。

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/admin/api/schedules` | `{ ok, file, problems, counts: {total, upcoming, past}, reminders: [{ name, kind, cron, timezone, prompt, at?, targetStream, channel, key, lastFiredAt?, lastError?, nextAt, description }], restartRequired: false }` |
| POST | `/admin/api/schedules/save` | `{ name, cron, prompt, timezone? }`，坏 cron / 空内容一律 400 且 `ok: false` |
| POST | `/admin/api/schedules/delete` | `{ name }`，删不存在的是 404 + `ok: false`（措辞「没有叫「X」的提醒」） |
| POST | `/admin/api/schedules/run` | `{ name }`，立刻跑一次，202 + `{ runId, streamId }` |

没有接提醒的入口（老的 watch.json 模式）仍然返回 `schedules` 与 `watchFile`，页面做个回落。

## `/reminders` 指令

飞书、微信、HTTP 里发 `/reminders` 会列出所有提醒。和 `/mcp`、`/skills` 一样走 `runChatCommand()`，不花模型轮次。

## 代码位置

| 文件 | 管什么 |
| --- | --- |
| `src/features/reminder/schedule.ts` | 数据模型、文件读写、`parseReminderInput`、`cronForInstant`、`readReminderSentence`、`describeReminders` |
| `src/features/reminder/delivery.ts` | 投递抽象与三个渠道的送达结果（**从不抛错**，失败写进 `lastError`） |
| `src/extensions/builtin/reminder-tools.ts` | `schedule_reminder` / `list_reminders` / `cancel_reminder` 与 `/reminders` 命令 |
| `src/features/trigger/engine.ts` | cron 调度、`waitUntil()` 的分段等待、错过槽位的处理 |
| `src/entries/serve.ts` | 引擎接线、`startWatchRun()`（`approvedTools: "*"` + 执行记录 + 轨迹指针）、文件 watch、`handleReminderRequest()`、渠道记录（`deliverTo`） |
| `src/entries/admin/routes.ts` / `admin/page.ts` | 四条接口与「定时提醒」页（计划、推送方式、执行记录） |
| `scripts/reminder-test.mjs` | 41 项断言：建提醒（三条路）、到点真触发、投递、落盘、重启重武装、控制台增删改 |
| `scripts/reminder-plan-test.mjs` | 18 项断言：计划必须确认一次、静默任务落记录、计划内工具放行、计划外工具被拒 |

## 边界与已知限制

- **提醒只负责「叫醒 AI 说一句话」**，不保证说得好。说得不好是提示词与模型的事，不是调度的事。
- **微信 contextToken 过期就推不出去**，需要人先说一句话重新建立会话；失败原因写在 `lastError` 里。
- **执行记录每个任务保留最近 20 条**，再早的会被裁掉；文件总量由 `rememberRuns` 的人为上限兜底。
- **一次性提醒最长一年**，最短一分钟；上限 50 条（`REMINDER_MAX`）。
- **时间精度到分钟**。cron 本来就只到分钟，说「30 秒后」会被抬到下一分钟。
- **不做「工作日 / 节假日」日历**，需要就写多条 cron 或让提示词自己判断。
