# 消息渠道（飞书 / 微信）

除了编辑器与终端，steve 还能挂在聊天机器人上。本页把两个渠道放在一起，是因为它们的结构完全一样：**L2 协议层**负责和外部世界说话（回调、长连接、签名、分片、登录），**L3 功能层**负责把消息变成一条流上的一次输入、再把回复送回去。

## 飞书机器人

| 关注点 | 位置 |
| --- | --- |
| 机器人主体：回调解析（challenge / 解密 / 签名 / 去重）、tenant token、消息回复 | `src/protocols/feishu/bot.ts` |
| 长连接 WebSocket（protobuf 帧 / ping / 分片 / ack） | `src/protocols/feishu/long-connection.ts` |
| 卡片构建（`send_feishu_card` 工具产出） | `src/model/feishu-card.ts` |
| 消息格式：markdown 检测、`post` 正文、纯文本降级、8000 字分块 | `src/model/feishu-markdown.ts` |
| `send_feishu_card` 工具（只能回给启动这次 run 的那条消息） | `src/features/tools/feishu-card.ts` |

**两种接入方式**

- HTTP 回调（`--feishu`）：需要公网可达，先验证 URL（challenge），回调免 Bearer token，3 秒内 ACK。
- 长连接（`--feishu-long`）：本机即可，靠 `appId` / `appSecret` 主动连；断线后重新发现并重连；凭证错误只尝试一次即停止（fatal），不影响 HTTP 服务。

**渲染是两套**：结构化回答（表格、标题、代码）走 `post`，散文走 `text`；含代码的卡片升到卡片 JSON 2.0 并把围栏拆成 `code_block` 元素，老租户拒绝 2.0（错误码 `200621`）时自动降级 1.0。

**去重与映射**：按 `event_id` 去重；chat 先查 `~/.steve/bindings.json` 的绑定，没有绑定才落到
由 chat id 哈希出来的确定性 stream，并把这条绑定写下来。所以同一个飞书会话默认还是同一个
stream，但 `/new`、控制台改绑、或把两个渠道绑到同一条流都能改变它（见
[sessions.md](./sessions.md)）。

**图片**：走 `messages/{id}/resources/{key}`，超过 2 MiB 按 Range 分块取回；`LLM_IMAGES=1` 才真的进 provider payload；日志里只存 `blob:<sha256>` 引用。

## 微信 ClawBot

| 关注点 | 位置 |
| --- | --- |
| iLink 协议：请求头 / `base_info`、消息解析、发送体、会话读写、谁能用机器人 | `src/model/wechat/client.ts` |
| 发图：`getuploadurl` 请求体、AES-128-ECB、CDN 上传、图片 item | `src/model/wechat/media.ts` |
| 轮询、扫码登录、`context_token` 回复、typing、`-14` 到期、游标、发图编排 | `src/features/channel/wechat.ts` |
| `send_wechat_image` 工具（只能回给启动这次 run 的那条消息） | `src/features/tools/wechat-image.ts` |
| 二维码编码器（byte 模式、纠错 L、版本 1–10、终端半块渲染，零依赖） | `src/features/channel/qr.ts` |
| 扫码登录入口 `steve-wechat`（`--status` / `--logout`） | `src/entries/wechat-login.ts` |

**认主**：无主人的登录只认第一条消息的发送者当主人，之后陌生人一律拒绝；白名单可放行。

**游标不丢消息**：只在服务端给了新 `buf` 时才推进；消息没有 id 时不退化成空串（否则会把后续消息全吞掉，这是修过的真 bug）。

**过期与失败**：`-14` 抛 `WechatSessionExpired` 并提示重新登录；网络失败重试而不是退出。

**发图**：三步，最后一步才是 `sendmessage`——先向 `getuploadurl` 要一个一次性 CDN 槽位（带上明文的 md5、大小和 16 字节 hex key），本地 AES-128-ECB + PKCS7 加密后 POST 到 CDN，再用响应头 `x-encrypted-param` 拼出 type-2 图片 item。入口在微信消息触发的 run 里挂一个 `send_wechat_image` 工具（和 `send_feishu_card` 一样按次注册，只能回给这条消息的会话），发成功之后不再补发文本回复；有 `caption` 时先发文字再发图，因为协议里一条消息放一个 item。图片校验复用 `src/model/image.ts` 的白名单和 10 MB 上限，另外要求落在工作区内。

## 共同的约定

- **渠道层不做业务判断**：要不要回复、回什么，全部走功能层的流与 worker；协议层只做「翻译」。
- **图片走同一条缝**：格式白名单、10 MB 上限在 `src/model/image.ts`，命令行 / 飞书 / ACP 共用。
- **审批三处可答**：控制台、飞书、微信都能回答同一个审批（`src/features/approval/broker.ts` + `src/features/approval/channels.ts`），见 [permissions.md](./permissions.md)。
- **stdout 纪律**只约束 stdio 模式的 ACP；渠道进程的日志照常走 `~/.steve/logs`。
