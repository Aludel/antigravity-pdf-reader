# 单书项目工作区与跨会话记忆

每本在 PDF Reader 中导入或打开的 PDF 都会在 `~/Documents/PDF Notes/Books/<书名>--<文档版本标识>/`（受 `PDF_READER_NOTES_DIR` 控制，按 `doc_id` 与文件指纹区分不同书目及换版，并自动规避 Windows 保留名与截断冲突）自动获得一个独立项目目录，让 Agent 在重开会话后仍能完整保留该书的学习上下文、思考沉淀和插件实时状态。

## 目录结构

```text
~/Documents/PDF Notes/Books/<书名>--<文档版本标识>/
├── AGENTS.md        # 代码按固定模板确定性生成的项目入口规则（仅绑定十六进制 doc_id，绝不写入文件名或原文；永不覆盖用户修改）
├── STATUS.md        # 插件自动刷新的只读状态面板（当前页、批注数、知识导图进度、待学先修队列）
├── BOOK_BRIEF.md    # 书本导读、章节脉络与前置知识（可由 pdf-init 或 pdf_memory_write 渐进完善）
├── STUDY_LOG.md     # 按时间追加的跨会话学习日志（卡点、顿悟、结论、待跟进问题、续读入口；支持 idempotency_key 幂等重试）
├── sessions/        # 单次深度会话的复盘卡片（YYYY-MM-DD_<主题>.md）
└── Recovery/        # 冲突草稿和旧版导读小节更新前的备份（JSON）
```

## 两种使用方式（双通道打通）

1. **直接把这本书的目录当项目打开**：
   - 在阅读器顶栏进入「更多（`···`）→ 打开书本项目目录」，即可在访达中打开该书文件夹。
   - 用 Antigravity 将该目录打开为工作区后，Antigravity 会在每次新开会话时自动加载其中的 `AGENTS.md`，引导 Agent 先查询实时插件状态（`pdf_current`、`pdf_knowledge_read`）再恢复历史记忆（`pdf_memory_read`）。
2. **在任意其他工作区侧边栏看书**：
   - 即使当前会话的工作区不是这本书的目录，只要调用 `pdf_current()`，返回结果中的 `book_project` 也会直接透出项目路径、日志条数、会话卡数和实时知识导图统计（`knowledge_stats`）。
   - Agent 据此调用 `pdf_memory_read()` 与 `pdf_knowledge_read()` 即可无缝接续上次的进度与思考。

## 关键机制边界与安全约束

- **唯一真相源（Single Source of Truth）**：
  - 当前页码、页码偏移、高亮/批注、知识导图节点/连线及掌握进度（未学 `0` / 已学 `1` / 已复习 `2` / 再次提及次数）永远以 `.pdfnotes/knowledge.db` 为权威来源。
  - `STATUS.md` 会在注册打开文档、翻页/改偏移、增删批注、修改知识导图或写入学习记忆后自动刷新，仅作为只读快照方便浏览，不作为反向写入源。
- **防间接提示词注入与符号链接逃逸**：
  - `AGENTS.md` 仅由后端代码按确定性模板生成，只填入经正则校验的十六进制 `doc_id`，**绝不把 PDF 文件名、正文、OCR 文本或模型输出写入 `AGENTS.md`**。
  - 读写路径一律拒绝符号链接（`Books/`、书目目录、`sessions/` 与各记忆文件）并校验目录包含边界；写入前读取失败直接报错，绝不把不可读文件当空文件覆盖。
  - `pdf_memory_write` 不修改已有的 `AGENTS.md`。大日志读取只取限定长度的尾部，写入时分块校验并生成临时副本，不向原文件的共享硬链接直接追加。
- **非破坏性与数据保留**：
  - `pdf_memory_read` 与 `pdf_current` 为纯只读接口，调用时不创建任何文件或目录。
  - `pdf_memory_write` 只做原子创建、追加或按标题更新小节，绝不删除文件或覆盖用户已编辑的 `AGENTS.md`，也不会改动知识导图的学习掌握度。
  - 从书库移出 PDF（`forget_doc`）时会保留 `Books/<书名>/` 目录；再次打开同一 PDF 时自动重新关联原目录。
  - 私有 ChatGPT 连接器（`server/chatgpt_mcp.py`）默认提供 3 个令牌隔离工具，可选开启单轮页内回传，不暴露本地项目目录或记忆读写工具。

## 写入中断、重试和冲突

- **报错不等于回滚。** 导读、日志和复盘卡的写入会先登记，再发布文件，最后更新计数。中途断线或写入失败后，下次初始化或写入会继续未完成的步骤。复盘卡已经出现、日志索引尚未写入时也一样。只读的 `pdf_memory_read()` 不触发恢复。
- **需要重试时，从第一次写入起使用唯一的 `idempotency_key`。** 例如首次调用 `pdf_memory_write(doc=book_id, target="session", title="第一章", content="复习要点", idempotency_key="chapter-1-review-001")`，超时后请原样重试。每本书保留最近 200 个键的结果，成功重放会返回 `replayed: true`。未带键的两次写入视为不同请求；不要盲目重发，先初始化并核对日志与复盘卡。
- **旧版导读恢复。** 如果旧版记录没有原文摘要，只有文件早于待处理记录且其他小节一致时，才能自动替换已有小节。替换之前先在该书的 `Recovery/` 中保留 `previous_brief` 备份；无法核对时转入冲突处理。
- **外部编辑冲突时，先核对两个版本。** 当前文件保留编辑器的内容，未完成的草稿保存在该书 `Recovery/` 下。错误提示和 `pdf_memory_read().last_conflict.path` 给出草稿路径。根据 `updated_brief`、`delta.append`（旧版为 `updated_log`）或 `session_doc` 手动合并需要的内容；若复盘卡已存在，先核对 `candidate_name`，不要重复创建。冲突已归档，不会阻塞其他写入；同一键仍返回冲突，修订后的新请求请使用新键。无需编辑私有日志。
