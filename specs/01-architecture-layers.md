# 规范 01：分层契约

> 级别：**强制**（`npm run arch:test` 机检）
> 适用：新增模块 / 新增能力 / 新增协议 / 任何一次跨目录 import
> 关联：[02-plugins.md](./02-plugins.md)、[04-error-handling.md](./04-error-handling.md)

## 1. 五层依赖，只向下

```
L1 entries/     ← 进程入口
L2 protocols/   ← ACP / HTTP-SSE / 飞书
L3 features/    ← 会话运行时、事件日志、权限、能力实现
L3′ extensions/ ← 插件宿主 + 内置插件（与 features 平级）
L4 kernel/      ← 唯一装配 pi Agent 的地方
L5 model/       ← pi-ai 对接
```

**只允许上层 import 下层，禁止反向。** 同层内可以互相引用。反向依赖意味着内核 / 功能层知道了协议，换个协议就得改内核。

## 2. 每条规则、为什么、谁检查

| 规则 | 为什么 | 检查 |
| --- | --- | --- |
| 只允许上层 import 下层，禁止反向 | 反向依赖意味着内核 / 功能层知道协议，换个协议就得改内核 | `arch:test` |
| 横向边只有两条：`features/{runtime,worker,agent-assembly}.ts → extensions/*`（必须 `import type`）；`extensions/* → features/{contract,events,tool-annotations,settings,trigger,environment}.ts`（或它自己的能力实现） | 插件宿主必须能被功能层调用；插件只能用「契约文件」里的词汇，不能碰运行时实现 | `arch:test` |
| `features/* → extensions/settings.ts` 只允许 `import type` | 同上 | `arch:test` |
| `protocols/` 与 `entries/` 零 `@earendil-works/*` | 协议层与入口层不认识 pi；换掉 pi 时这两层不用动 | `arch:test` |
| `@agentclientprotocol/sdk` 只出现在 `protocols/` | ACP 只是「一种」协议实现，不能渗进功能层 | `arch:test` |
| `new Agent({ ... })` 只允许出现在 `kernel/agent.ts` | 「接 pi 的位置」只有一处，CLI 与 ACP 客户端行为天然一致 | `arch:test` |
| `src/types.ts` 零依赖 | 它是跨层共享类型，不能变成隐性依赖源 | `arch:test` |
| 协议层拿工具 / 类型只走 `features/contract.ts` | 类型也走契约，别各自 `import` pi | 约定 |
| **pi 只出现在 `model/`、`kernel/`、`features/contract.ts`** | 换掉 pi 时改动面就这三处 | `arch:test` |
| **协议层不认识具体工具名**（只有 `protocols/acp/tools.ts` 定义客户端工具） | 工具名与参数形状属于工具自己的声明，协议层不该有分支 | `arch:test` |
| **能力实现只能被它的插件引用**（`features/local-tools.ts` 只被 `extensions/builtin/local-tools.ts` 用；一个能力拆成多个模块时模块之间可以互引） | 否则「能力都走插件」就是假的：入口又会知道它的参数 | `arch:test` |
| **入口不实现插件命令**（`entries/` 里不得出现 `case "/new"` 之类） | 两份实现必然漂移（CLI 的 `/help` 文本就曾漏掉 `/mcp`） | `arch:test` |

## 3. 四条「实现约定」

- **契约文件**：`features/contract.ts`（TypeBox / `AgentTool`）、`features/events.ts`（事件词表）、`features/tool-annotations.ts`（工具声明）、`extensions/api.ts`（插件契约）、`extensions/settings.ts`（插件交给控制台的设置面）——它们是层与层之间唯一的词汇表。`features/trigger.ts`（触发器 spec）与 `features/environment.ts`（环境快照）同样是纯类型 + 纯函数契约：插件要注册触发器、要读环境，但拿不到功能层的运行时装配。
- **事件词表是唯一的对外语言**：协议层与入口层只说 `features/events.ts` 里那套事件，不吐 pi 的原始事件，也不吐 ACP 专属事件。
- **内核是唯一的装配点**：`createKernelAgent()` 负责 systemPrompt、工具表、hooks 组合（含内置失败轮过滤 + 插件 `transformContext` 的顺序）。
- **错误编码进流**：`StreamFn` 不 throw，见 [04-error-handling.md](./04-error-handling.md)。

## 4. 动手前自检（新增东西时先问这三个问题）

1. **这属于哪一层？** 能力 → 功能层或插件；协议 → `protocols/`；模型接入 → `model/`。
2. **能不能做成插件？** 只有引导（`kernel/`、`model/`、`extensions/host.ts`）、边界（权限闸门、路径收敛、截断）、协议（`protocols/`、`entries/`）三件事进核心，其余都走插件 —— 详见 [02-plugins.md](./02-plugins.md)。
3. **加协议要不要动内核？** 不用：新协议在 `protocols/` 下加目录，新模型协议在 `model/` 里加分支（`streamFn` 按 `model.api` 路由）。

## 5. 代码地图（各层目录 → 职责）

| 层 | 目录 | 职责 |
| --- | --- | --- |
| L1 入口 | `src/entries/` | 进程入口：CLI（REPL / 单次提问 / slash 命令）、ACP 启动参数、常驻服务 `serve.ts`（流 + worker + watch + HTTP/SSE）、管理后台（`admin.ts` + 内嵌单页面 `admin-page.ts`） |
| L2 协议 | `src/protocols/` | ACP 服务端（`acp/`：传输、方法处理、`session/update` 映射、客户端执行的工具）、HTTP/SSE 基础层（`http/`）、飞书机器人（`feishu/`：回调解析 / 长连接 / Open API） |
| L3 功能 | `src/features/` | 会话运行时与策略：事件归一化、失败重试与回滚、权限判定、本地文件 / 命令工具、统计；会话状态 = 可追加事件日志（`stream-log.ts`）+ 折叠（`state-fold.ts`）；`projection.ts` 决定每类受众能看到什么；`worker.ts` 把「一条流 + 一次输入」执行成 run 生命周期；`trigger.ts` 把外部变化变成投递到流上的输入 |
| L3′ 拓展 | `src/extensions/` | 插件宿主 + **内置插件**（会话命令住在这里）；一切能力都通过插件贡献 |
| L4 内核 | `src/kernel/` | **唯一**装配 pi-agent-core `Agent` 的地方：streamFn、上下文净化、thinking 等级、hooks |
| L5 模型 | `src/model/` | pi-ai 对接：`.env` / `AppConfig`、`Model` 构造、`StreamFn`（协议路由 + 鉴权 + 错误编码进流） |

单文件逐条说明见 [docs/](../docs/README.md)；数据流图见 [README 的「架构一图」](../README.md#架构一图)。
