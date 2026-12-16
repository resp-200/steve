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

**收消息先点 OK**：飞书没有已读回执，收到消息后立即给原消息点一个 `OK` 表情（best effort，失败只记日志），让用户知道机器人已经拿到这条。

**@ 与发送者**：飞书消息正文里的 `@_user_1` 占位在交给模型前按 `mentions` 换成 `@<open_id>`（`mentions` 缺 open_id 时退回 `@<name>`）；`post` 富文本里的 `at` 元素也优先取 open_id。提示词会在消息正文前加一行 `[发送者 open_id: ou_…]`，方便模型区分同名的人。这些 open_id 只是给模型看的线索，不是权限凭据——用户可以在正文里伪造，真正的访问控制仍靠会话绑定与配置白名单。命令匹配（`/new`、审批数字、提醒等）使用去掉 @ 占位后的文本，所以群消息 `@bot /new` 仍能识别。

**出站附件**：`send_feishu_image` 与 `send_feishu_file` 两个按次注册的工具——先 `multipart` 上传素材（图片 10 MB、文件 30 MB），拿 `image_key`/`file_key` 再发消息；同样支持 `caption`，发成功后不再补文本。

**渲染是两套**：结构化回答（表格、标题、代码）走 `post`，散文走 `text`；含代码的卡片升到卡片 JSON 2.0 并把围栏拆成 `code_block` 元素，老租户拒绝 2.0（错误码 `200621`）时自动降级 1.0。

**去重与映射**：按 `event_id` 去重；chat 先查 `~/.steve/bindings.json` 的绑定，没有绑定才落到
由 chat id 哈希出来的确定性 stream，并把这条绑定写下来。所以同一个飞书会话默认还是同一个
stream，但 `/new`、控制台改绑、或把两个渠道绑到同一条流都能改变它（见
[sessions.md](./sessions.md)）。

**图片**：走 `messages/{id}/resources/{key}`，超过 2 MiB 按 Range 分块取回；`LLM_IMAGES=1` 才真的进 provider payload；日志里只存 `blob:<sha256>` 引用。

**引用**：回复/引用某条消息时回调带 `parent_id`，沿 `parent_id` 往上最多取 5 层，拼成 `[引用消息]` + 每行 `说话人：内容` 放进提示词（和 cc-connect 同一套读法）。text/post/file/image 都认，卡片（interactive）会递归抽出 `text`/`content`/`title` 里的可读字符串；被引用的图片会下载下来随这一轮一起交给模型（与消息自带的图片同一套白名单/10 MB 校验，模型不支持图片时只跳过图片）。拉不到的层只记日志，不影响这一轮。

**文件**：`message_type: "file"` 的内容是 `{file_key, file_name}`，同样从 resources 端点按 `type=file` 取回，
写到 `<工作区>/.steve-inbox/feishu/<日期>/<文件名>`（重名自动加序号），然后把路径写进这一轮的提示词——
文件不进 provider payload，交给 agent 自己的 `read_file` / `run_command` 去读，50 MB 上限。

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

**收图**：type-2 `image_item` 的 `media.encrypt_query_param` 指向 CDN 密文，key 可能是 `image_item.aeskey`（裸 hex）
或 `media.aes_key`（base64，可能套着一层 hex），`decodeMediaKey` 三种都认；`GET .../c2c/download?encrypted_query_param=…`
取回后用 AES-128-ECB 解密，按文件头判 png/jpeg/gif/webp，再走和飞书同一套 `checkImages`（白名单 + 10 MB）。

**收引用**：item 上的 `ref_msg` 带 `title` 与被引用 item，文字引用会拼成 `[引用消息] <原文>` 放进这一轮提示词；图片/文件引用只有标题摘要。
引用**机器人自己的消息**时，iLink 只给被引用消息的 `msg_id` 和创建时间、不带正文（已实测），这一轮提示词会写
`[引用消息（微信只传来引用指针，没带被引用内容）]`，让模型知道有引用、但不要假装读过原文。

**收文件**：type-4 `file_item` 带 `media`、`file_name`、`len`，同样解密后写到
`<工作区>/.steve-inbox/wechat/<日期>/<文件名>`，提示词里告诉 agent 路径；和发图共用 `media.ts` 的 key/加解密实现。

**发文件**：同一条链路，只是 `getuploadurl` 的 `media_type` 是 3、item 是 type-4 `file_item`（带 `file_name` 与明文 `len`，不带 `mid_size`），上限 50 MB；工具 `send_wechat_file`。

**发图**：三步，最后一步才是 `sendmessage`——先向 `getuploadurl` 要一个一次性 CDN 槽位（带上明文的 md5、大小和 16 字节 hex key），本地 AES-128-ECB + PKCS7 加密后 POST 到 CDN，再用响应头 `x-encrypted-param` 拼出 type-2 图片 item。入口在微信消息触发的 run 里挂一个 `send_wechat_image` 工具（和 `send_feishu_card` 一样按次注册，只能回给这条消息的会话），发成功之后不再补发文本回复；有 `caption` 时先发文字再发图，因为协议里一条消息放一个 item。图片校验复用 `src/model/image.ts` 的白名单和 10 MB 上限，另外要求落在工作区内。

## 共同的约定

- **渠道层不做业务判断**：要不要回复、回什么，全部走功能层的流与 worker；协议层只做「翻译」。
- **图片走同一条缝**：格式白名单、10 MB 上限在 `src/model/image.ts`，命令行 / 飞书 / 微信 / ACP 共用。
- **文件落工作区**：聊天里收到的文件不塞进模型上下文，而是存到 `<工作区>/.steve-inbox/<渠道>/<日期>/` 并把路径写进提示词，agent 用文件工具自己读。
- **收件目录自动清理**：serve 启动后每 6 小时扫一次 `.steve-inbox`，删掉 14 天前的文件、顺手删空的日期/渠道目录（`src/features/channel/inbox.ts`）；单次 `readdir` 遍历，成本跟收到的文件数成正比，不常驻定时器、不留索引。
- **审批三处可答**：控制台、飞书、微信都能回答同一个审批（`src/features/approval/broker.ts` + `src/features/approval/channels.ts`），见 [permissions.md](./permissions.md)。
- **stdout 纪律**只约束 stdio 模式的 ACP；渠道进程的日志照常走 `~/.steve/logs`。
