# 规范 05：工具与安全

> 级别：**强制**
> 适用：新增工具、修改权限闸门、改路径处理
> 关联：[04-error-handling.md](./04-error-handling.md)、[06-tools-and-security.md](./06-security-and-hygiene.md)、[docs/permissions.md](../docs/permissions.md)

## 1. 工具声明化

- 每个工具自己声明 `permission` / `metadata` / `describe`（`features/tools/annotations.ts`），**核心工具与插件工具共用同一套**。
- 协议层与权限闸门「**先问工具，再兜底**」，不再维护工具名硬编码表。

## 2. 返回值与失败

- `execute` 成功：返回 `content`（回灌给模型）+ `details`（给 UI / 日志）。
- **失败一律 `throw`**：运行时把抛出的错误变成 `isError` 的工具结果；而返回的结果永远读作成功，所以把错误编码进 `content` 会被当成成功。`web-tools` 的失败路径就是这么修过来的（取消、超时、HTTP 状态、内网地址都是抛出的）。

## 3. 权限等级

- `permission: "auto"` **只给只读且无副作用**的工具（如 `web_search` / `web_fetch`）：查资料不改本机任何东西，每次都弹窗只会让模型不敢查。
- **例外：只写 `~/.steve/` 下该能力自己的状态文件**（提醒的 `reminders.json`、记忆的 `~/.steve/memory`）不算工作区副作用，可以 `auto`；不能借这个例外碰用户文件、其他能力的存储或外部服务。
- 只要工具有工作区或外部副作用，就必须声明 `permission: "ask"` **并实现 `describe`**。
- `auto` 不等于无约束：`web_fetch` 仍然自己做 SSRF 与大小时长限制。
- MCP 工具一律先问权限（它们能做的事和 server 一样多）。

## 4. 审批要给「将要发生什么」

- `describe` 返回 diff 预览：CLI 打彩色 diff，ACP 塞进 `session/request_permission` 的 `toolCall.content`。
- 审核界面必须展示**真实执行的策略**，而不是另一份文案。

## 5. 安全边界在核心，插件只能加约束

以下**不可被插件放宽**：

- 路径收敛（软链解析 + 大小写按平台）。
- 隐藏项跳过。
- 读文件与命令输出截断、命令超时。
- SSRF 防护（回环 / 内网 / 元数据地址拒绝）。

## 6. 不需要人类同意的拒绝

审批之外还有一层：毁灭性系统命令（删根、格式化、写裸设备、关机…）**在任何权限等级下都被拒绝**，包括「完全权限」和 `--permissions allow`。判据集中在 `features/policy/access.ts` 的 `DESTRUCTIVE_RULES`，控制台展示的就是它执行的那份清单。

## 7. 新增一个有副作用的工具时，自检清单

- [ ] 有工作区/外部副作用（不是只写 `~/.steve/` 自己的状态）→ 声明 `permission: "ask"` 与 `describe`（有 diff 就给 diff）
- [ ] 所有失败分支走 `throw`，没有把错误塞进 `content`
- [ ] 涉及路径 → 走统一的收敛函数，不自己拼 `resolve()`
- [ ] 有网络请求 → 限大小、限时长、防 SSRF
- [ ] 在 `scripts/<能力>-test.mjs` 里覆盖「被拒」「越界」「超时」三条路径
