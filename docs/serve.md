# 常驻服务

`steve-serve` 是一个长驻进程：事件日志、运行执行器、watch 触发器与 HTTP/SSE 接口都在一个进程里，任何前端只要能发 HTTP 就能用，不要求编辑器或 ACP 客户端。

接口细节见 [doc/serve.md](../doc/serve.md)。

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

管理后台在 `GET /admin`：一个内嵌的单文件页面（无前端构建、无新依赖），覆盖**概览**（版本/运行时长/当前模型来源/网关状态）、**模型供应商**（增删改 + 一键激活，**保存和切换都在下一条消息生效，不需要重启**）、**网关**（飞书 `FEISHU_*`，其余留架子）、**定时任务**（写 `~/.steve/watch.json` 的 cron 触发器，可立即运行一次）、**系统**（日志级别热更新、日志文件、原始配置文件查看/掩码、重启服务）以及日/夜间主题。接口在 `/admin/api/*`，与其它接口共用 Bearer token（页面本身免 token）。**重启按钮**先回 202 再动手，具体谁去拉起新进程见下一节的「重启」；页面随后每秒轮询 `/admin/api/system`，服务回来了就提示「服务已重启」（60 秒没回来会提示用 `steve status` 去终端确认）。详见 [`doc/admin.md`](../doc/admin.md)。

watch 触发命中后，引擎追加 `trigger.fired` 与 `[watch:<name>] …` 开头的输入，常驻进程把它交给 worker 以 `background` 模式执行；后台 run 遇到需要审批的工具会挂起为 `approval.pending`，由 `POST /streams/:id/approvals` 放行，默认 10 分钟超时按拒绝处理。详见 [doc/serve.md](../doc/serve.md)。

**飞书机器人**（可选）：配置 `FEISHU_APP_ID` / `FEISHU_APP_SECRET` 后，`steve-serve` 默认用**长连接**（WebSocket）主动连飞书接收事件——不需要公网地址、回调 URL 或 Verification Token；把飞书开放平台的事件订阅方式设为「长连接」即可。也可用 `--feishu-mode http`（或 `FEISHU_MODE=http`）切回旧的回调模式（此时需要 `FEISHU_VERIFICATION_TOKEN`，可选 `FEISHU_ENCRYPT_KEY`），进程会挂上 `POST /feishu/events`。两种方式都把飞书私聊/群聊消息映射到一条事件流并跑 worker，回答通过 Open API 回复到原消息线程（需要时 agent 可用 `send_feishu_card` 发结构化卡片）；一个 chat 固定一条流，按 `event_id` 去重，`--no-feishu` 可关闭。设置步骤见 [doc/serve.md](../doc/serve.md#飞书机器人)。 凭证只要写在 `~/.steve/.env` 里即可：`steve-serve` 启动时自己读这份文件（真实环境变量优先），控制台「网关」页保存后重启服务生效，页面会显示「未启动（保存后需重启服务）」直到重启完成。

**微信 ClawBot**（可选）：先扫码登录一次——终端里跑 `steve-wechat` 扫终端里的二维码，或者在管理后台「网关 → 微信 ClawBot → 扫码登录」扫网页里的弹窗二维码，两种方式写的是同一个 `~/.steve/wechat.json`（权限 600）；之后每次 `steve-serve` 启动都会自动接上，收微信私聊消息并回复纯文本回答，`--no-wechat` 可关闭。**agent 有 shell 权限，所以默认只回答扫码的那个号**——别人给这个机器人发消息只会收到一句「只服务主人」；真要放开就在 `STEVE_WECHAT_ALLOW` 里列白名单。支持文字、图片与文件：图片解密后交给视觉模型，文件落在 `<工作区>/inbox/wechat/<日期>/` 并写进提示词；语音、视频会回一句「暂时只能处理文字、图片和文件」，不会静默吞掉。详见 [doc/serve.md](../doc/serve.md#微信clawbot)。

## 后台服务 `steve start` / `stop` / `steve-reload`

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

Windows 没有 systemd，也**没有 `SIGTERM` 可发**，所以这块是按平台语义分支的：停进程走 `taskkill /PID <pid> /T /F`（连 MCP server 这类子进程一起收），启动用 `detached: true` + `windowsHide: true` 得到"没有控制台、和 shell 不共命运"的后台进程。实现都在 `src/features/service/pidfile.ts`（pidfile 协议与停进程）、`src/entries/service.ts`（start/stop/status）、`src/entries/supervisor.ts`（看管循环与 reload）、`src/entries/reload.ts`（`steve-reload` 入口）。

## 相关代码

| 关注点 | 位置 |
| --- | --- |
| 常驻服务主体 | `src/entries/serve.ts` |
| `start` / `stop` / `status` | `src/entries/service.ts` |
| 看管循环与 reload | `src/entries/supervisor.ts` |
| pidfile 协议与跨平台停进程 | `src/features/service/pidfile.ts` |
| 触发器引擎 | `src/features/trigger/engine.ts` |
| 后台审批闸门 | `src/features/policy/approval.ts` |
