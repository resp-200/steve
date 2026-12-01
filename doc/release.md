# 打包、分发与发布

本页是**操作手册**：怎么把 steve 装到别处、怎么让编辑器连上、怎么发一个新版本。
规范层面的约束（谁能触发发布、版本号只有一处、发布卫生）见 [specs/08-git-and-release.md](../specs/08-git-and-release.md)。

## 打包与分发（装到别处怎么连）

没有打包器：`npm run build` 用 `tsc` 直接输出 `dist/`（60 个文件、456 KB），入口都带 shebang。要分发给别人或装到别的机器，用 tarball：

```bash
npm run build
npm pack                      # → zhyoung-steve-0.1.0.tgz（126 KB，files 字段已限定内容）
npm i -g ./zhyoung-steve-0.1.0.tgz   # 装上三个命令：steve（CLI）/ steve-acp（ACP server）/ steve-acp-serve（一键起 HTTP 服务）
npm i -g @zhyoung/steve       # 已发布的话，直接从 registry 装
# 或者只在本机试用：npm link
```

`bin` 六个入口：`steve`（终端对话，另有 `start` / `stop` / `status` 三个后台服务子命令）、`steve-acp`（ACP server）、`steve-acp-serve`（把 HTTP 服务那串参数固定下来的启动脚本，`--daemon` / `--stop` / 日志见 [acp-server.md](./acp-server.md) §2.1）、`steve-serve`（常驻 Personal Agent 服务，见 [serve.md](./serve.md)）、`steve-reload`（后台重启：先停后启，见 [后台服务](./serve.md)）、`steve-wechat`（扫码登录微信 ClawBot，`--status` / `--logout`，见 [serve.md](./serve.md#微信-clawbot)）。`steve --version`（`-v`）只打印版本号，便于脚本比对；`steve-acp --help` 的表头同样带版本。**版本号只有 `package.json` 一处**（`src/model/version.ts` 运行时读它），`--version`、ACP `initialize` 握手与 MCP `clientInfo` 都走这里，所以不会出现「包发了 0.1.2、握手还自报 0.1.0」这种走岔。于是客户端配置可以简单到：

```jsonc
// ~/.jetbrains/acp.json
{
  "agent_servers": {
    "steve": {
      "command": "steve-acp",                       // 或用绝对路径：/usr/local/bin/steve-acp
      "args": [],
      "env": { "LLM_API_KEY": "...", "LLM_BASE_URL": "...", "LLM_MODEL_ID": "..." }  // 不写则读下面的文件
    }
  }
}
```

**凭据从哪来**（按优先级，真实环境变量最优先）—— 装到别处后最常用的两种：

| 放哪 | 适用 |
| --- | --- |
| `~/.steve/.env` | **唯一**的配置文件位置：任何 entry、任何 cwd 都读这一份（首次启动会自动创建 `~/.steve`） |
| `STEVE_HOME` 环境变量 | 把整个状态目录换到别处（测试、非常规安装） |
| 客户端 `env` 块 | 只想在某个客户端里用某套凭据 |

ACP 的 `session/new` 会带上工作目录（工具与权限按它生效），但 MCP 配置（`~/.steve/mcp.json`）与插件（`~/.steve/extensions/`）是**全局**的：换目录不会换配置。

HTTP / WebSocket 模式（客户端支持远程连接时用）：

```bash
steve-acp --port 8890 --token secret --cors "*"   # 端点 http://127.0.0.1:8890/acp，页面 http://127.0.0.1:8890/
npm run acp:serve                                  # 一键启动：8891 + token 取自 ~/.steve/.env 的 ACP_TOKEN（见 doc/acp-server.md §2.1）
npm run acp:serve -- --daemon                      # 后台跑，日志/pidfile 在 ~/.steve/log/（--stop 停）
```

验证连接（`acp:client` 可以从任意目录运行，agent 路径按脚本位置解析）：

```bash
node /path/to/steve/scripts/acp-client.mjs --command steve-acp --agent-args "" "现在几点？"
node /path/to/steve/scripts/acp-http-probe.mjs --url http://127.0.0.1:8890/acp --token secret "run ls"
```

两个坑：

- **别只拷 `dist/`**：产物是 ESM，需要同级的 `package.json`（`"type": "module"`）以及三个运行时依赖（pi 两个包 + ACP SDK，约 18 MB）。用 `npm pack` + `npm i -g` 就没这个问题。
- **UI 页面随包走**：HTTP 模式的 `/` 由 `test-acp-jsonrpc.html` 提供，`files` 里已经包含它（`arch:test` 会检查，防止漏掉）。

## 发布到 npm

包名是 scoped 的 `@zhyoung/steve`（`steve` 这个无 scope 的名字在 npm 上已被占用），发布相关字段都已经填好：
`license` / `repository` / `homepage` / `bugs` / `keywords` / `publishConfig.access=public`，以及
`prepublishOnly: npm run build`（`files` 里只有构建产物 `dist`，不构建就会发一个空包）。

发布有两条路：**第一次必须手工发**（npm 的 trusted publisher 配置页在「包已有的 Settings」里，包必须先存在于 registry 上），
之后交给 GitHub Actions：**合入 `main` 就自动检查并发布**，仓库里不放任何长期凭据。

```bash
# 仅第一次（把包先发上去，顺便验证会发什么）
npm login --registry=https://registry.npmjs.org/   # 注意别登录到公司内网镜像上
npm whoami --registry=https://registry.npmjs.org/  # 确认是 zhyoung
npm run verify:ci             # = npm run verify -- --fast（CI 用的那个独立入口）
npm publish --dry-run         # 先看会发什么（会跑 prepublishOnly → build）
npm publish                   # access/registry 都由 publishConfig 定好，直接发
npm view @zhyoung/steve --registry=https://registry.npmjs.org/   # 确认上线
```

发上去之后，在 npmjs.com 上做**一次性**配置：包 → Settings → **Trusted Publisher** → GitHub Actions，填
Organization or user `resp-200`、Repository `steve`、Workflow filename `release.yml`（**文件名必须和
`.github/workflows/release.yml` 完全一致，改名会静默失去发布权限**）、Environment 留空。

之后每次发版只有两步：**改 `package.json` 的 `version`，合入 `main`**。

```bash
npm version patch --no-git-tag-version   # 只改 version，不建本地 tag
git commit -am "chore: 0.1.4" && git push
# 合并进 main 后，.github/workflows/release.yml 自动：
#   校验类型/构建 → npm run verify:ci（和本地同一套 30 步）→ 版本号不在 npm 上就发布
```

合并进 `main` 但不改版本号时，workflow 走同一条链路但**跳过发布**（`npm view` 查到版本已存在就只验证），
所以日常合并不会因为它把 CI 变红——「要不要发版」这件事由「版本号有没有变」决定，不需要记 tag 规则。
发布凭据由 OIDC 现换（workflow 里只需要 `id-token: write` 权限），不涉及 `NPM_TOKEN`，所以没有
「token 过期发版失败」和「token 泄漏」这两类问题。npm 的 trusted publishing 要求 npm ≥ 11.5.1，
workflow 里显式 `npm install -g npm@latest`，不猜 runner 自带哪个版本。

**CI 起不来时的手工兜底**：直接 `npm publish` 仍然可用（需要 `npm login`），也就是上面第一次那套命令。

四个容易踩的点：

- **registry**：`publishConfig.registry` 已经写死成公共 registry，所以就算本机 `~/.npmrc` 指向公司内网镜像（很常见），
  `npm publish` 也不会发错地方。但 `npm login` / `npm whoami` **不受 publishConfig 影响**，必须自己带上 `--registry`。
- **版本号**：同一个版本不能重复发布，所以每次发版前先改 `version`。忘了改的后果不是 CI 变红，而是"这次不发版"——
  看 workflow 日志里的 `已跳过发布` 那一行即可。
- **触发条件**：只有 push 到 `main` 才触发。特性分支上的推送只跑你自己的 CI（本仓库当前没有），不发布。
- **`npm ci --ignore-scripts`**：本仓库没有需要编译的原生模块（`ws` 是纯 JS），装依赖不跑生命周期脚本更安全。
  以后要是加了原生依赖，记得把这行改回去。

`arch:test` 有一条断言盯着「可发布」这件事（`private` 不能是 `true`、license/repository/prepublishOnly 必须在），
免得以后不小心改回去。
