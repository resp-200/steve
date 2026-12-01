# 跨平台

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
- **重启**：不需要自己写 supervisor。`steve start` 起的服务自带一层看管（退出码 75 → 重新拉起），后台的重启按钮因此在三个平台都一样；没走 `steve start`（比如终端里直接 `steve-serve`）时，按钮会派生一个 `steve-reload restart` 先停后启。细节见 [后台服务](./serve.md)。
- **信号**：Windows 上 Ctrl+C 会映射成 `SIGINT`，`steve-serve` 的优雅退出正常；`SIGTERM` 在该平台上不存在，所以 `steve stop` 在 Windows 上走 `taskkill /PID <pid> /T /F`（`src/features/service/runtime.ts` 的 `stopProcess`），进程树一起收，不会留下 MCP server 之类的子进程。

> 所有验证都在 macOS 上跑过（29 个测试脚本 + headless Chrome）；Windows 分支是按平台语义写的，**未在真机实测**——首次在 Windows 上跑请先 `npm run verify -- --fast`。

## 编写跨平台代码时的规矩

见 [specs/03-naming-and-style.md](../specs/03-naming-and-style.md) §5：路径、分隔符、`npm` 命令、停进程方式都按平台语义分支；文档命令同时给 POSIX 与 PowerShell 写法。
