# 单书项目工作区与跨会话记忆

每本在 PDF Reader 中导入或打开的 PDF 都会在 `~/Documents/PDF Notes/Books/<书名>--<文档版本标识>/`（受 `PDF_READER_NOTES_DIR` 控制，按 `doc_id` 与文件指纹区分不同书目及换版，并自动规避 Windows 保留名与截断冲突）自动获得一个独立项目目录，让 Agent 在重开会话后仍能完整保留该书的学习上下文、思考沉淀和插件实时状态。

## 目录结构

```text
~/Documents/PDF Notes/Books/<书名>--<文档版本标识>/
├── AGENTS.md        # 代码按固定模板确定性生成的项目入口规则（仅绑定十六进制 doc_id，绝不写入文件名或原文；永不覆盖用户修改）
├── STATUS.md        # 插件自动刷新的只读状态面板（当前页、批注数、知识导图进度、待学先修队列）
├── BOOK_BRIEF.md    # 书本导读、章节脉络与前置知识（可由 pdf-init 或 pdf_memory_write 渐进完善）
├── STUDY_LOG.md     # 按时间追加的跨会话学习日志（卡点、顿悟、结论、待跟进问题、续读入口；支持 idempotency_key 幂等重试）
└── sessions/        # 单次深度会话的复盘卡片（YYYY-MM-DD_<主题>.md）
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
  - `pdf_memory_write` 严禁修改 `AGENTS.md`，支持 `idempotency_key` 防止重试重复追加，多文件会话写入失败自动回滚；大日志读取采用尾部定界 seek 读取，避免内存放大。
- **非破坏性与数据保留**：
  - `pdf_memory_read` 与 `pdf_current` 为纯只读接口，调用时不创建任何文件或目录。
  - `pdf_memory_write` 只做原子创建、追加或按标题更新小节，绝不删除文件或覆盖用户已编辑的 `AGENTS.md`，也不会改动知识导图的学习掌握度。
  - 从书库移出 PDF（`forget_doc`）时会保留 `Books/<书名>/` 目录；再次打开同一 PDF 时自动重新关联原目录。
  - 私有 ChatGPT 连接器（`server/chatgpt_mcp.py`）严格保持 3 个令牌隔离工具，不暴露本地项目目录或记忆读写工具。
