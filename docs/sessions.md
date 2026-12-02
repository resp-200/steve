# 会话绑定（sessions）

聊天里的「会话」不是 chat id 的函数，而是一条可以改的绑定：**飞书群 / 微信用户（surface）
→ 绑定 → 会话（stream）**。这一页讲三层为什么这么分、`/new` 怎么换会话，以及后台怎么改。

## 1. 为什么不是「一个聊天一个哈希」

早期实现里 stream id 由 chat id 哈希出来（`feishu:oc_x` → 12 位十六进制），好处是零状态，
坏处是**没法换**：

- 聊天里发 `/new`，命令被 `runChatCommand` 截住，只清掉进程级 transcript，回复一句
  「Started a new conversation.」，下一条消息照样落回同一个哈希流；
- 两个渠道想接进同一个对话，只能改代码；
- 轨迹页想找「这个群现在在哪个会话」，要自己算哈希。

现在把「哪个聊天跟哪个会话说话」抽成一条记录，哈希只用来**生成默认会话**。

## 2. 三层

```
surface                binding                     session (stream)
feishu:oc_xxx   ──►   { streamId, updatedAt }  ──►  ~/.steve/streams/<id>.jsonl
wechat:wxid_yyy ──►   { streamId, updatedAt }  ──►  （同一条，或另一条）
```

- **surface**：`feishu:<chat_id>` 或 `wechat:<user_id>`，是整个系统里唯一的「谁在说话」。
- **binding**：`surface → streamId` 的持久记录，存在 `~/.steve/bindings.json`。
- **session**：事件日志（`stream.created` / `user.message` / `run.*` …），与 CLI、ACP、控制台
  用的是同一份。

两个 surface 绑同一个 `streamId`，它们就是同一个对话——上下文共享，不需要解析飞书的
`thread_id`，也不需要「主会话」概念。群聊按 `chat_id` 算一个 surface，所以「整个群一个会话」
是默认结果。

## 3. 文件形状

```json
{
  "version": 1,
  "bindings": {
    "feishu:oc_abc": { "streamId": "1f2e3d4c5b6a", "updatedAt": 1766000000000 },
    "wechat:wxid_x": { "streamId": "1f2e3d4c5b6a", "updatedAt": 1766000000000 }
  }
}
```

- 写入走 `.tmp` + rename，读坏/缺失都当「没有绑定」——服务照常起，聊天回到哈希会话。
- 第一次收到某个聊天的消息时自动绑定到它的哈希会话并落盘，所以后台一眼能看到「现在在哪」。
- `streamId` 只接受 `[A-Za-z0-9_-]{1,128}`；绑定不存在的流会被拒绝，不会悄悄建一条空会话。

## 4. 聊天里的命令

| 命令 | 行为 |
| --- | --- |
| `/new` | 以 chat 的哈希 id 为前缀新开一条流（`<base>-<时间36进制>`），立刻改绑，回复新 id；旧流不删 |
| `/sessions` | 列出最近 10 条（按更新时间），标出当前那条，给出序号 |
| `/resume <序号\|id>` | 切回：序号对应列表，id 支持完整值或 `-` 后缀；流不存在会拒绝 |

命令在 `answerFromChat` 之前处理，所以审批等待中也能响应；它们**不跑模型**。

控制台（`POST /streams/:id/messages`）里每条流就是一个会话，`/new` 只回复一句提示、不换流——
控制台的入口是流本身，换会话请到「会话」页。

## 5. 后台「🔗 会话」

- 列表：每个 surface 的 stream id、标题、更新时间；日志找不到时标「无日志」。
- 改绑：选聊天 + 目标会话（最近 10 条）；列表之外的旧会话可以直接粘 stream id → 改绑，
  下一条消息生效。
- 新建：填 chat id / user id（可选标题），新开一条并绑定。
- 解除：删绑定，下一条消息回到哈希会话。
- 接口：`GET /admin/api/bindings`、`POST /admin/api/bindings/save`，字段见
  [doc/admin.md](../doc/admin.md#10-会话)。

## 6. 和轨迹页的关系

「执行轨迹」的渠道下拉直接读绑定：列表里是绑定过的聊天，点开就是它当前的 stream；没有绑定
的进程内新聊天会补一条哈希 id。两边读的是同一份 `bindings.json`，不存在「页面显示 A、实际
写进 B」。

## 7. 边界

- `/new` 只换**这个聊天**的绑定，不删旧流、不清理模型上下文里的其他会话；会话隔离由绑定保证。
- 绑定不改变权限与审批：每次工具调用仍按当前等级裁决。
- 频道 ID 只是字符串，后台能填任意合法 id；填错不会报错，只会绑到一条没人说话的流——想确认
  对不对，看「更新时间」或用 `/sessions`。
- 微信/飞书的消息去重、图片、卡片等能力都在网关层，与绑定无关。

## 8. 代码与测试

- 存储：`src/features/session/binding.ts`（`openSessionBindings`、`surfaceFor`、`parseSurface`）。
- 网关：`src/entries/serve.ts` 的 `resolveChatStream` / `newChatStream` / `handleChatSessionCommand`、
  `bindingView` / `sessionAdminSave`；`channelsForTrace` 优先读绑定。
- 路由：`src/entries/admin/routes.ts` 的 `/admin/api/bindings` 两条。
- 页面：`src/entries/admin/page.ts` 的 `#view-sessions`。
- 测试：`scripts/bindings-test.mjs`（store + 控制台接口 + 页面）、`scripts/feishu-test.mjs` 的
  「C2. Session commands」段（`/new`、`/sessions`、`/resume` 真回调链路）。
