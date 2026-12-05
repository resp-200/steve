# steve 使用者文档

面向**使用和接入** steve 的人：怎么配、怎么接、怎么扩展。

阅读分流（别在这里找代码规范）：

| 你要做什么 | 去哪 |
| --- | --- |
| 了解这个项目是什么 | [../README.md](../README.md) |
| 看某个模块的详细功能说明 | [../docs/](../docs/README.md) |
| 写代码 / 提 PR / 发版 | [../AGENTS.md](../AGENTS.md) → [../specs/](../specs/) |
| 配模型、接客户端、写插件、部署服务 | **本目录** |

## 专题手册

| 文档 | 内容 |
| --- | --- |
| [model-integration.md](./model-integration.md) | 如何把 steve 接到不同的模型 / 网关上，以及每个环境变量参数的含义 |
| [configuration.md](./configuration.md) | 配置参考：`~/.steve/` 状态目录、全部环境变量、批量 / 脚本场景写法 |
| [acp-server.md](./acp-server.md) | ACP 服务端：启动参数、客户端接入（编辑器 / CLI / 桌面与 Web）、线协议（Streamable HTTP）、工具与权限、持久化、排查 |
| [mcp.md](./mcp.md) | MCP 接入：来源与优先级、`~/.steve/mcp.json`、工具映射、连接时机、`/mcp`、没实现什么 |
| [plugins.md](./plugins.md) | 插件开发：发现位置、`pi.ctx`、四类钩子、三类贡献、失败语义、什么时候该写成插件 |
| [serve.md](./serve.md) | 常驻服务 `steve-serve`：HTTP/SSE 接口、token、watch webhook、后台审批、限制 |
| [memory.md](./memory.md) | 长期记忆：怎么说「记住」，`/memory` 命令，控制台怎么改，隐私与上限 |
| [admin.md](./admin.md) | 管理后台 `/admin`：供应商/网关/权限与审批/MCP/技能/定时提醒/系统、重启语义（退出码 75）与安全边界 |
| [cross-platform.md](./cross-platform.md) | 跨平台：Windows / macOS / Linux 的能力矩阵与已知差异 |
| [release.md](./release.md) | 打包分发与发布到 npm：装到别处怎么连、ACP 客户端打包、发版流程 |
| [../docs/personal-agent.md](../docs/personal-agent.md) | 技术方案与实施记录：把 steve 改造成 Personal Agent——事件总线、异步 worker、状态折叠、按受众投影、主动 Watch（S0–S8 已落地） |

## 30 秒速查

改 `~/.steve/.env` 里三个必填项即可换模型，其余按需：

```ini
LLM_API_KEY="<你的 key>"
LLM_MODEL_ID="<模型名>"
LLM_BASE_URL="<端点根地址>"      # Anthropic 形如 https://host/anthropic；OpenAI 形如 https://host/v1
```

| 协议 | `LLM_API` | `LLM_BASE_URL` 示例 |
| --- | --- | --- |
| Anthropic Messages | `anthropic-messages`（可自动判定） | `https://host/anthropic` |
| OpenAI Chat Completions | `openai-completions`（可自动判定） | `https://host/v1` |
| OpenAI Responses | `openai-responses`（**必须显式设置**） | `https://host/v1` |

| 想做的事 | 看哪篇 |
| --- | --- |
| 换模型 / 网关、搞清楚每个环境变量 | [model-integration.md](./model-integration.md) |
| 让编辑器 / CLI / 桌面应用等 ACP 客户端连上 | [acp-server.md](./acp-server.md) §2–3 |
| 远程 / 云端访问（一键启动、token、反代） | [acp-server.md](./acp-server.md) §2.1–2.2 |
| 不用编辑器，用 HTTP/SSE 接自己的前端 / 定时与 webhook 触发 | [serve.md](./serve.md) |
| 接一个 MCP server | [mcp.md](./mcp.md) §2–3 |
| 加工具 / 加斜杠命令 / 挂钩子 | [plugins.md](./plugins.md) |
