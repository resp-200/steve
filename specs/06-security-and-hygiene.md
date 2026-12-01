# 规范 06：安全与发布卫生

> 级别：**强制**（`arch:test` 机检「发布卫生」）
> 适用：任何提交、任何会被发布的文件（源码、文档、测试夹具）
> 关联：[05-permissions-and-tools.md](./05-permissions-and-tools.md)

## 1. 永不入库

- `.env` 与整个 `.steve/`（仓库内的本地残留）**永不入库**，只提交 `.env.example`。
- 运行时状态统一写在 `~/.steve/`，天然在仓库外。

## 2. 公开文件里不许出现

`arch:test` 对**所有被 git 跟踪的文本文件**（`.ts .js .mjs .json .md .html .example .yml .yaml .sh`）扫描：

| 类型 | 说明 |
| --- | --- |
| 内网域名 | 网关域名、内部服务名 |
| 凭据片段 | key 前缀 + 数字片段 |
| 真实模型 id | 用 `mock` 或占位符代替 |
| 真名 | 署名统一用 `zhyoung` |
| 个人 home 路径 | `/Users/<真名>` 出现即视为泄漏；写成 `~` 或 `$HOME` |

文档里的网关一律写成 `https://your-gateway.example.com`。

## 3. 权限边界

- **安全边界在核心，插件只能加约束**（见 [05-permissions-and-tools.md](./05-permissions-and-tools.md) §5）。
- 非回环地址必须给 token；服务默认只监听回环。
- `--allow-local-tools` 默认关：客户端里的 agent 不该悄悄绕过客户端沙箱改本机文件。

## 4. 依赖

- 运行时依赖白名单见 [03-naming-and-style.md](./03-naming-and-style.md) §4。
- 新增依赖等于扩大了攻击面，必须写进提交说明并回答「标准库为什么不够」。

## 5. 提交前自查

```bash
npm run arch:test     # 架构契约 + 发布卫生
npm run verify        # 全套回归（含浏览器端到端）
```
