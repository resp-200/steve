# 技能（Skill）

技能是**一份按需加载的操作手册**：平时只在系统提示里露出名字和一句话用途，模型真要用的时候才去读正文，正文里提到附件才去读附件。

和 MCP 的区别：MCP 是「外部工具」，技能是「怎么做」的知识——不需要起进程、不需要协议，就是一个目录加一个 markdown 文件。和系统提示词的区别：提示词里写的是**始终生效**的规矩，技能是**可能用得上**的方法，写多了会占满每一次请求的上下文。

## 一个技能就是一个目录

```
~/.steve/skills/
  release-notes/
    SKILL.md          # front matter + 正文
    templates.md      # 附件，可选，可以多层子目录
```

`SKILL.md` 的格式：

```markdown
---
name: release-notes
description: 把上个版本以来的提交整理成一份发布说明
---

# 发布说明

1. 跑 `git log --oneline <上个版本>..HEAD`。
2. 按 feat / fix / chore 分类，一条一行。
3. 附件里有现成的模板，读一下再写。
```

- **`description` 是唯一决定「要不要打开」的东西**，所以它必须写「什么时候该用它」，而不是「它是什么」。长度上限 300 字符。
- **`name` 必须和目录名一致**（`^[a-z0-9][a-z0-9._-]*$`）。写了但不一致时，以目录名为准，并在控制台把声明值标出来。
- front matter 只支持 `key: value`、引号、以及 `|` / `>` 两种块标量——够用，且不需要解析 YAML。
- **没有 front matter 的目录不算技能**：会被列进「问题」而不是静默忽略，因为作者显然想写一个技能。

## 渐进式披露：三层，一层比一层贵

| 层 | 进到哪里 | 代价 |
| --- | --- | --- |
| 名字 + description | 每一次请求的系统提示 | 每个技能一行，几十个技能也只占几百字 |
| 正文 | 只有模型调用 `skill` 工具时 | 一个工具结果 |
| 附件 | 模型再调一次 `skill` 并传 `file` | 一个工具结果 |

系统提示里那一段长这样（`skillCatalogPrompt()`）：

```
# 可用技能

下面是可以按需打开的操作手册：先看名字和用途，真正要做这件事时再用 `skill` 工具读正文。

- release-notes：把上个版本以来的提交整理成一份发布说明
- weekly：每周写一次周报

要用某个技能时先调用 `skill` 工具把正文读出来，不要凭描述猜内容。
```

`skill` 工具（`src/features/skill/tool.ts`）：

| 参数 | 说明 |
| --- | --- |
| `name` | 技能名。找不到时**抛错**，并在错误里列出已装的技能名，模型不用去翻目录 |
| `file` | 可选，读同目录下的附件。绝对路径和 `..` 越界一律拒绝 |

工具标了 `permission: "auto"`（只读，只读技能目录里的文件）。失败一律 `throw`——按工具契约，抛错才会变成 `isError` 交给模型，返回的空内容会被当成「读到了，但是空的」。

正文末尾会自动追加一行 `附带文件（读的时候再调 skill 并传 file）：templates.md、…`，所以模型知道还有东西可读，而不用把附件目录也塞进正文。

## 热部署：改文件、控制台保存，都是下一条消息生效

服务里没有「重新加载技能」这一步，因为没有任何东西被缓存住：

- **静止态**：`skillCatalog` 是一个内存快照，`refreshSkills()` 重读整个目录。
- **改文件**：`watch(skillsRoot, { recursive: true })` 监听整棵树，事件进来后用一个 `name:size:mtimeMs` 的指纹去抖，指纹变了就 `refreshSkills("file changed")`。
  - 之所以不是 `watchFile`（轮询）：改 `SKILL.md` 不会改父目录的 mtime，轮询单文件在本机收不到事件，试过，不行。
  - 之所以是递归 watch：每个技能一个 watcher 在 serve 里同样收不到——建 watcher 之后才出现的子目录不会被它盯上。
  - 递归 watch 在 macOS / Windows 是原生能力，Linux 需要 Node 20+；失败时 `.on("error")` 只记日志降级，技能仍然能用，只是要等下次控制台操作。
- **控制台保存**：写完文件后先记一次指纹再 `refreshSkills("console save")`，避免文件 watch 再触发一次重复重载。
- **下一条消息**：`createRunWorker({ skills: skillsPrompt })` 每次组装系统提示时现读，所以改完的下一条消息就生效——同一个 pid，不重启。

## `/skills` 指令

飞书、微信、HTTP 里发 `/skills`（或控制台直接看「技能」页）会列出当前装了什么：名字、描述、坏技能的原因。它走的是 `runChatCommand()`，**不花模型轮次**——命令在服务端直接回答。

## 控制台

「技能」页（`#/skills`）三块：左侧列表（名字、描述、体积、问题标记），中间详情（模型会看到的正文原样展示 + 附件清单），右下的新建/编辑表单（名字、描述、正文）。

对应接口：

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/admin/api/skills` | `{ dir, skills, problems, ok }` |
| GET | `/admin/api/skills/body?name=` | `{ ok, name, body, files, … }`，404 时 `{ ok: false, error }` |
| POST | `/admin/api/skills/save` | `{ action: "save", name, description, body }` 或 `{ action: "delete", name }`，返回 `restartRequired: false` 与新列表 |

保存走的是和模型完全一样的加载器（`readSkillCatalog` / `writeSkill`），所以控制台里看到的正文就是模型会读到的正文，不存在两套数据。

## 代码位置

| 文件 | 管什么 |
| --- | --- |
| `src/features/skill/catalog.ts` | 目录扫描、front matter 解析、读写与校验、系统提示片段、`describeSkillCatalog()` |
| `src/features/skill/tool.ts` | `skill` 工具的 schema、参数校验与结果形状 |
| `src/extensions/builtin/local-tools.ts` | 注册 `skill` 工具与 `/skills` 命令（能力实现由插件交出，入口层不知道技能） |
| `src/model/prompt.ts` | `composeSystemPrompt({ skills })` 把目录压进系统提示（scene 之后、details 之前） |
| `src/features/agent/worker.ts` / `agent/runtime.ts` | 每次组装提示时现读 `skills()` |
| `src/entries/serve.ts` | 快照、文件 watch、控制台接线 |
| `src/entries/admin/routes.ts` / `admin/page.ts` | 三条接口与「技能」页 |
| `scripts/skill-test.mjs` | 42 项断言：渐进式披露、热部署、控制台增删改、坏技能隔离 |

## 边界与已知限制

- **技能不会自动执行**。它只是正文；模型读完自己决定怎么做，写的命令仍走权限与审批那一层。
- **只从 `~/.steve/skills` 读**（`STEVE_HOME` 可覆盖）。项目级技能（仓库里的 `.steve/skills`）还没做——`docs/roadmap.md` 里记着。
- **附件按需读**，不递归预读；正文里引用附件路径是作者的写作责任，工具只负责按名字读。
- 正文上限 200 000 字符、description 上限 300 字符，超了在控制台报错而不是截断。
