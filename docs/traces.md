# 执行轨迹

一条消息发出去以后，模型做了什么、调了哪些工具、每个工具吃什么、回来什么、哪一步失败的——
这些都**已经**写在会话日志里了（[stream-log](../src/features/session/stream-log.ts)）。执行轨迹做的是
把同一批事件重新组织成一棵树，让人（而不是程序）看得懂。

不新增数据模型，不埋点，不额外存储：`buildTrace` 是事件的纯函数，读一次日志就能画出整条链路。

## 1. 形状：四层

```
请求 (TraceRequest)          ← 一条 user.message，或者一次 trigger.fired
  └─ 运行 (TraceRun)         ← 一次 run.started … run.settled
       └─ 轮 (TraceTurn)     ← 一次 turn_start … turn_end（一次模型请求）
            └─ 工具 (TraceToolCall)  ← tool_start … tool_end
```

后台「🧭 执行轨迹」页按这个顺序自上而下画；`GET /admin/api/traces?streamId=…` 返回的就是这个结构。

一次运行可以有多轮：模型先要工具，工具跑完再要一次模型请求。一次请求也可以有多轮运行
（比如后台 `/run` 之后再补一句），`steerOf` 把补进来的那句话并回它折进去的那次请求，所以
「我补了一句」不会显示成第二个任务。

## 2. 因果边：`causeId`

每条事件都可以带 `causeId`，指向**引发它的那条事件的 seq**。有了它，轨迹不用靠「seq 相邻」猜
从属关系——那样在并发、重试、后台 run 交织的时候会猜错。

现在的约定（`src/features/agent/worker.ts`）：

| 事件 | `causeId` 指向 |
| --- | --- |
| `turn_start` | 这次运行的 `run.started` |
| `tool_start` / `tool_end` / `tool_update` | 它所在那一轮的 `turn_start` |
| `run.turn.settled` | 那一轮的 `turn_start` |
| `run.prompt` | 这次运行的 `run.started`（正文是这次交给模型的系统提示词） |
| `run.settled` / `run.failed` / `run.cancelled` / `run.cancel_requested` | 这次运行的 `run.started` |
| 折进来的 `user.message` | 这次运行的 `run.started`（另有 `steerOf: runId`） |

`run.started` 上的 `inputCause` 指向引发这次运行的 `user.message`（触发器引发的中文后台 run
指向 `trigger.fired`），这是树的根。

老日志没有 `causeId`：`buildTrace` 会回落到「最近一次打开的 run/turn」，能画出来的部分照画，
不会因为缺字段而整棵树空掉。

## 3. 耗时

不额外存一个 `durationMs` 字段——多一份数据就多一处会漂移的地方。耗时一律由事件的 `ts`
相减得出：

- 工具：`tool_end.ts - tool_start.ts`（还在跑的用「现在」减，并标 `status: "running"`）
- 一轮：`turn_end.ts - turn_start.ts`
- 一次运行：`run.settled.ts - run.started.ts`

`turn_end` 里的 `usage` / `contextTokens` 原样带出来，所以轨迹页能顺带看到这一轮花了多少 token。

## 4. 脱敏：默认遮，`reveal=1` 才给原文

轨迹天然会把工具参数原样显示出来——而参数里可能有 token、cookie、`Authorization`。
所以**脱敏在服务端做**，而且默认就是遮着的：

- 默认：每个工具调用的 `args` / `details` 过一遍 `redactSecrets`，键名形如
  `apiKey` / `token` / `secret` / `password` / `authorization` / `cookie` 且值是非空字符串时换成 `"***"`。
- 要在控制台看原文：勾「显示原文」，页面会带 `reveal=1` 再请求一次。
- 响应里的 `masked` 告诉页面现在是什么状态（`true` = 已脱敏）。

放在服务端而不是画的时候遮，是因为「遮」必须对任何读者都成立：页面可以改，接口不能。

## 5. 从哪进来

两种入口，对应两种查法：

- **手输 streamId**：`GET /admin/api/traces?streamId=<id>`。`POST /streams` 返回的、日志里看到的、
  ACP 会话里用的都是同一个 id。
- **从对话直接打开**：`GET /admin/api/traces`（不带 streamId）会返回 `streams` 列表、`channels`
  和 `history`——`channels` 是当前绑定过的飞书会话与微信用户（`channelsForTrace()` 在
  `src/entries/serve.ts`）；`history` 是每次绑定时额外记下的一行（`stream-history.json`，
  见 `src/features/channel/stream-history.ts`），所以 `/new` 换走之后的旧会话仍然留在下拉里，
  按渠道分组、按时间倒序。页面把「这个飞书对话」映射成 streamId，不用人去算哈希。

`?from=N` 只取 seq ≥ N 的部分，流很长时从「这次请求的第一条事件」开始读，不必扫全量。

## 6. 错误路径

| 情况 | 结果 |
| --- | --- |
| `streamId` 含非法字符 | 400，`streamId 只能由字母、数字、下划线和短横线组成` |
| 会话不存在 | 404，`没有叫 <id> 的会话` |

两条都是 `{ ok: false, error }`——页面靠 `ok` 判断，400/404 不会被当成成功载荷渲染。

## 7. 后台页面

「🧭 执行轨迹」页（`src/entries/admin/page.ts`）：

- 顶部：手输 streamId、从对话打开的下拉（按飞书／微信分组，含绑定过但已经被 `/new`
  换走的历史会话）、「刷新」、「显示原文」开关。
- **时间轴**：一条请求、一次运行、一轮、一次工具调用各画成一根色条，按开始时间排在三条轨道上
  （用户／触发器在上，思考与回复在中，工具与压缩在下），颜色见页面图例。按住轨道横向拖动可以
  框选一段时间：时间轴本身缩放到这段（再拖还能继续放大），下面只保留与这段有交集的事件；
  点一根色条会平滑滚动到轨迹里对应的那条事件并高亮一下（缩放保持不动），双击空白或点
  「清除筛选」回到全景。
- 主体：每条请求一块（左侧蓝色），块里每次运行一块（运行头下面默认折叠着这次交给模型的
  **系统提示词**，灰边框，「提示词 · 系统 N 字」），运行里每一轮一段，轮里先折叠着模型的
  **思考**（紫色边框，`<details>` 默认折叠），再是回复，最后每个工具一个可展开的
  `<details>`（参数 / 结果 / 详情三段，失败标红）。
- 状态徽章直接复用运行状态：运行中 / 完成 / 失败 / 已取消。

页面只负责画，判断都在服务端——这也是为什么 `buildTrace` 是个纯函数：换个前端也能直接用。

## 8. 代码位置

| 文件 | 职责 |
| --- | --- |
| `src/features/session/trace.ts` | `buildTrace` / `describeTrace` / `redactSecrets`，纯函数，不 import pi |
| `src/features/agent/worker.ts` | 写 `causeId`（`startSeq` / `turnSeq`）与 `steerOf` |
| `src/entries/admin/routes.ts` | `GET /admin/api/traces`，校验、切片、脱敏、补工具展示名 |
| `src/entries/admin/page.ts` | 「执行轨迹」页：时间轴、框选、按事件配色 |
| `src/features/channel/stream-history.ts` | 绑定过哪些会话（`~/.steve/stream-history.json`） |
| `src/entries/serve.ts` | `channels: channelsForTrace`、`streamHistory`、`toolDisplay` 注入 |
| `scripts/trace-test.mjs` | 65 项断言（serve 8979 / mock 8980） |
| `scripts/stream-history-test.mjs` | 18 项断言（去重、裁剪、坏文件容错） |

## 9. 明确没做的

- **没有 Eval / Ticket 那一层**（见 [roadmap](./roadmap.md)）：这里只记录「发生了什么」，
  不做「这件事该谁负责」。个人 agent 场景不需要工单，多人多来源的协作才需要。
- **不做实时推送**：页面是拉取式的，没有 `/traces` 的 SSE。轨迹是事后复盘用的，不是监控大盘。
- **不索引**：`buildTrace` 读整条流。会话很长时会慢，真到那时再谈倒排或分段缓存。
