# 规范 08：Git 与发布

> 级别：**强制**
> 适用：提交、推送、版本号、发布
> 关联：[06-security-and-hygiene.md](./06-security-and-hygiene.md)、[09-docs-and-release.md](./09-docs-and-release.md)

## 1. 提交

- 提交信息**中文**、结构化：标题（`type(scope): 一句话`）+ 正文分段（新增 / 改动 / 测试 / 回归）。
- **一个提交一个主题**：重构与功能分开，格式化与逻辑分开。
- 提交要跳过用户全局的 lefthook：`LEFTHOOK=0 git commit ...`。

## 2. 推送

- push 必须绕开全局代理（对 `github.com:443` 会 `SSL_ERROR_SYSCALL`）：
  `git -c http.proxy= -c https.proxy= push origin <branch>`。
- **历史改写只在明确 lease 下**：`--force-with-lease=main:<sha>`，绝不 blind force。

## 3. 发布

- **发布只由合入 `main` 触发**：`.github/workflows/release.yml` 监听 `push: branches: [main]`，版本号是新的就发布、还是旧的只验证。
- 所以「要不要发」体现在「`package.json` 的 version 变没变」上，而不是「有没有人记得跑 npm publish」。
- 发布前跑 `npm run verify:ci`（与本地同一套，跳过浏览器）。
- 走 npm trusted publishing（OIDC），仓库里没有任何长期 token。

## 4. 版本号

- **只有 `package.json` 一处**（`model/version.ts` 是唯一读取点），源码里不得出现写死的版本号（`arch:test` 会查）。
- `steve --version`、ACP 握手、MCP clientInfo 都从 `package.json` 读。

## 5. 提交前

```bash
npm run typecheck && npm run verify
```
