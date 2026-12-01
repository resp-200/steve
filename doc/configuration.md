# 配置：环境变量与状态目录

凭据与全部本地状态只认一个地方：`~/.steve/`（或 `$STEVE_HOME/`）。本页是**字段级别的参考**；
三种协议怎么选、怎么接网关的配方见 [model-integration.md](./model-integration.md)。

凭据只从 **`~/.steve/.env`** 读（**唯一**位置，与 cwd、与安装目录都无关）。真实环境变量永远最优先，其次是这个文件：

| 位置 | 用途 |
| --- | --- |
| `~/.steve/.env` | 唯一的配置文件：CLI / ACP / `steve-serve` 都读它，任何 cwd 下启动都一样 |
| `$STEVE_HOME/.env` | 想换一个状态目录时用（`STEVE_HOME=/path/to/dir`，测试也用它做隔离） |
| 客户端 `env` 块 | 只想在某个客户端里用某套凭据 |

`~/.steve/` 同时是**全部本地状态**的家（首次启动自动创建）：`.env`（凭据）、`admin.json`（管理后台）、`watch.json`（定时任务/触发器）、`mcp.json`、`extensions/`、`streams/`、`sessions/`、`logs/`、`blobs/`（图片字节，按 sha256 命名）、`audit.jsonl`。换工作目录不会换配置。

设计稿与实施记录：[`docs/personal-agent.md`](../docs/personal-agent.md)（把 steve 改造成 Personal Agent 的技术方案，含阶段划分与兼容矩阵；S0–S8 已全部落地，常驻服务的用法见 [`doc/serve.md`](serve.md)，其后的管理后台见 [`doc/admin.md`](admin.md)）。

专题文档都在 [`doc/`](README.md)：**[模型接入](model-integration.md)**（每个变量的含义、三种协议、常见配方）、
**[ACP server](acp-server.md)**（客户端接入、线协议、排查）、**[MCP](mcp.md)**（来源与优先级、`/mcp`、没实现什么）、
**[插件](plugins.md)**（API、钩子、失败语义、判据）、**[常驻服务](serve.md)**（`steve-serve` 的 HTTP/SSE、watch、审批）、**[管理后台](admin.md)**（`/admin` 的供应商/网关/定时任务/系统与重启语义）。

> 旧的写法（项目根目录/安装目录下的裸 `.env`，以及 `<cwd>/.steve/.env`）**已不再读取** —— 留着不会报错，只是被忽略；缺变量时的报错信息会直接指向 `.steve/.env`（`config:test` 有断言盯着这件事）。

> **升级提示**：从「状态目录统一到 `~/.steve`」之前的版本升上来，旧的 `admin.json` 可能还躺在 `<cwd>/.steve/` 或安装目录下。它不会被自动迁移，表现是管理后台「模型供应商」列表为空、概览里没有激活供应商（`.env` 里的 `LLM_*` 仍然生效，所以 CLI 看着正常，只是后台为空）。把它搬到 `~/.steve/admin.json` 即可，格式没变：
>
> ```bash
> cp .steve/admin.json ~/.steve/admin.json
> ```
>
> 不确定服务读的是哪个文件，让 serve 告诉你就好：`curl -s localhost:<端口>/admin/api/system` 返回的 `adminFile` 就是它实际读取的路径。

`~/.steve/` 在用户主目录下，天然不进仓库；仓库里的 `.steve/` 也在 `.gitignore` 里（`npm run arch:test` 会机检这一点）。

| 变量 | 必填 | 说明 |
| --- | --- | --- |
| `LLM_API_KEY` | ✅ | 鉴权用 key |
| `LLM_MODEL_ID` | ✅ | 模型名 |
| `LLM_BASE_URL` | ✅ | Anthropic 形如 `https://host/anthropic`（自动拼 `/v1/messages`）；OpenAI 形如 `https://host/v1` |
| `LLM_API` | | `anthropic-messages` / `openai-completions` / `openai-responses`，留空则按 baseUrl 自动判定 |
| `LLM_AUTH_STYLE` | | `auto`（默认）/ `bearer` / `api-key`，见下文「鉴权」 |
| `LLM_PROVIDER` | | 传给 pi 的 provider id，默认 `custom` |
| `LLM_REASONING` | | `true` 时显式请求 reasoning/thinking（网关自带思考的模型不设也会输出） |
| `LLM_IMAGES` | | 默认开启：声明模型能看图，图片才会真的发出去。只有接的是纯文本模型时才设 `0` |
| `LLM_CONTEXT_WINDOW` | | 上下文窗口。不设时用 `~/.steve/admin.json` 的 `contextWindow`（默认 **350000**，后台可改）；设了就优先于它，适合单机临时覆盖 |
| `LLM_MAX_TOKENS` | | 单次回复上限。不设时用 `~/.steve/admin.json` 的 `maxTokens`（默认 8192，后台可改）；设了就优先于它。Anthropic 协议必须带 `max_tokens`，它和窗口一起决定压缩触发点 |
| `LLM_SYSTEM_PROMPT` | | 替换提示词的身份正文（身份+工作方式）；场景层与环境信息仍会附加，见下文「系统提示词」 |
| `WEB_SEARCH_PROVIDER` | | `tavily` / `exa` / `brave` / `duckduckgo` / `wikipedia` / `none`；不设时有 key 用那家、没 key 用 DuckDuckGo。详见[联网](#联网web_search-与-web_fetch) |
| `TAVILY_API_KEY` / `EXA_API_KEY` / `BRAVE_API_KEY` | | 搜索厂商的 key；在 `/admin` →「系统 → 联网搜索」里也能填（写回 `~/.steve/.env`） |

## 命令行与批量场景

```bash
# POSIX
LLM_API_KEY=mock LLM_MODEL_ID=mock LLM_BASE_URL=http://127.0.0.1:8899/anthropic npm run dev
```

```powershell
# PowerShell
$env:LLM_API_KEY="mock"; $env:LLM_MODEL_ID="mock"; $env:LLM_BASE_URL="http://127.0.0.1:8899/anthropic"; npm run dev
```

## 相关代码

| 关注点 | 位置 |
| --- | --- |
| `.env` 查找链与解析、`Model` 构造 | `src/model/config.ts` |
| 运行时「现在该用哪个模型」 | `src/features/live-config.ts` |
| `~/.steve/admin.json` 读写 | `src/features/admin-config.ts` |
| 服务商请求头（模板、host 匹配、会话头） | `src/model/request-headers.ts` |
| 分层日志与运行时调级 | `src/features/logging.ts` |
