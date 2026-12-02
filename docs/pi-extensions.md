# pi 扩展宿主

Steve 能直接跑**为 pi 写的扩展**：同一个 `export default (pi) => {}` 文件，放进目录或从后台导入，
就能注册工具、注册命令、挂钩子。这一层没有引入 `pi-coding-agent`——扩展的 API 由 steve 自己实现
（`src/extensions/pi/`），所以它跑在 steve 的会话、权限与工具注册表里，而不是另起一个 agent。

对应源码：`src/extensions/pi/store.ts`（目录、导入、启停、模块 shim）、`src/extensions/pi/adapter.ts`
（pi API → steve 契约）、`src/extensions/pi/loader.ts`（发现与加载）、`src/extensions/host.ts`（并入宿主）。

---

## 1. 放在哪

按顺序发现，同名（文件名）以先出现的为准：

| 位置 | 是否可管理 | 说明 |
| --- | --- | --- |
| `~/.steve/pi-extensions/` | 是 | 后台导入的扩展写在这里；可启停、可删除 |
| `~/.steve/pi-extensions/node_modules/` | 是 | 后台从 npm 装的包；按各包 `package.json` 的 `pi.extensions` 加载，可停用、可卸载 |
| `$STEVE_PI_EXTENSIONS` | 只读 | 逗号分隔的额外文件/目录，方便在仓库里放扩展 |
| `~/.pi/agent/extensions/` | 只读 | pi 自己的扩展目录；后台能看、能一键「导入并管理」 |

认可的后缀：`.mjs`、`.js`、`.ts`、`.mts`。`.ts` 靠 Node 22.18+ 的类型擦除直接加载，所以只能用
**可擦除**语法（不要 `enum`、`namespace`、构造函数参数属性）。

## 2. 怎么写

和 pi 扩展一样，导出一个函数：

```js
export default function (pi) {
	pi.registerTool({
		name: "say_hi",
		description: "打个招呼",
		parameters: pi.Type.Object({ who: pi.Type.Optional(pi.Type.String()) }),
		execute: async (_toolCallId, params) => ({
			content: [{ type: "text", text: "hi " + (params.who ?? "there") }],
		}),
	});
	pi.registerCommand("hello", { description: "打个招呼", handler: async () => {} });
	pi.on("tool_call", (event) => (event.toolName === "rm_rf" ? { block: true, reason: "no" } : undefined));
}
```

- `pi.Type` 是 TypeBox（和 pi 一致）；扩展里 `import { Type } from "typebox"` 或 `@sinclair/typebox` 也能用，
  steve 会在管理目录下生成 `node_modules` shim 指向自己安装的那份，**不需要你在扩展目录里装依赖**。
- shim 还覆盖 `@earendil-works/pi-ai`（含 `./compat`，`completeSimple` 在那里）、旧包名
  `@mariozechner/pi-ai`、`@earendil-works/pi-agent-core`，以及两个 `pi-coding-agent` 包名（只提供恒等的
  `defineTool`，其余是 no-op）。
- TypeScript 包可以用 `./runtime.js` 引用同目录的 `runtime.ts`（pi 包普遍这样写）；steve 会把这个后缀映射过去，
  并在 `node_modules` 里替 Node 做类型擦除——Node 原生拒绝擦除 `node_modules` 下的 `.ts`。先按「只擦类型」处理，
  遇到构造函数参数属性这类语法再退回 transform 模式。
- 单个文件上限 512 KiB；导入时要求源码里出现 `export default` 或 `module.exports`。

## 3. 支持面

| pi API | 在 steve 里的行为 |
| --- | --- |
| `registerTool({ name, label?, description, parameters, execute })` | 注册成 steve 工具；**强制 `permission: "ask"`**（pi 没有权限模型，steve 不能默认放行有副作用的工具） |
| `registerCommand(name, { description?, getArgumentCompletions?, handler })` | 注册成斜杠命令（去掉前导 `/`），`handler(args, ctx)` |
| `on("tool_call", …)` | 工具执行前；返回 `{ block, reason }` 直接拒绝 |
| `on("tool_result", …)` | 工具结果进模型前；返回 `{ content / isError }` 局部改写 |
| `on("context", …)` | 每轮发模型前；返回 `{ messages }` 替换 |
| `on("before_provider_headers", …)` | 组装请求头时；就地改 `headers` |
| `on("session_start", …)` | 扩展加载完成后触发一次（pi 在会话开始时触发；steve 没有独立的会话对象，对齐到加载时） |
| `on("turn_start" / "turn_end" / "tool_execution_start / update / end", …)` | 由 steve 的运行时事件转发成 pi 的形状 |
| `registerFlag` / `getFlag` | 记录默认值，`getFlag` 读回 |
| `exec` | 走 steve 的 `ctx.exec`（同样受工作目录与超时约束） |
| `ctx.modelRegistry` / `ctx.model` | 真实实现：当前会话的 provider/model 与 API key；`getAll()` 返回可用模型，`getApiKey(model)` 按 provider+id 取 key（供 `completeSimple` 这类调用用） |
| `events` | 一个进程内 EventBus，同一次加载里的扩展共享 |

**没有实现的**（`registerShortcut`、`registerMarkdownTransformer`、`ui.select/confirm`、`sessionManager`、
`compact()`、`setModel()` 等）不会让扩展报错：调用被记进该扩展的 `unsupported` 列表并写一条日志，
返回值是 `undefined`。`ctx.ui.notify` 会转成日志，`ctx.hasUI` 恒为 `false`。

`agent_start` / `agent_end` 目前**不会触发**：steve 的插件事件流只有轮内事件，没有「整次运行」的开钩子。

## 4. 在后台管理

后台「扩展」板块（`/admin#extensions`）：

- **已配置的扩展**：文件名、来源（管理目录 / 附加路径 / `~/.pi`）、状态（已加载 / 加载失败 / 已停用）、
  注册出来的工具与命令、体积、错误。加载失败的会单独在页头提示，但不会连带其它扩展。
- **看源码**：点一行就能看到磁盘上正在跑的那份源码（外部目录只读，`editable:false`）。
- **导入**：粘贴源码 + 文件名，写进管理目录，**立即加载**；同名覆盖旧版本。`~/.pi` 里的扩展可以在详情里
  点「导入并管理」把源码填进表单。
- **从 npm 安装**：填包名（`pi-computer-use`、`pkg@1.2.3`、`@scope/pkg`），装进
  `~/.steve/pi-extensions/node_modules` 并立即加载。只接受 npm 仓库里的名字；安装使用 steve 自己的缓存
  `~/.steve/.npm-cache`（不改你的 `~/.npm`，也不需要它可写）。包里声明的 `pi.extensions` 会被逐个加载，
  没声明的包会明确报错。
- **启停 / 删除**：对管理目录里的扩展和 npm 包生效（外部文件不动，避免改到别人的目录）。启停写在
  `~/.steve/pi-extensions.json` 的 `disabled` 列表里；删除 npm 包会删掉整个包目录。

接口：

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/admin/api/extensions` | `{ok,dir,extraPaths,extensions:[{name,file,source(steve/npm/path/pi),packageName?,version?,enabled,status,error?,bytes,mtimeMs,tools,commands,hooks,unsupported}]}` |
| GET | `/admin/api/extensions/source?name=<文件名>` | `{ok,name,source,file,bytes,editable,content}`；找不到 404 |
| POST | `/admin/api/extensions/save` | `{action:"import",filename,source}` / `{action:"install",spec}` / `{action:"toggle",name,enabled}` / `{action:"delete",name}` → `{ok,restartRequired:false,…列表}`；路径穿越 / 非法文件名 / 非 npm 包名 400 |

## 5. 加载与生效时机

- **常驻服务（`steve serve`）**：启动时加载一次；后台导入、启停、删除后**当场重载**，同一个进程，
  下一条消息就能用（和技能、MCP 一致）。
- **CLI / ACP**：会话开始时加载；进程内改动要等下一次会话。
- 失败语义和其他插件一样：**单文件失败不影响其它文件**，钩子抛错只写日志、不中断 agent 循环。
- 工具重名时前端工具优先（`assembleAgent` 的既有规则），扩展不会悄悄顶掉宿主能力。

## 6. 安全边界

- 扩展是**可信代码**：它能在 steve 进程里执行任意操作，和普通插件同级别；后台导入等于允许这段代码运行。
- 但扩展**不能放宽**核心边界：路径收敛、命令拦截、截断、审批闸门都在核心，扩展工具同样被 `permission: "ask"`
  管着（除非用户选择「始终允许」）。
- 导入只写 `~/.steve/pi-extensions`，文件名不许带路径分隔符、不许以 `.` 开头，读源码只在已发现文件里读，
  `?name=../../.env` 走不出去。

## 7. 排查

| 现象 | 原因 |
| --- | --- |
| 状态「加载失败」，错误 `boom` | 扩展工厂抛错；看错误信息，其余扩展照常 |
| 状态「已加载」但工具没出现 | 工具名和前端工具重名（前端优先），或 `registerTool` 的 `name` 不是 snake_case 字符串 |
| `.ts` 加载失败，报语法错误 | 用了不可擦除语法（`enum` / `namespace` / 参数属性） |
| `can't resolve "typebox"` | shim 没写成功；看管理目录下有没有 `node_modules/typebox`，或扩展里改用 `pi.Type` |
| 调用了某个 API 没反应 | 该 API 在「未实现」名单里；看详情里的 `unsupported` |
| 后台点了停用但工具还在 | CLI/ACP 会话按会话加载；serve 才有热重载 |
| npm 包状态「加载失败」，报 `declares no pi.extensions` | 包没声明 `package.json` 的 `pi.extensions`，不是 pi 扩展 |
| npm 安装报 `not an npm package spec` | 用了 `git:` / `file:` / URL；后台只接受仓库包名 |
| npm 安装很慢或超时 | 安装是同步等 npm 的（最长 3 分钟），网络差时先用命令行装好再刷新 |

## 8. 代码位置与测试

| 文件 | 作用 |
| --- | --- |
| `src/extensions/pi/store.ts` | 目录、状态文件、导入/删除/启停、npm 安装与卸载、模块 shim |
| `src/extensions/pi/adapter.ts` | pi `ExtensionAPI` → steve `createExtensionAPI` 的适配与「未实现」兜底 |
| `src/extensions/pi/loader.ts` | 发现 + 逐文件加载 + 摘要（`PiExtensionInfo`） |
| `src/extensions/host.ts` | `loadExtensions({ piExtensions })`、`host.pi`、`host.reloadPi()` |
| `src/entries/serve.ts` | 热加载后把新工具并入运行中的 assembly |
| `src/entries/admin/routes.ts` / `page.ts` | 后台列表、源码、导入、启停、删除 |

回归：`npm run pi:test`（`scripts/pi-extensions-test.mjs`，51 项）覆盖发现、`.ts` 加载、npm 包的 `pi.extensions`
与 `.js`→`.ts` 解析、工具/命令/钩子、坏文件隔离、热重载、导入/启停/卸载与后台接口。

## 9. 例子：`pi-computer-use`

[`pi-computer-use`](https://pi.dev/packages/pi-computer-use) 是 pi 生态里操作 macOS 图形界面的扩展
（`screencapture` 截图 → 视觉模型定位 → 内置 Swift helper 发点击/键盘事件）。在后台「扩展 → 从 npm 安装」
填 `pi-computer-use` 即可；它依赖的 typebox、`@mariozechner/pi-ai` 都由 shim 顶替，不需要额外安装。

用之前要准备：

- **系统授权**：终端/史蒂夫进程需要「屏幕录制」和「辅助功能」；授权后重启进程才生效。
- **Xcode Command Line Tools**：首次调用会编译包内嵌的 Swift helper（`xcrun` 必须可用）。
- **视觉模型**：grounding 用当前会话的模型，必须支持图片输入；也可用 `PI_COMPUSE_GROUNDING_PROVIDER` /
  `PI_COMPUSE_GROUNDING_MODEL` 指定别的模型（通过 `ctx.modelRegistry` 取 key）。
- **审批**：工具在 steve 里一律 `permission: "ask"`，每次点击都会先问；不给「始终允许」就逐次确认。

注册的工具是 `gui_read`、`gui_screenshot`、`gui_cursor_position`、`gui_clipboard_read`、`gui_click`、
`gui_double_click`、`gui_triple_click`、`gui_right_click`、`gui_hover`、`gui_drag`、`gui_scroll`、`gui_type`、
`gui_keypress`、`gui_hotkey`、`gui_clipboard_write`、`gui_wait`、`gui_batch`，另有一条 `/learn` 命令。
截图会以 image content 返回给模型（steve 的工具结果本来就透传图片）。
