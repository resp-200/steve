# 联网工具

开箱即用的 `web_search` 与 `web_fetch`。两个工具都声明 `permission: "auto"`（只读、无副作用），但内部自己守着 SSRF、大小与超时。

实现同样在功能层，由内置插件 `builtin:web-tools` 注册——入口层不知道 provider、也不知道工具名。一个能力拆成四个文件（同一能力内部互引，`arch:test` 放行）：

| 文件 | 管什么 |
| --- | --- |
| `src/features/web/web-tools.ts` | 对本地机器必须正确的部分：URL 卫生、SSRF、超时与取消、大小上限、两个工具的装配 |
| `src/features/web/providers.ts` | 厂商适配：tavily / exa / brave / DuckDuckGo / Wikipedia 与 `WEB_SEARCH_PROVIDER` 的解析 |
| `src/features/web/config.ts` | 控制台「系统 → 联网搜索」用的配置读写（写 `~/.steve/.env`） |
| `src/features/web/html-to-markdown.ts` | 手写的 HTML→markdown 转换器 |两个工具都**不需要审批**：查询不改动本机任何东西，而每次都弹窗只会让模型放弃查证——真正要守的边界在工具内部。

| 工具 | 说明 | 需要 key |
| --- | --- | --- |
| `web_search` | 返回最多 8 条来源（标题 / URL / 摘要 / 日期），并附上「引用来源」的指令 | 否，但配了 key 更好 |
| `web_fetch` | 抓一个 URL，HTML 转成 markdown、文本原样返回；带出处头（状态码 + 类型） | 否 |

**开箱即用**：什么都不配也有 `web_search`，走无 key 的 DuckDuckGo；配了 `TAVILY_API_KEY` / `EXA_API_KEY` / `BRAVE_API_KEY` 任一，就自动换成那一家（有 key 的优先于无 key 的，不需要改别的）。

| `WEB_SEARCH_PROVIDER` | 需要的 key | 说明 |
| --- | --- | --- |
| 不设 | 无 | 有 key 用那家，没有就用 `duckduckgo` |
| `duckduckgo`（`ddg`） | 无 | 通用网页结果。抓的是它自己的页面接口，被限流时会明说并建议改走 wikipedia |
| `wikipedia` | 无 | 中英维基并发查询后合并。只有百科内容，查不到版本号、价格、新发布 |
| `tavily` | `TAVILY_API_KEY` | 带一段总结 + 来源，最适合「直接给答案」 |
| `exa` | `EXA_API_KEY` | 语义检索，返回页面正文片段 |
| `brave` | `BRAVE_API_KEY` | 单次最便宜的独立索引 |
| `none` | — | 关掉 `web_search`，只留 `web_fetch` |

**点名是绑定的**：写了 `WEB_SEARCH_PROVIDER=brave` 却没配 `BRAVE_API_KEY`，就不注册搜索工具，不会偷偷去用别家——静默降级会让人以为在用 Brave 的结果。不点名时的降级只发生在「无 key → 有 key」这一层。

provider 是表驱动：`SEARCH_PROVIDERS` 里加一个 `search()` 就是接入一家，核心不认识任何厂商的字段。`web_search` 的工具描述会写明当前数据源（`via DuckDuckGo` 等），模型据此知道自己拿到的是什么来源。

**改配置立刻生效，不用重启。** `~/.steve/.env` 是唯一事实来源：控制台「联网搜索」保存的就是它，手工改的也是它。插件不缓存启动时的 provider，而是每次调用重新解析（`freshEnv()`：真实环境变量优先、其次读文件），所以保存 key 后的下一条消息就会走新数据源。这一条曾经是 bug：后台常驻进程从不把 `~/.steve/.env` 读进自己的 `process.env`，于是「盘上有 key」被两边都读成「没配置」——控制台显示未配置、查询回落到 DuckDuckGo。现在 provider 解析时会把读它的那份环境一起带上（`provider.search(..., env)`），盘上的 key 不会再和进程环境各说各话。

由此带来的三条行为：

- **保存即生效**：控制台保存 key → 下一条消息的 `web_search` 换源，进程不重启（`npm run web:test` 与 `npm run admin:ui-test` 都断言了这一点，后者是在真浏览器里点表单）。
- **点了名就是绑定**：`WEB_SEARCH_PROVIDER=none` 在启动时就不注册 `web_search`，之后也不会因为存了 key 自己冒出来；点名了某家却把 key 清掉，查询直接报错说明原因，不会静默退回无 key 源。
- **控制台看到的就是能用的**：控制台视图同样基于 `freshEnv()`，不会再出现「显示未配置、其实盘上有 key」。

**抓取的边界**（都有断言覆盖，见 `npm run web:test`）：

- **只抓 http(s)**，URL 内嵌凭据直接拒绝。
- **拒绝内网地址**。steve 常常跑在内网机器上，`169.254.169.254` 就能读到云主机凭据，所以回环、私网、链路本地、CGNAT、组播、IPv6 私有段与 IPv4-mapped IPv6 全部拒绝；域名先解析再判定，解析出多个地址时**任一**是私有就整体拒绝。
- **重定向只跟同源**，且每一跳重新校验，最多 3 跳。公网页面 302 到 `169.254.169.254` 是读元数据最经典的一招。
- **只读 HTML / 文本**，二进制类型直接拒绝；正文最多读 5 MB，交给模型的最多 200 000 字符（截断会明说）。
- HTML→markdown 是手写的小转换器（标题 / 段落 / 列表 / 代码块 / 表格 / 链接 / 加粗），不引第三方库以保住零依赖；畸形页面降级成纯文本而不是报错，超深嵌套（>512 层）直接放弃结构，避免未闭合标签把事件循环卡死。

**失败一律抛错**：工具契约是「返回即成功、抛错即失败」——运行时把抛出的错误变成 `isError` 的工具结果回灌给模型。所以这两把工具的取消、超时、HTTP 状态码、内网地址、空参数全部 `throw`，返回的 `content` 里只有真正的结果；把错误写进 `content` 会被当成成功，模型就会以为「查到了」。

系统提示词里另有一段「什么时候该上网查」：会过时的东西先查再答、手边能查到的不搜、一次查一层（先 search 再 fetch 最相关的一两个页面）、用了就给 markdown 链接、搜不到就说搜不到。

CLI 的三种审批模式：

```bash
npm run dev                     # 默认：写/执行前在终端问 y/n（非交互运行时默认拒绝）
npm run dev -- --resume 9f3a1c7e  # 续上次的会话（id 在退出时打印）
npm run dev -- --yes            # 自动批准所有写/执行（危险，慎用）
npm run dev -- --read-only      # 只注册读工具，没有审批提示
npm run dev -- --audience full  # 显示 thinking 与原始工具参数/输出（默认 user 只给摘要）
```

终端默认用 `user` 受众投影（`features/session/projection.ts`）：模型思考、工具参数原文与工具输出原文都不上屏，只留 `tool › read_file` 这样的标题与一行结果摘要；`--audience full` 恢复成改造前的完整视图，`--audience audit` 另外把原始事件追加到 `~/.steve/audit.jsonl`。ACP 端固定 `full`，客户端行为逐条不变。

ACP 侧沿用客户端提供的授权弹窗；只有客户端**没有**声明 `fs`/`terminal` 能力时，才可用 `--allow-local-tools` 让会话回退到本地工具（默认关闭，避免客户端环境里的 agent 绕过沙箱改本机文件）。同名工具不会重复注册：客户端提供了就用客户端的。

## 跨平台

核心逻辑不依赖平台：零原生模块、路径全走 `node:path`（glob/grep 匹配时统一成 `/`，但喂给 `fs.watch`/`statSync` 的目录一律换回原生分隔符）、`clean` 脚本用 `node -e` 而不是 `rm -rf`、临时目录走 `os.tmpdir()`、MCP 分帧对 CRLF 容错、`%COMSPEC%`/`PATHEXT`/`taskkill /T` 这些 Windows 语义已按平台分支。

| 能力 | Linux | macOS | Windows |
| --- | --- | --- | --- |
| CLI / ACP / 插件 / MCP / 会话持久化 | ✅ | ✅（已实测） | ⚠️ 已按平台语义分支，未在真机验证 |
| `read_file` / `glob` / `grep` / `write_file` / `edit_file` | ✅ | ✅ | ⚠️ 路径收敛按大小写不敏感比较 |
| `run_command` | `$SHELL -lc` | `$SHELL -lc` | `%COMSPEC% /d /s /c`（默认 `cmd.exe`） |
| MCP server 子进程 | 进程组 | 进程组 | `taskkill /T /F` 连孙进程一起收 |
| 后台服务（`steve start` / `stop` / `steve-reload` / 后台重启按钮） | ✅ | ✅（已实测） | ⚠️ 按平台语义分支（`taskkill /T`），未在真机验证 |
| `npm run acp:ui-test` | ✅（需 chrome/chromium） | ✅（Chrome / Chromium / Edge） | ⚠️ 已加 `Program Files` 候选，或设 `CHROME_PATH` |

已知差异与应对：

- **shell**：`run_command` 默认取 `$SHELL`（POSIX）/ `%COMSPEC%`（Windows）。想固定用别的 shell（Git Bash、pwsh 等）就设这两个环境变量，或在代码里给 `createLocalTools({ shell: { file, args } })` 传值。
- **路径大小写**：Windows 与默认的 macOS 文件系统不区分大小写，路径收敛会先 `toLowerCase()` 再比；Linux 保持敏感，边界不放宽。
- **环境变量前缀写法**：文档里的 `LLM_API_KEY=mock npm run dev` 是 POSIX 语法；PowerShell 用 `$env:LLM_API_KEY="mock"; npm run dev`。
- **隐藏项**：`glob`/`grep` 靠 `.` 前缀跳过隐藏文件，Windows 的"隐藏"属性不生效（安全边界仍由路径收敛保证）。
- **测试脚本**：收尾在 Windows 上走 `taskkill /T`（`SIGTERM` 在 Windows 上没有可发送的对应物），`npm run verify` 里的 `npm` 会换成 `npm.cmd` 并套一层 shell，`HOME` 与 `STEVE_HOME` 都指向临时目录（Windows 上 `os.homedir()` 读 `USERPROFILE`）。
- **重启**：不需要自己写 supervisor。`steve start` 起的服务自带一层看管（退出码 75 → 重新拉起），后台的重启按钮因此在三个平台都一样；没走 `steve start`（比如终端里直接 `steve-serve`）时，按钮会派生一个 `steve-reload restart` 先停后启。细节见 [后台服务](#后台服务steve-start--stop--steve-reload)。
- **信号**：Windows 上 Ctrl+C 会映射成 `SIGINT`，`steve-serve` 的优雅退出正常；`SIGTERM` 在该平台上不存在，所以 `steve stop` 在 Windows 上走 `taskkill /PID <pid> /T /F`（`src/features/service/pidfile.ts` 的 `stopProcess`），进程树一起收，不会留下 MCP server 之类的子进程。

> 所有验证都在 macOS 上跑过（29 个测试脚本 + headless Chrome）；Windows 分支是按平台语义写的，**未在真机实测**——首次在 Windows 上跑请先 `npm run verify -- --fast`。

## 相关代码

| 关注点 | 位置 |
| --- | --- |
| 抓取、URL 策略、SSRF、超时 | `src/features/web/web-tools.ts` |
| 搜索厂商适配 | `src/features/web/providers.ts` |
| 控制台「系统 → 联网搜索」配置 | `src/features/web/config.ts` |
| HTML → markdown | `src/features/web/html-to-markdown.ts` |
