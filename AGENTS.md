# AGENTS.md

给在本仓库里写代码的 agent（和人）看的**操作手册**。目标：动手前 30 秒知道该看哪份规范，动手后不违反任何一条硬约束。

> 本文件只放「必须遵守的结论 + 去哪里查细节」。细节一律在 [`specs/`](./specs/)，按需加载，不要一次读完。
> 面向用户的功能介绍在 [`docs/`](./docs/)，项目概览在 [`README.md`](./README.md)。

---

## 0. 30 秒上手

```bash
npm install
npm run typecheck                 # 类型检查（strict + noUncheckedIndexedAccess）
npm run dev                       # 交互式对话（需 ~/.steve/.env，或 npm run mock）
npm run arch:test                 # 架构契约 + 发布卫生（改完先跑这个）
npm run verify                    # 全套回归（提交前）
npm run verify:ci                 # 与 CI 同款，跳过浏览器
```

需要模型时用离线 mock，不烧额度：

```bash
npm run mock &   # 127.0.0.1:8899
LLM_API_KEY=mock LLM_MODEL_ID=mock LLM_BASE_URL=http://127.0.0.1:8899/anthropic npm run dev
```

---

## 1. 硬约束（违反即 CI 红，`npm run arch:test` 会抓）

| # | 约束 | 细节 |
| --- | --- | --- |
| 1 | **五层只向下依赖**：`entries → protocols → features / extensions → kernel → model`，禁止反向 | [specs/01](./specs/01-architecture-layers.md) |
| 2 | **`pi` 相关 import 只出现在 `model/`、`kernel/`、`features/contract.ts`** | [specs/01](./specs/01-architecture-layers.md) |
| 3 | **`new Agent()` 只出现在 `kernel/agent.ts`**（唯一装配点） | [specs/01](./specs/01-architecture-layers.md) |
| 4 | **`@agentclientprotocol/sdk` 只在 `protocols/`**；协议层不认识具体工具名 | [specs/01](./specs/01-architecture-layers.md) |
| 5 | **能力实现只能被它自己的插件 import**；入口层不实现插件命令（不许 `case "/new"`） | [specs/01](./specs/01-architecture-layers.md) |
| 6 | **`StreamFn` 永不 throw**（错误编码进流）；**工具失败一律 throw**（不许把错误塞进 `content`） | [specs/04](./specs/04-error-handling.md) · [specs/05](./specs/05-permissions-and-tools.md) |
| 7 | **有副作用的工具必须 `permission: "ask"` + 实现 `describe`**；`auto` 只给只读无副作用（只写 `~/.steve/` 下能力自己的状态文件除外） | [specs/05](./specs/05-permissions-and-tools.md) |
| 8 | **安全边界（路径收敛 / 截断 / SSRF / 毁灭性命令）在核心，插件只能加约束** | [specs/05](./specs/05-permissions-and-tools.md) · [specs/06](./specs/06-security-and-hygiene.md) |
| 9 | **不新增运行时依赖**（白名单外必须先证明标准库不够）；**不依赖 `pi-coding-agent`** | [specs/03](./specs/03-naming-and-style.md) |
| 10 | **版本号只有 `package.json` 一处**；`.env` / `.steve/` 永不入库；公开文件无内网域名 / key / 真名 / 家目录路径 | [specs/06](./specs/06-security-and-hygiene.md) · [specs/08](./specs/08-git-and-release.md) |
| 11 | **新能力 = 代码 + 文档 + 测试脚本**，三件套缺一不算完成 | [specs/09](./specs/09-docs-and-release.md) |

## 2. 代码风格速查（无 lint，全靠人来守）

- tab 缩进 · 双引号 · 语句带分号 · `import type` 优先 · ESM 相对导入带 `.js`。
- 文件 kebab-case；类 `PascalCase`；常量 `UPPER_SNAKE`；工厂 `createXxx`；工具变量 `xxxTool`、工具名 `snake_case`。
- **注释与标识符英文**，文档与提交信息中文。
- 单文件超过约 300 行考虑拆；拆分时**保持对外 API 不变**（顶层 re-export）。

完整版：[specs/03](./specs/03-naming-and-style.md)。

---

## 3. 规范索引（按需加载）

| 我在做什么 | 读哪份 |
| --- | --- |
| 新增模块 / 改目录 / 跨层 import | [01-architecture-layers](./specs/01-architecture-layers.md) |
| 犹豫「这该做成插件还是写进核心」 | [02-plugins](./specs/02-plugins.md) |
| 建文件、起名字、控制文件大小、加依赖 | [03-naming-and-style](./specs/03-naming-and-style.md) |
| 写 `catch` / 加降级 / 处理重试与取消 | [04-error-handling](./specs/04-error-handling.md) |
| 加工具 / 改权限闸门 / 做审批预览 | [05-permissions-and-tools](./specs/05-permissions-and-tools.md) |
| 碰路径、网络、凭据、要提交的东西 | [06-security-and-hygiene](./specs/06-security-and-hygiene.md) |
| 写测试 / 登记端口 / 改 verify | [07-testing](./specs/07-testing.md) |
| 提交、推送、改版本号、发版 | [08-git-and-release](./specs/08-git-and-release.md) |
| 写 README / docs / 决策记录 | [09-docs-and-release](./specs/09-docs-and-release.md) |

**推荐加载顺序**：先读本文件 §1 + §2，再按上表只读当前任务涉及的那 1–2 份。

---

## 4. 常用命令

| 命令 | 作用 |
| --- | --- |
| `npm run dev` | 开发模式运行 CLI |
| `npm run mock` | 离线 mock 网关（三协议） |
| `npm run typecheck` | 类型检查 |
| `npm run build` | 清理 + 编译到 `dist/` |
| `npm run arch:test` | 架构契约 + 发布卫生 |
| `npm run <能力>:test` | 单能力测试（如 `plugins:test`、`tools:test`） |
| `npm run verify` | 全套回归 |
| `npm run acp:client` / `acp:probe` / `acp:ui-test` | ACP 客户端 / HTTP probe / 浏览器端到端 |

完整测试脚本清单与端口表：[specs/07](./specs/07-testing.md)。

---

## 5. 文档地图

```
README.md                  项目介绍（≤150 行理想值）
AGENTS.md                  本文件：编码时必须关注的点 + 规范索引
specs/                     编码规范（01–09，本文件 §3 是入口）
docs/README.md             模块文档索引
docs/<模块>.md             各模块详细功能介绍
docs/decisions.md          决策记录：决策 / 原因 / 代价
doc/                       面向使用者的专题手册（模型、ACP、MCP、插件、服务、后台）
examples/extensions/       示例插件
```

写文档的规矩：[specs/09](./specs/09-docs-and-release.md)。

---

## 6. 提交前检查清单

- [ ] `npm run typecheck` 通过
- [ ] `npm run arch:test` 通过
- [ ] 新能力配了 `scripts/<能力>-test.mjs` 并登记到 `scripts/verify.mjs`
- [ ] 改了行为 → 改了 `docs/` 对应模块页；改了约定 → 改了 `specs/`
- [ ] 没有把错误塞进工具 `content`，没有绕过权限闸门
- [ ] 没有提交 `.env` / `.steve/` / 内网地址 / 真名 / 家目录路径
- [ ] 提交信息中文、一个提交一个主题（`LEFTHOOK=0 git commit ...`）
