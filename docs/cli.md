# 终端 CLI

`steve` 是把同一个内核装进终端：REPL、单次提问、slash 命令、Ctrl+C 中断、显式续期。

| 关注点 | 位置 |
| --- | --- |
| CLI 入口（REPL / 单次提问 / slash 命令 / Ctrl+C） | `src/entries/cli.ts` |
| 投影后事件 → 终端渲染（按受众决定显示多少） | `src/entries/render.ts` |
| 启动参数与插件发现 | `src/extensions/discovery.ts` |

## 常用用法

```bash
steve                        # 交互式对话
steve "现在几点？"             # 单次提问
steve --read-only            # 只读模式（默认写 / 执行前会在终端问 y/n）
steve --yes                  # 所有审批自动同意（毁灭性命令仍拒绝）
steve --resume <id>          # 显式续期某个会话（退出时会打印这条命令）
steve --no-sessions          # 不落盘
steve --version              # 打印 package.json 里的版本
```

## 设计取舍

- **显式续期**，不自动接上次上下文：想开一个干净会话不必先删文件，「为什么模型记得上次的事」也更好解释。
- **CLI 与 ACP 共用同一个 session store 与文件格式**，终端里聊完可以接着在编辑器里聊。
- **`/new` 之后也会落盘**，否则续期会把刚丢弃的历史接回来。
- **slash 命令只有一份实现（在插件里）**：host 级只留 `/exit` `/quit` `/plugins`，其余（`/help` `/tools` `/model` `/stats` `/mcp` `/new` …）都由插件提供，两端一致。
- **CLI 要求启动时就有可用模型**（交互式会话没模型无从谈起）；常驻服务则允许「先跑起来再在控制台配」，见 [serve.md](./serve.md)。

> PowerShell 下环境变量写法与 POSIX 不同，示例同时给两种，见 [doc/acp-server.md](../doc/acp-server.md) 与 `.env.example`。
