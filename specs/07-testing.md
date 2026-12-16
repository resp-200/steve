# 规范 07：测试

> 级别：**强制**
> 适用：新增能力 / 修 bug / 改架构契约
> 关联：[08-git-and-release.md](./08-git-and-release.md)

## 1. 一个能力 = 一个测试脚本

- 位置 `scripts/<能力>-test.mjs`，配同名 npm script（`npm run <能力>:test`）。
- 用 `check(name, ok, detail)` 输出 `✓/✗` 与结尾的 `N/N checks passed`（`npm run verify` 就靠这一行汇总）。
- 新脚本要**同时登记**到 `scripts/verify.mjs`，否则一键回归不会跑它。

## 2. 离线优先

- 所有测试都打到 `scripts/mock-server.mjs`，**不联网、不烧真实额度**。
- `verify` 启动 ACP server 时会用 mock 环境变量覆盖 `.env`。

## 3. 端到端优先

- 真浏览器（headless Chrome + CDP）、真子进程、真 HTTP/SSE、真 ACP 客户端。
- 尽量不做「纯 mock 的单测」。

## 4. 自起自停、端口不抢

- 脚本自己 spawn mock / ACP server，收尾 `SIGTERM`。
- 端口从环境变量取，按下表登记，避免冲突。

| 脚本 | mock 端口 | ACP 端口 |
| --- | --- | --- |
| `npm run mock`（默认） | 8899 | — |
| `npm run verify`（起服务给浏览器测试用） | 8899 | 8890 |
| `npm run tools:test` | 8897 | 8894 |
| `npm run plugins:test` | 8898 | 8893 |
| `npm run mcp:test` | 8894 | 8892 |
| `npm run sessions:test` | 8896 | 8895 |
| `npm run streams:test` | — | — |
| `npm run folds:test` | 8898 | — |
| `npm run triggers:test` | — | — |
| `npm run serve:test` | 8903 | 8911 / 8912 |
| `npm run service:test` | 8907 | 8917 |
| `npm run live-config:test` | 8962（mock） | 8961（serve） |
| `npm run permission:test` | 8972（mock） | 8971、8973（两个 serve，分别测 workspace 与 full） |
| `npm run mcp-hot:test` | — | 8974（serve；MCP fixture 是子进程，不占端口） |
| `npm run skill:test` | 8976（mock） | 8975（serve）、8985（`--audience full` 的 serve，用来读工具原文） |
| `npm run reminder:test` | 8978（mock） | 8977（serve） |
| `npm run memory:test` | 8982（mock） | 8981（serve） |
| `npm run trace:test` | 8980（mock；`MOCK_SLOW_FIRST_MS` 让一轮停在半路） | 8979（serve） |
| `npm run wechat:test` | 动态（mock） | 动态（serve；伪 iLink 也动态） |
| `npm run feishu:test` | 8943 | 8941（伪飞书 API）/ 8942、8944、8945、8947、8949、8950（serve）/ 8946（假 WebSocket） |
| `npm run admin:test` | 8951 | 8952（serve）、8953（伪 models API） |
| `npm run projections:test` | — | — |
| `npm run environments:test` | — | — |
| `npm run workers:test` | — | — |
| `npm run web:test` | — | — |
| `npm run compaction:test` | — | — |

**新增测试占用新端口时，必须同步更新本表。**

## 5. 隔离本机配置

- 测试用临时 `HOME`，所以 `~/.steve/`（全局插件、`mcp.json`、`.env`）不会影响断言——你自己的插件不该让回归变红。

## 6. 断言要能失败

写完后**故意改坏一次**，确认变红（`arch:test` 就是这么验的）。

## 7. 收尾

```bash
npm run <能力>:test   # 单点
npm run verify        # 全套（类型 → 构建 → 架构 → 各能力 → 浏览器端到端）
npm run verify:ci     # 与 CI 同款，跳过浏览器
```
