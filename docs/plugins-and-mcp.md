# 插件与 MCP

插件是构建之外的独立 ES module；MCP server 由插件声明、核心负责连接。

**写插件**先读 [doc/plugins.md](../doc/plugins.md) 与 [specs/02-plugins.md](../specs/02-plugins.md)，本页讲插件与 MCP 在整体里是怎么接进来的。

插件是构建之外的独立 ES module，按约定发现：

| 位置 | 作用 |
| --- | --- |
| `~/.steve/extensions/*.mjs` | 全局（唯一的自动发现目录，与 cwd 无关） |
| `--extension <path>`（ACP）/ `STEVE_EXTENSIONS=a,b`（两端） | 显式指定 |
| `STEVE_DISCOVERY=off` / `--no-discovery`（ACP） | 只加载显式指定的插件，跳过上面的目录（CI、排查插件冲突时用） |

```js
// examples/extensions/git-status.mjs
export default function gitStatus(pi) {
  pi.registerTool({
    name: "git_status",
    description: "Show the git working tree status.",
    parameters: pi.Type.Object({ short: pi.Type.Optional(pi.Type.Boolean({})) }),
    execute: async (_id, params) => ({ content: [{ type: "text", text: (await pi.ctx.exec("git", ["status"])).stdout }] }),
  });
  pi.registerCommand({ name: "git-status", description: "git status --short --branch", run: async () => (await pi.ctx.exec("git", ["status", "--short", "--branch"])).stdout });
}
```

插件能挂的接缝（全部定义在 `src/extensions/api.ts`）：

| 接缝 | 语义 | 落到哪里 |
| --- | --- | --- |
| `on("tool_call")` | 返回 `{ block: true }` 直接拒绝这次工具调用 | pi 的 `beforeToolCall`（在权限闸门**之前**） |
| `on("tool_result")` | 改写工具结果（`text` / `details` / `isError`） | pi 的 `afterToolCall` |
| `on("context")` | 改写发给模型的消息数组 | pi 的 `transformContext`（在内置失败轮过滤之后） |
| `on("before_provider_headers")` | 就地改请求头（**同步**：streamFn 不能 await） | `src/model/stream.ts` 的 header 钩子 |
| `on("text_delta" … "turn_end")` | 观察归一化事件（`src/features/events.ts` 那套词表） | 功能层事件派发 |
| `registerTool` / `registerCommand` | 加工具、加斜杠命令 | 工具表；CLI 斜杠命令 + ACP `available_commands_update` |

**原则：插件优先（plugin-first），而不是插件唯一。** 一切**能力**都由插件贡献；核心只保留三件不可插件化的东西（判据与 Tier 划分见「约定与规范」第 2 节）：

| 核心保留 | 为什么 |
| --- | --- |
| 引导：`kernel/`、`model/`、`extensions/host.ts` | 插件宿主不能加载自己；没有模型就没有 agent |
| 边界：`features/policy/permissions.ts`、路径收敛、截断 | 插件只能**加**约束，永远不能放宽安全边界 |
| 协议：`protocols/`、`entries/` | 插件 API 协议中立，协议层是宿主，插件不该认识 ACP |

判据是 **dogfooding**：如果内置能力写不成插件，那是 API 不够用。目前已经这样搬过三轮 ——

1. 内置命令（`/tools` `/stats` `/model` `/new` `/mcp` `/help`）→ `src/extensions/builtin/session-commands.ts`
2. MCP → 插件用 `registerMcpServer()` 声明，核心负责连接（CLI 侧唯一的 MCP 入口）
3. 演示工具（`get_current_time`）→ `src/extensions/builtin/demo-tools.ts`，该文件已删除
4. 本地工具（6 个）→ `src/extensions/builtin/local-tools.ts`：入口只发布策略（`workspace.access` 阶梯 `none → read → write → exec`），
   插件按策略注册；`features/tools/local-tools.ts` 只剩实现。**默认不注册**：前端不发布策略就没有本地能力

**核心工具和插件工具用同一套声明**（`src/features/tools/annotations.ts`）：`read_file` / `write_file` / `run_command` 这些核心工具也是自己声明 `permission`、`metadata`、`describe`；**协议层现在不认识任何工具名**（连兜底名字表都删了，只保留 `protocols/acp/tools.ts` 里"定义"客户端工具的那三处），权限闸门也只看声明。`arch:test` 会挡住回退。

插件能贡献的东西：

| 能力 | API | 核心做什么 |
| --- | --- | --- |
| 工具 | `registerTool({ name, description, parameters, execute, permission?, metadata? })` | 校验、执行、结果回灌；`permission: "ask"` 交给权限闸门 |
| 斜杠命令 | `registerCommand({ name, description, run })` | CLI 斜杠命令 + ACP `available_commands_update` |
| MCP server | `registerMcpServer({ name, command, args, env })` | 连接、工具并入工具表（`mcp__server__tool`）、会话结束关闭子进程 |
| 呈现元数据 | `registerTool({ metadata: { kind, title } })` | ACP 工具卡片完全按声明渲染（协议层不认识工具名，没有兜底表） |
| 审批预览 | `registerTool({ describe: (args) => ToolChangePreview })` | 权限闸门优先用工具自己的预览，宿主回调只是兜底 |
| 会话内省 | `ctx.session.{ tools, commands, model, mcp, stats(), reset() }` | 只读视图，够写 `/tools`、`/stats`、`/mcp` 这类命令 |
| 会话策略（只读） | `ctx.workspace.{ roots, access, shell? }`、`ctx.session.model.supportsImages` | **前端发布、插件只读**：决定注册哪些工具；边界（路径收敛、权限闸门）仍在核心 |

### MCP 接入

只实现了 **stdio** 传输（`http`/`sse`/`acp` 明确报「不支持」，不静默忽略）。接入方式两种：

**1. `~/.steve/mcp.json`（内置插件，无需写代码）** —— 仓库根目录有模板 `mcp.example.json`，直接复制：

```bash
mkdir -p ~/.steve && cp mcp.example.json ~/.steve/mcp.json
```

格式和 Claude Desktop / Cursor 一样，可以直接抄过来（`"//"` 字段是注释，会被忽略）：

```jsonc
// .steve/mcp.json（项目级）或 ~/.steve/mcp.json（全局）
{
  "mcpServers": {
    "amap-maps": {
      "command": "npx",
      "args": ["-y", "@amap/amap-maps-mcp-server"],
      "env": { "AMAP_MAPS_API_KEY": "..." },   // 不支持 ${VAR} 插值，这里就是字面量
      "timeoutMs": 120000
    }
  }
}
```

三条规则：**同名时插件/客户端声明优先**（配置里那条在 `/mcp` 里显示为 `skipped` 并说明原因）；**项目级优先于全局**；**坏文件、坏条目只记日志跳过**，不影响会话。

server 进程**在会话的 cwd 里启动**，所以 `args: ["."]`、相对脚本路径都指向你当前的项目（客户端从别处启动 ACP server 时也一样）。

**2. 插件里声明** —— 终端与 ACP 客户端都生效，需要读环境变量或用条件逻辑时用它（完整示例：`examples/extensions/mcp-server.mjs`）：

```js
// ~/.steve/extensions/mcp-server.mjs
export default function (pi) {
  pi.registerMcpServer({
    name: "amap-maps",
    command: "npx",
    args: ["-y", "@amap/amap-maps-mcp-server"],
    env: [{ name: "AMAP_MAPS_API_KEY", value: process.env.AMAP_MAPS_API_KEY ?? "" }],
    timeoutMs: 120_000,          // npx 首次要下载包，默认 20s 握手超时可能不够
  });
}
```

**3. 客户端在 `session/new` 里传（ACP）** —— ACP 客户端把它自己的 MCP 配置随会话送进来，`/mcp` 里来源标成 `client`。终端里没有客户端，所以 CLI 只有前两条路。

接入后核心负责这些事：

| 行为 | 说明 |
| --- | --- |
| 命名 | 工具叫 `mcp__<server>__<tool>`（`/tools` 能看到），MCP 的 `inputSchema` 直接当参数 schema 用 |
| 权限 | **一律先问**（MCP server 能做的事和它自己一样多），拒绝就是一次 `isError` 工具结果 |
| 失败隔离 | 连不上只记日志并跳过，不影响会话；`/mcp` 会写出原因（含 server 的 stderr 末行） |
| 连接时机 | **`session/new` 不会被 MCP 阻塞**：后台连接，**每个 server 一连上就挂到会话**（客户端对初始化有超时，IDEA 等不及会杀进程：`exit code 143`）。所以第一个问题可能还没有 MCP 工具，`/mcp` 里能看到它陆续就绪 |
| 生命周期 | 会话结束 / `session/delete` 时关掉子进程 |

排查顺序：`/mcp` 看状态 → 看 `[mcp <name>] ...` 日志里 server 自己的输出 → 手动跑一遍 `command + args` 确认它能起来。

| 现象 | 原因与处理 |
| --- | --- |
| `failed — ... exited (code 1): <原因>` | server 自己启动失败，多半缺 env（API key） |
| `failed — MCP initialize timed out` | `npx -y` 首次下载太慢 → 加 `timeoutMs`，或先 `npm i -g` |
| `unsupported — transport "http"` | 只实现了 stdio |
| `skipped — the plugin declaration wins` | 同名 server 在插件/mcp.json 里各声明了一次，按优先级只连一个 |
| 客户端报 `Failed to initialize ACP process` / 进程被 SIGTERM（143） | 初始化太慢被杀：升级到会后台连 MCP 的版本（现在 `session/new` 约 20ms 返回）；或先把慢 server（`npx -y ...`）预热 |
| `[extensions] failed to load ...` | `registerMcpServer` 校验失败（缺 name/command）会让整个插件加载报错 |
| `[mcp.json] ...: missing "command"` | mcp.json 的条目缺 command（stdio 必需），该条被跳过 |

实测（走真实 npx）：`@amap/amap-maps-mcp-server` 12 个工具、`@modelcontextprotocol/server-filesystem` 14 个工具，都能被模型调用并拿到结果。

三条设计约束：

- **插件只说功能层的词汇**，不吐协议专属事件，所以同一个插件在两端行为一致：`/git-status` 在终端是斜杠命令，在 ACP 客户端里由 `available_commands_update` 播报、由 ACP 本地执行。
- **隔离**：加载期抛错的插件被记录并跳过；钩子抛错只写日志，不会中断 agent 循环（`npm run plugins:test` 有专门断言）。
- **pi 扩展走独立适配层**：steve 不依赖 `pi-coding-agent`，所以 pi 的扩展不是由它的 runner 加载，而是由 `src/extensions/pi/` 发现、适配到本层契约后并入宿主（`registerTool` / `registerCommand` / `tool_call` 等常用 API；未实现的调用记进 `unsupported` 并降级为 no-op）。存放、导入与后台管理见 [pi-extensions.md](./pi-extensions.md)。
