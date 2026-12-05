# 接下来

按 [插件化判据](../specs/02-plugins.md) 排出的顺序。改状态时只改这里，不要在别处另抄一份。

按上面的判据，当前该做的顺序是：

| # | 做什么 | 依据 | 状态 |
| --- | --- | --- | --- |
| 1 | 给插件 API 补会话策略（`workspace.{roots,access,shell}`、`session.model.supportsImages`） | 判据 ①②：本地工具变体真实存在、两个入口各装配一遍 | ✅ 已做 |
| 2 | 本地工具变成 Tier 1 内置插件，入口只发布策略 | 同上；也是唯一的 dogfooding 检验 | ✅ 已做（它当场暴露了一个真 bug：插件工具的声明在进运行时被丢掉） |
| 3 | `registerTool({ override: true })`：显式替换宿主工具 | 同名冲突已规则化（前端优先 + 记日志），但"故意替换"还没有出口 | 待做 |
| 4 | 拆超长文件：`runtime.ts` / `acp/session.ts` 已在 S0 拆分；`web-tools.ts` 1365 行拆成 4 个文件（503 / 366 / 153 / 429）；`features/tools/local-tools.ts`（>500 行）按 fs/search/exec 拆仍待做；`entries/admin/page.ts` 待拆 | 命名与目录一节的规模口径 | 部分完成 |
| 4b | 客户端工具也做成插件（需要 `ctx.client.{fs,terminal}`） | 判据 ①②：它俩现在仍写在协议层；但协议层是宿主，暂可接受 | 待定 |
| 5b | ~~消除前端重复配置~~ | 已完成：`modelInfo`/`workspacePolicy` 收进 `features/session/policy.ts`，env 解析收进 `extensions/discovery.ts`，CLI 不再重复实现插件命令 | ✅ 已做 |
| 5c | ~~CLI 会话持久化 + 显式续期~~ | 已完成：每次运行新 id、退出打印 `steve --resume <id>`、`--resume` 恢复；与 ACP 共用 `sessionRecord()` 与同一份 store | ✅ 已做 |
| 5 | 插件影响 system prompt 的契约（`contributePrompt`：限长、顺序、能否覆盖） | 先定契约再实现：这是提示词注入面 | 待定 |
| 5a | 技能的项目级来源（仓库里的 `.steve/skills`，与 `~/.steve/skills` 合并、仓库优先） | 个人技能已可用（[skills.md](./skills.md)），项目级技能还没做；多来源优先级要想清楚再动手 | 待定 |
| 6 | 能力补齐：MCP `http` 传输、`session/fork`、`session/resume` | 功能缺口，不涉及分层 | 待定 |
| 6a | 事件 → 研判 → 工单 → 执行器那一层（superagent 的 Eval / Ticket / Mandate / Subscription） | 它解决的是「多人、多来源、长期工单」的复杂度；个人 agent 只要「插话即生效、发完能走、结果会回来」，后者已做（`submit({onBusy:"steer"})` 折进进行中的运行 + [traces.md](./traces.md) 轨迹）。等真的出现多来源并行任务再谈 | 明确的未做 |
| 6b | 长期记忆：`~/.steve/memory` 的画像与事实、`remember` / `recall` / `forget`、自动注入、`/memory` 与控制台 | Personal Agent 的 P0：没有跨会话事实与偏好，每次 `/new` 都从零开始 | ✅ 已做（[memory.md](./memory.md)） |
| 7 | 真机验证：Windows | 平台语义已补齐（glob 根目录换回原生分隔符、MCP `taskkill /T`、`verify` 的 `npm.cmd`/`STEVE_HOME`/`taskkill`、`steve start/stop` 的 pidfile 与 `taskkill /T`），跨平台一节仍标注"未在真机验证" | 待真机 |

不做清单（避免反复讨论）：权限闸门、路径收敛、截断、会话存储、MCP 客户端实现、ACP 客户端工具 —— 见「决策记录」的理由。
