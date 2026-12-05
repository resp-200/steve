# docs —— 模块详细文档

本目录放**各模块的详细功能介绍**：它做什么、怎么用、有哪些配置、实现上容易踩的坑。
项目整体介绍见 [README](../README.md)；编码规范见 [AGENTS.md](../AGENTS.md) 与 [specs/](../specs/)；
面向使用者的专题操作手册见 [doc/](../doc/README.md)。

## 索引

| 文档 | 主题 | 主要内容 |
| --- | --- | --- |
| [architecture.md](./architecture.md) | 架构与数据流 | 五层分层、目录地图、一次对话的完整数据流 |
| [agent-core.md](./agent-core.md) | 内核与模型接入 | `createKernelAgent`、`StreamFn`、系统提示词四层、失败重试、上下文窗口与压缩 |
| [cli.md](./cli.md) | 终端 CLI | REPL、单次提问、slash 命令、续期 |
| [tools.md](./tools.md) | 本地工具 | 读 / 写 / 改 / 搜 / 跑命令；路径收敛、截断、超时、diff 预览 |
| [permissions.md](./permissions.md) | 权限与审批 | 三档等级、审批申请的形状、不弹窗的原因、实现位置 |
| [skills.md](./skills.md) | 技能 | `SKILL.md` 的格式、渐进式披露、热部署、`skill` 工具与 `/skills`、控制台增删改 |
| [memory.md](./memory.md) | 长期记忆 | `~/.steve/memory` 的画像与事实、`remember` / `recall` / `forget`、自动注入的挑选与体积、`/memory`、控制台、隐私边界 |
| [sessions.md](./sessions.md) | 会话绑定 | surface → stream 的持久绑定、聊天里的 `/new` `/sessions` `/resume`、后台改绑与跨渠道共享 |
| [traces.md](./traces.md) | 执行轨迹 | 一条请求 → 运行 → 轮 → 工具、因果边、耗时、参数脱敏与 `reveal=1`、控制台怎么查 |
| [reminders.md](./reminders.md) | 定时提醒 | `~/.steve/reminders.json`、聊天里说「10 分钟后提醒我」、到点投递回原渠道、热部署与控制台 |
| [web-tools.md](./web-tools.md) | 联网能力 | `web_search` / `web_fetch`、搜索厂商、SSRF 与限制 |
| [plugins-and-mcp.md](./plugins-and-mcp.md) | 插件与 MCP | 插件发现、四类钩子、三类贡献；MCP server 接入与工具映射 |
| [pi-extensions.md](./pi-extensions.md) | pi 扩展 | 为 pi 写的扩展怎么被加载、支持面与未实现名单；后台导入、从 npm 安装、源码查看、启停与热重载 |
| [acp.md](./acp.md) | ACP 服务端 | 启动、传输、协议 ↔ pi 映射、会话持久化、打包分发、测试与抓包 |
| [serve.md](./serve.md) | 常驻服务 | `steve-serve` HTTP/SSE、watch 触发器、后台审批；`steve start/stop`、退出码 75 |
| [channels.md](./channels.md) | 消息渠道 | 飞书机器人（回调 / 长连接 / 卡片）与微信 ClawBot |
| [personal-agent.md](./personal-agent.md) | Personal Agent | 事件总线、运行执行器、状态折叠、按受众投影、主动 Watch（技术方案与实施记录） |
| [personal-agent-lessons.md](./personal-agent-lessons.md) | 踩坑与解法 | 进程/配置/会话/无人值守/可观测/渠道/扩展/发布八类真实故障的根因、修法与检查清单 |
| [decisions.md](./decisions.md) | 决策记录 | 「看起来可以更简单但没这么做」的决定：决策 / 原因 / 代价 |
| [roadmap.md](./roadmap.md) | 接下来 | 按插件化判据排出的待办与状态 |

## 写文档的规矩

- 一个模块一页；页内只写这个模块的事，跨模块的约定写进 [specs/](../specs/)。
- 新能力 = 代码 + 本目录对应页 + 测试脚本，三件套缺一不算完成（[specs/09](../specs/09-docs-and-release.md)）。
