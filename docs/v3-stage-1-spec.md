# Antigravity PDF Reader v3 · 第一阶段（M1）详细开发文档

> 本文以 v2.0.0（`2541966`）为设计基线，记录 V3 目标与后续契约修订。当前实现与验收情况见[开发进度](PROGRESS.md)。

> 所属里程碑：**Stage 1 (M1) — 底座升级与核心阅读交互闭环**
> 目标：在不破坏任何现有 v2 功能与 `TestMcpStaticSafety` 测试的前提下，完成 **SQLite 存储迁移、前端模块化拆分、顶部多截图勾选托盘、AI 呼吸灯与批注写入（兼容非 OCR 扫描件）、离线 KaTeX 公式双态编辑、以及半屏类 Typora 笔记面板**。

---

## 1. 阶段范围与验收边界

### 1.1 本阶段必须完成（In-Scope）
1. **SQLite 存储内核 (`server/pdf_db.py`) + 自动迁移**：将 `library.json`、`docs/<id>.json`、`cache/ocr_<id>.json` 无损迁移至 `.pdfnotes/knowledge.db`（WAL 模式），同时保留 `.md` 镜像与现有 14 个 MCP 工具 100% 行为兼容。
2. **前端模块化重构与 Sidecar 安全加载器**：将 `sidecars/reader/app.js` 拆分为严格无环 DAG 的 `sidecars/reader/modules/*.js`，在 `loader.js` 中实现**拓扑 `blob:` URL 重写加载**，确保在 Antigravity `plugin://` 代理下零 401 错误、且无需构建工具。
3. **顶部多截图勾选托盘 (`tray.js`)**：支持连续框选多张图、单独勾选/反选、附带疑惑文本、一键“挂载到对话”（升级 `pdf_current()` 一次返回所有勾选截图）或一键“AI 写入 PDF 批注”。
4. **AI 写入 PDF 批注与 Claude 风格呼吸灯 (`ai-annot.js`)**：
   - 支持原生 PDF（文本高亮锚定）与**非 OCR 扫描件**（`kind: "area"` 归一化 `bbox` 锚定）。
   - 统一采用 **异步任务 + 300ms 状态轮询（`/api/ai/task-status`）**，兼容 Antigravity Sidecar（不支持 SSE）与 Standalone HTTP：显式选择直连且已配置 API Key 时 Node 后台流式消费 LLM 并更新内存进度；未配置时界面仅提供宿主动作，使用 MCP `ai_tasks` 队列交由宿主 Agent 接单并调 `pdf_add_note` 回写。
5. **离线 KaTeX 公式渲染与双态自由编辑 (`md-math.js`)**：批注、悬浮窗、半屏笔记均支持 `$...$` 与 `$$...$$` 实时渲染，点击切换渲染态与 Markdown 源码编辑态。
6. **半屏类 Typora 笔记面板与无冲突双向同步 (`notes-split.js`)**：取代小浮窗 `#page-note`，提供 50%/50% 可拖拽左右分屏（窄屏自动上下分屏），清晰隔离“当前页笔记（SQLite 单向渲染到 `.md`）”与“整书 `My Notes` 自由区（与外部 Typora 双向同步 + 乐观锁防覆盖）”。

### 1.2 本阶段明确不做（Out-of-Scope，留待 M2/M3）
- 知识导图 / 星图双视图渲染与 Gemini 四角星状态机（M2）。
- 无目录 PDF 自动建索引、后台全书 OCR 队列、按知识点分级反查（M3）。

---

## 2. 数据库 Schema 与 v2 → v3 无损迁移设计

### 2.1 新建模块：`server/pdf_db.py`（纯 Python 标准库 `sqlite3`）

核心设计原则：
- **只读连接隔离与 AST 静态安全**：
  - `server/pdf_db.py` 必须加入 `tests/test_mcp_server.py` 的 `SERVER_MODULES` 接受跨模块 AST 调用图审查。
  - 提供独立只读函数 `connect_ro()`：先检查 `DB_FILE.is_file()`，不存在直接返回 `None`，门面在迁移标记提交前只读查询旧 JSON；存在则使用 `sqlite3.connect(f"file:{DB_FILE}?mode=ro", uri=True)` 打开。`connect_ro()` 与 `connect_rw()` 必须是**彻底分离的函数**（禁止写成 `connect(readonly=True)` 这类带分支的统一入口，因为 `TestMcpStaticSafety` 的静态 AST 扫描会同时遍历 `if/else` 两条路径）。`connect_ro()` 及其全部只读查询函数内部**严禁**出现 `mkdir`、`FileLock`、`write_*` 或调用 `connect_rw()`，空目录与纯 v2 目录只读时不得创建任何文件。已有 WAL 库允许 SQLite 创建辅助文件，但书目、批注和 Markdown 内容必须保持一致。验证 `TestMcpStaticSafety` 与 `test_read_only_tools_leave_zero_files_on_disk` 100% 通过。
- **读写连接配置**：`connect_rw()` 启用 `PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;`，彻底消除跨进程 `FileLock` 轮询竞争。
- **向后兼容门面**：`pdf_store.py` 保留全部既有公开函数签名（`load_library`, `save_library`, `load_items`, `save_items`, `read_ocr_cache_page` 等）；`pdf_ocr_mac.py` 写入 `ocr_pages` 表时在事务提交后更新 `CACHE_DIR/ocr_<doc_id>.json` 兼容文件，确保既有单测零破坏。

### 2.2 Stage 1 建表 DDL

```sql
CREATE TABLE IF NOT EXISTS schema_meta (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS documents (
  id               TEXT PRIMARY KEY,
  fp               TEXT NOT NULL,
  path             TEXT NOT NULL,
  name             TEXT NOT NULL,
  title            TEXT NOT NULL,
  meta_title       TEXT NOT NULL DEFAULT '',
  pages            INTEGER NOT NULL DEFAULT 0,
  size             INTEGER NOT NULL DEFAULT 0,
  mtime            INTEGER NOT NULL DEFAULT 0,
  last_page        INTEGER NOT NULL DEFAULT 1,
  pdf_offset       INTEGER NOT NULL DEFAULT 0,
  page_labels_json TEXT DEFAULT NULL,
  md_name          TEXT NOT NULL,
  doc_kind         TEXT NOT NULL DEFAULT 'unknown',
  init_stage       TEXT NOT NULL DEFAULT 'L0',
  added_at         TEXT NOT NULL,
  opened_at        TEXT NOT NULL,
  updated_at       TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_documents_fp ON documents(fp);
CREATE INDEX IF NOT EXISTS idx_documents_opened ON documents(opened_at DESC);

-- 每本书使用稳定 ID，遗忘后仍可保留批注外键；同时持久化每书批注/托盘/OCR 版本号供轮询签名与兼容镜像重建使用。
CREATE TABLE IF NOT EXISTS document_keys (
  id                TEXT PRIMARY KEY,
  items_version_seq INTEGER NOT NULL DEFAULT 0,
  tray_version_seq  INTEGER NOT NULL DEFAULT 0,
  ocr_version_seq   INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS forgotten_documents (
  id TEXT PRIMARY KEY REFERENCES document_keys(id),
  fp TEXT NOT NULL, md_name TEXT, pdf_offset INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS annotations (
  id               TEXT NOT NULL,
  doc_id           TEXT NOT NULL REFERENCES document_keys(id) ON DELETE CASCADE,
  kind             TEXT NOT NULL,          -- highlight | area | note | qa | ai_note
  page             INTEGER NOT NULL,
  color            TEXT NOT NULL DEFAULT 'yellow',
  quote            TEXT NOT NULL DEFAULT '',
  prefix           TEXT NOT NULL DEFAULT '',
  suffix           TEXT NOT NULL DEFAULT '',
  comment          TEXT NOT NULL DEFAULT '',
  question         TEXT NOT NULL DEFAULT '',
  answer           TEXT NOT NULL DEFAULT '',
  conversation_id  TEXT NOT NULL DEFAULT '',
  answered_at      TEXT NOT NULL DEFAULT '',
  answer_status    TEXT NOT NULL DEFAULT '',
  rects_json       TEXT NOT NULL DEFAULT '[]',
  anchor_fp        TEXT NOT NULL DEFAULT '',
  image            TEXT NOT NULL DEFAULT '',
  author           TEXT NOT NULL DEFAULT 'user',
  source_task_id   TEXT NOT NULL DEFAULT '',
  created_at       TEXT NOT NULL,
  updated_at       TEXT NOT NULL,
  PRIMARY KEY (doc_id, id)
);
CREATE INDEX IF NOT EXISTS idx_annotation_lookup ON annotations(id);
CREATE INDEX IF NOT EXISTS idx_annotations_doc_page ON annotations(doc_id, page);

CREATE UNIQUE INDEX IF NOT EXISTS idx_task_note ON annotations(source_task_id) WHERE source_task_id <> '';

CREATE TABLE IF NOT EXISTS capture_tray (
  id               TEXT PRIMARY KEY,
  doc_id           TEXT NOT NULL REFERENCES document_keys(id) ON DELETE CASCADE,
  page             INTEGER NOT NULL,
  kind             TEXT NOT NULL,          -- area | selection
  quote            TEXT NOT NULL DEFAULT '',
  bbox_json        TEXT DEFAULT NULL,
  image_rel        TEXT NOT NULL DEFAULT '',
  selected         INTEGER NOT NULL DEFAULT 1,
  sort_order       INTEGER NOT NULL DEFAULT 0,
  created_at       TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_tray_doc ON capture_tray(doc_id, sort_order, created_at);

CREATE TABLE IF NOT EXISTS ai_tasks (
  id               TEXT PRIMARY KEY,
  doc_id           TEXT NOT NULL REFERENCES document_keys(id) ON DELETE CASCADE,
  owner_id TEXT,
  lease_expires_at INTEGER,
  execution_mode   TEXT NOT NULL CHECK (execution_mode IN ('direct','mcp')),
  target_mode      TEXT NOT NULL,          -- pdf_annotation | chat_handoff
  status           TEXT NOT NULL,          -- queued | thinking | streaming | anchoring | done | error | cancelled
  prompt           TEXT NOT NULL,
  source_fp TEXT NOT NULL,
  expires_at INTEGER,  -- 聊天交接到期的 UTC Unix 秒
  snapshot_json    TEXT NOT NULL,          -- 有序截图资产引用、摘要、问题与锚点，提交后固定
  anchor_page      INTEGER NOT NULL DEFAULT 0,
  anchor_bbox_json TEXT DEFAULT NULL,
  anchor_quote     TEXT NOT NULL DEFAULT '',
  result_text      TEXT NOT NULL DEFAULT '',
  result_note_id   TEXT NOT NULL DEFAULT '',
  error_msg        TEXT NOT NULL DEFAULT '',
  created_at       TEXT NOT NULL,
  updated_at       TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ai_tasks_doc_status ON ai_tasks(doc_id, status, updated_at DESC);

CREATE TABLE IF NOT EXISTS ocr_pages (
  doc_id           TEXT NOT NULL REFERENCES document_keys(id) ON DELETE CASCADE,
  page             INTEGER NOT NULL,
  fp               TEXT NOT NULL,
  lang             TEXT NOT NULL DEFAULT 'zh-Hans,en-US',
  text             TEXT NOT NULL DEFAULT '',
  blocks_json      TEXT NOT NULL DEFAULT '[]',
  updated_at       TEXT NOT NULL,
  PRIMARY KEY (doc_id, page)
);

-- OCR 兼容镜像（cache/ocr_<doc_id>.json）待重建队列；提交后按文档串行重建，仅清除同版本待办。
CREATE TABLE IF NOT EXISTS ocr_mirror_pending (
  doc_id         TEXT PRIMARY KEY REFERENCES document_keys(id) ON DELETE CASCADE,
  target_version INTEGER NOT NULL,
  updated_at     TEXT NOT NULL
);

-- My Notes 冲突工作草稿与每书单调递增版本号（清除草稿文本后保留 draft_version 防止旧标签页复活草稿）。
CREATE TABLE IF NOT EXISTS notes_drafts (
  doc_id                TEXT PRIMARY KEY REFERENCES document_keys(id) ON DELETE CASCADE,
  draft_version         INTEGER NOT NULL DEFAULT 0,
  draft_text            TEXT DEFAULT NULL,
  base_my_notes_version TEXT NOT NULL DEFAULT '',
  draft_path            TEXT NOT NULL DEFAULT '',
  updated_at            TEXT NOT NULL
);
```

> 说明：全库级 `libSig` 使用 `schema_meta('lib_version_seq')` 持久化单调递增整数生成；每书级 `itemsSig` / `traySig` 使用 `document_keys.items_version_seq` / `tray_version_seq` 生成。

### 2.3 幂等无损迁移流程 (`migrate_v2_if_needed()`)

触发时机：仅在首次写操作（`connect_rw()`）且 `schema_meta['v2_migrated']` 不存在时执行，只读调用永不触发迁移：

1. 首迁含 v2 数据的书库前进入维护流程：关闭共用该目录的 Sidecar、Standalone、MCP 及其 worker，更新所有入口，再由单一迁移进程执行切换。无法确认旧写入者已退出时保持 JSON 只读模式，提示完成宿主升级。旧二进制无法识别 SQLite 门禁，手动重新启动旧版访问同目录不在兼容范围内。检查是否存在旧版 `LIBRARY_FILE` (`library.json`)。
2. 以 BEGIN IMMEDIATE 取得写锁后再次检查迁移标记，已完成则跳过。否则在同一事务内：
   - 先为两组 ID 建立 document_keys，再将 docs 导入 documents（updated_at 依次取记录自身非空 updated_at、opened_at、added_at，均缺失时使用本次迁移时间）、forgotten 导入 forgotten_documents。恢复书目按指纹复用原 ID，在同一事务中移回活动书目并保留批注关联。失败回滚，下一次写入可重试。
   - 遍历 `DOCS_DIR/*.json`，逐条导入 `annotations`（保留原 `id`、`created_at`、`rects`、`image`）。
   - 遍历 `CACHE_DIR/ocr_*.json`，导入 `ocr_pages`。
   - 写入 `schema_meta('schema_version', '3.1')` 与 `schema_meta('v2_migrated', local_iso())`。
3. 事务提交成功后，**不删除**原书目和批注 JSON，将其保留为只读历史备份。OCR JSON 是可重建的兼容镜像：在 OCR 事务中记录待同步文档，提交后按文档串行从 SQLite 最新页数据原子重建；成功后仅清除相同版本的待办，失败或重启后由写入 worker 重试。后续读写均以 `knowledge.db` 为准，通过写事务内递增的持久化 `version_seq` 生成 `libSig` 与 `itemsSig` 供前端轮询。

---

数据库升级由一个入口管理，按 `server/pdf_db.py` 中的 `SCHEMA_UPGRADES` 有序推进。3.1 首迁后，3.2 新建图谱表，3.3 新建索引和证据表。**3.4** 新增 `capture_tray.source_fp`、版本索引和写入校验，以及 `graph_runs` 表。旧托盘记录保留原样，但不展示或发送无法确认版本的选区。升级后，旧进程写入没有版本的选区会明确失败，需重新加载阅读器。**3.5 预留给 M4 的 `review_reminders`**，3.4 不包含提醒表。

写入者在 `BEGIN IMMEDIATE` 后重读版本，在同一事务内依次执行缺失的增量 DDL、数据转换及版本更新。失败回滚，重启从最后一次提交续跑。只读调用不触发迁移；需要新版功能时返回待升级状态。识别到更高或未知版本时拒绝读写并提示更新。各阶段附带上一版本书库测试，M4 另验收从 3.1 直升、失败重试和旧客户端打开新版库。

### 2.4 迁移后的既有调用路径

- `pdf_edit_note(note_id)` 省略 doc 时由存储门面按批注 ID 查询所属文档，按 id 索引列出匹配书目（迁移前遍历旧存储）。唯一命中时编辑；多书命中返回候选 doc_id，等待调用方指定书目后才写入。显式 doc 按复合主键 (doc_id,id) 定位。
- `cleanup_orphan_captures` 在迁移完成后从 SQLite 批注、托盘、所有未终结任务快照以及运行时 active_context 收集引用。保留原有文件年龄门槛。引用读取失败则跳过清理。删除前与截图引用的创建及发布使用同一跨进程互斥机制，在锁内复查引用；迁移期间暂停清理。
- 迁移并读回每条历史问答的 conversation_id 和 answered_at，保留原值，旧记录缺失字段时使用空字符串。

## 3. 后端接口契约（RPC / HTTP / MCP）

### 3.1 `pdf_store.py --stdio-worker` 新增 RPC 方法

保留全部既有 15 个 RPC 方法签名不变，新增以下方法：

| RPC Method | 入参 (`params`) | 返回 (`result`) | 说明 |
| :--- | :--- | :--- | :--- |
| `tray_list` | `{ doc }` | `{ items: TrayItem[], sig }` | 返回当前文档托盘内所有截图/选区 |
| `tray_add` | `{ doc, page, kind, quote?, bbox?, image_base64? }` | `{ item, items, sig }` | 保存 PNG 到 `.pdfnotes/captures/tr_<id>.png` 并入队（默认 `selected=1`） |
| `tray_update` | `{ doc, id, expected_sig, selected?, sort_order? }` | `{ item, sig }` | 切换单张图勾选状态或排序 |
| `tray_remove` | `{ doc, id, expected_sig }` | `{ ok, sig }` | 从托盘移除指定项 |
| `tray_clear` | `{ doc, expected_sig, only_selected?: false }` | `{ removed, sig }` | 清空托盘或仅清空已勾选项 |
| `tray_handoff` | `{ doc, prompt, tray_ids, idempotency_key }` | `{ handoff_id, task, expires_at }` | 创建 `target_mode='chat_handoff'` 不可变快照任务（24h 有效）供宿主 `pdf_current(handoff_id=...)` 拉取 |
| `ai_task_create` | `{ doc, execution_mode, target_mode, prompt, tray_ids, anchor_page, anchor_bbox?, anchor_quote? }` | `{ task }` | 保存提交快照；宿主任务初始 queued，直连任务初始 thinking |
| `ai_task_update` | `{ id, owner_id, expected_status, stage }` | `{ task }` | 只推进运行阶段；终态经专用事务提交 |
| `ai_task_list` | `{ doc, active_only?: true }` | `{ tasks }` | 供前端轮询或重连恢复呼吸灯状态 |
| `notes_my_read` | `{ doc }` | `{ path, my_notes, full_md, draft_text, draft_version, proposed_md, proposed_hash, my_notes_version, mtime_ms, md_sig }` | 读取 `<书名>.md` 中 `My Notes` 自由区内容与整书只读预览 |
| `notes_my_write` | `{ doc, my_notes, base_my_notes_version, expected_draft_version }` | `{ ok, draft_version, my_notes_version, mtime_ms, md_sig, conflict?, external_my_notes?, draft_path? }` | **仅替换 `USER_START..USER_END` 区间**并重渲染下半部分自动批注；若当前自由区内容版本（原文 SHA-256）与编辑基线不匹配则返回 `conflict: true` 不覆盖 |
| `notes_my_confirm` | `{ doc, expected_draft_version, expected_merged_md_hash }` | `{ ok, conflict?, draft_version }` | expected_merged_md_hash 必须等于服务端为该书该草稿版本生成的 proposed_hash。持锁重算含草稿的预览摘要并核对磁盘全文摘要，三者相等才可继续，按草稿版本条件清除；任一不匹配即保留草稿。 |

### 3.2 `sidecars/reader/main.mjs` 新增路由（全面兼容 Sidecar 与 Standalone）

1. **多图托盘 API**：`POST /api/tray/list`、`/api/tray/add`、`/api/tray/update`、`/api/tray/remove`、`/api/tray/clear`、`POST /api/tray/handoff`（调用 `tray_handoff` 固化聊天交接并返回 `handoff_id`）。
2. **AI 批注异步执行与状态轮询（替代 SSE，100% 兼容 `sidecar_sdk`）**：
   - **`POST /api/ai/annotate`**：
     - 请求体：`{ doc, prompt, tray_ids, anchor_page, anchor_bbox, anchor_quote, mode: "direct" | "mcp", recipient?, idempotency_key }`。直连必须先调用 `POST /api/ai/config`，向用户展示并确认接收方，将返回的 recipient 原样传回。配置变化时停止并重新确认。
     - **通道 A（用户选择显示服务名和截图数的直连按钮，且后端已配置密钥）**：
       - 立即在 SQLite 创建 `ai_tasks(status='thinking')` 并在 Node 内存 `activeAiJobs` Map 中启动后台流式请求（支持 Gemini / Claude / OpenAI 兼容端点，自动携带 `tray_ids` 对应的多张 base64 PNG 截图），**立刻返回** `{ ok: true, mode: "direct", task_id, status: "thinking" }`。
       - 后台流式消费时实时更新 `activeAiJobs.get(task_id)` 中的 `{ stage: "thinking" | "streaming" | "anchoring" | "done" | "error", partial_text, note, error }`；流结束后调用统一任务完成事务 落盘 `kind: "ai_note"`（原生 PDF 锚定 `quote/rects`，扫描件锚定 `bbox` + 截图）并同步更新 `<书名>.md`。
     - **通道 B（用户选择宿主 / MCP 模式）**：
       - 创建 `ai_tasks(status='queued', target_mode='pdf_annotation')` 并持久化 execution_mode=mcp，返回 `{ ok: true, mode: "mcp_queued", task_id, status: "queued", copy_hint }`；宿主 Agent 调用 `pdf_current()` 列出待办，再以 task_id 拉取快照，完成后调 `pdf_add_note(source_task_id=...)` 写回。
   - **`POST /api/ai/task-status`**：
     - 请求体：`{ doc, task_id }`。
     - 先读取 SQLite 状态；仅运行中的任务可附带所属执行者的内存预览。
     - 返回 `{ ok: true, task_id, status, partial_text, note_id, note?, error? }`。前端在任务活跃期间每 **300ms** 轮询一次驱动呼吸灯与流式预览，进入 `done`/`error`/`cancelled` 后立即停止轮询。
   - **`POST /api/ai/task-cancel`** 使用 `{ doc, id }`。直连任务由持有该任务的活跃网关取消。其他网关检测到所有者仍在运行时返回归属错误，保持任务状态和租约不变。请回到发起任务的阅读器取消。如果所有者已退出，接管清理时须在事务中核对文档、任务 ID、原所有者和任务状态。先提交 cancelled，再中止本地请求。终态任务不再追加批注。
3. **半屏笔记与 Typora 双向同步 (`POST /api/notes/my/*` + `/api/poll` 扩展)**：
   - `POST /api/notes/my/read` → 调 `notes_my_read`；`POST /api/notes/my/write` → 调 `notes_my_write`（同时校验原文和草稿版本）；POST /api/notes/my/confirm 调 notes_my_confirm。
   - `/api/poll` 新增返回 `mdSig`（`<书名>.md` 的 `size:mtime_ms:sha256，摘要覆盖全文，即使大小与时间相同也重新核对内容`）、`traySig` 与 `activeTasks`。
   - 当外部 Typora 保存 `<书名>.md` 导致 `mdSig` 变化时：若半屏 `My Notes` 编辑器无未保存脏改动，自动拉取 `notes_my_read` 无感刷新；若有未保存改动，弹出非阻塞提示条“Typora 已更新外部笔记：[查看差异并重载] / [保留当前编辑]”，绝不静默丢数据。
4. **静态资源**：新增 `/vendor/katex/`（`katex.min.js`, `katex.min.css`, `fonts/*.woff2`）与 `/modules/*.js` 静态路由（按扩展名返回 text/javascript、text/css 或 font/woff2，并使用 NO_CACHE）。

### 3.3 `server/mcp_server.py` 升级点（严格维持 14 工具清单）

- **`pdf_current(include_capture=True, task_id="", handoff_id="")`**：
  - 保留原有全部字段（向后兼容）。
  - 新增 `capture_tray` 数组（列出当前文档已勾选的托盘项：页码、书页码、`kind`、`quote`、`bbox`、`image_rel`）和 `tray_prompt`（用户在托盘输入框填写的疑惑）。省略 task_id 时同时返回跨文档 pending_ai_tasks（仅列出 target_mode=pdf_annotation、execution_mode=mcp 且 queued 的任务摘要，含 ID 和 doc_id，按 created_at、rowid 升序）。指定 task_id 时只返回该宿主任务的文档、问题、锚点与有序快照，未知 ID 或终态返回明确错误。
  - 普通调用在 `include_capture=True` 时，将所有**已勾选（`selected=1`）**的截图 PNG（上限 8 张，单张路径经白名单 `Path.resolve()` 校验）作为多个 `Image(data=..., format="png")` 一并返回。指定任务时从快照取图；include_capture=False 时仅返回元数据。提交时校验最多 8 张，超限提示调整选择。
- **`pdf_add_note(...)`**：
  - 新增可选参数 `source_task_id: str = ""`：若传入，按任务快照定位文档和锚点，在同一事务内追加批注并将对应 `ai_tasks` 标记为 `done` 并写入 `result_note_id`，使阅读器前端的呼吸灯立即完成闭环并定位到新批注。
  - 若 `bbox` 存在且 `quote` 为空（无 OCR 扫描件场景），依然以 `kind="area"`（或 `kind="ai_note"` 携带 `rects=[bbox]`）锚定到页面对应矩形。

---

托盘修改、删除、清空必须携带最近一次读取的 sig 作为 expected_sig。写事务内先比对，缺失或不符时拒绝修改并提示刷新。

交接幂等设计目标：客户端每次提交生成随机 idempotency_key，超时重试沿用同一键。服务端在创建快照的事务中唯一约束书目与键摘要，记录请求摘要。用数据库外的持久密钥对书目和随机键进行 HMAC-SHA256 生成交接令牌，重试可重建同一令牌。相同请求返回原交接和原过期时间，参数冲突、撤销或过期均拒绝重建。保留已用键摘要，宿主按交接去重投递。

聊天交接复用 ai_tasks，target_mode=chat_handoff、execution_mode=mcp，handoff_id 是独立高熵令牌，数据库仅存其 SHA-256 摘要作为查找键，读取时对输入令牌求摘要再匹配，禁止用存储键直接提取快照，创建后保留 24 小时。pdf_current 的 handoff_id 与 task_id 互斥，并分别校验类型。交接读取可重复，始终返回提交时的内容；过期或撤销返回明确错误。写入 worker 释放过期交接的截图引用；只读拉取不更新状态。普通无 ID 调用仍展示当前阅读上下文。

两条批注通道在提交时冻结文档、source_fp、问题、有序截图引用与锚点。任务持有截图资产至终态；清空托盘、切书或重新勾选不改变快照。宿主拉取待办时按 task_id 返回对应快照。完成事务校验任务状态，已完成返回原批注 ID，已取消拒绝回写。目标约束：PDF 登记、换版与完成操作共用按规范路径的跨进程锁，从读取实际文件指纹前持有到数据库提交后。在同一写事务内核对任务 source_fp、登记指纹和实际指纹。外部程序可以绕过应用锁，因此批注必须绑定不可变的文档版本，读取和导出时也按实际指纹过滤，禁止按路径迁移到新版。无法确认版本时仅保留答案。换版时保留 result_text，将任务置为 error 并返回 document_changed，不创建批注；界面显示答案，供用户在新版重新选择锚点后显式创建新批注。取消与完成以首个提交的终态为准。直连网关以进程实例 ID 持有数据库租约，执行中定期续租；以数据库时钟判定过期。只有条件更新确认仍为活跃且租约已过期，才将任务置为 error；过期任务显示已中断并允许显式重试。直连完成事务必须校验所有者和有效租约。密钥只在后端读取；发布时更新 PRIVACY.md，列明接收方和发送内容。

所有 Markdown 写入共用按书串行的合并流程，兼容 v2 带说明文字的起始标记。保存前重读，只有自动区变化时合并最新批注；自由区双方都有修改时保留外部正文与本地草稿。只有能原子校验并替换目标版本的平台才自动覆盖已有文件。普通文件系统默认保留原路径，按 doc_id 复用一份持久工作草稿（首次排他创建，后续按草稿版本原子更新；陈旧编辑请求返回版本冲突并保留客户端编辑内容），并在 UI 返回 conflict、draft_path 与合并入口。重开时恢复草稿和编辑基线。用户点击“合并到原文件”后展示最新原文与草稿差异；支持原子版本校验时确认后发布，普通文件系统在外部编辑器中由用户合并保存。重新读取原文件确认与合并结果一致后才清除对应版本草稿。此规则同样适用于自动保存及批注触发的 Markdown 重建；SQLite 批注提交成功与镜像待合并分别显示。

草稿首次保存前版本为 0。每次保存以 expected_draft_version 比较并更新；每书版本单调递增，清除后保留版本，防止旧标签页复活草稿。冲突响应返回当前版本及草稿正文，本地编辑留在客户端。确认合并须提交预览时的草稿版本，重新核对原文件内容后按该版本条件清除；期间有新编辑时保留最新草稿。

## 4. 前端模块化拆分架构 (`sidecars/reader/`)

### 4.1 目录结构

```text
sidecars/reader/
├── index.html                  # 主布局骨架（含顶部托盘槽位、可拖拽半屏容器）
├── loader.js                   # 启动器：加载 pdf.js + KaTeX + modules/main.js (ESM)
├── styles.css                  # 基础样式 + 分屏/托盘/呼吸灯/KaTeX 样式变量
├── vendor/
│   ├── pdfjs/                  # 现有 pdf.js
│   └── katex/                  # 新增离线 KaTeX (JS/CSS/woff2)
└── modules/
    ├── bus.js                  # 极简事件总线 (EventTarget)
    ├── state.js                # 全局响应式状态 S、i18n 词典、localStorage 偏好
    ├── api.js                  # post/api/apiBytes/任务轮询 流封装
    ├── md-math.js              # Markdown + KaTeX 渲染器、LaTeX 规范化与双态编辑器
    ├── viewer.js               # pdf.js 实例、缩放/旋转、历史栈、链接悬停预览、OCR 透明层
    ├── annotations.js          # 高亮/区域/批注图层渲染、锚定、撤销重做、Popover 编辑
    ├── tray.js                 # 顶部多截图勾选托盘 + 附带疑惑发送/写入触发器
    ├── ai-annot.js             # Claude 风格呼吸灯组件 + 直连 / MCP 双通道任务管理
    ├── notes-split.js          # 半屏可拖拽笔记面板（当前页/全书、实时预览、Typora 同步）
    ├── drawer.js               # 目录与笔记侧边抽屉（复用 md-math.js）
    └── main.js                 # 启动入口、轮询协调、快捷键注册、拖拽上传
```

### 4.2 `loader.js` 拓扑 `blob:` URL 重写加载器（彻底规避 Sidecar 401）

**关键约束**：Antigravity 的 `plugin://` 代理会剥离所有携带 `Origin` 请求头的鉴权 Cookie，而原生 `<script type="module">` 与网络 `import('/modules/...')` 均会携带 `Origin` 头导致 **HTTP 401 白屏**；同时 `blob:` URL 内部无法解析相对路径 `import './state.js'`。

**精确加载流程（零构建器、双模一致）**：
1. 在 `loader.js` 中按严格无环依赖顺序（拓扑序）声明模块清单：
   `['bus.js', 'state.js', 'api.js', 'md-math.js', 'viewer.js', 'annotations.js', 'tray.js', 'ai-annot.js', 'notes-split.js', 'drawer.js', 'main.js']`。
2. 沿用 loader.js 的 get()，两种模式统一使用 window.sidecar.fetch，Standalone 由 /preload.js 注入认证令牌，缺失时停止加载并报错，按版本参数 并发拉取全部模块源码，同时拉取 `pdf.min.mjs`、`pdf_viewer.mjs`、`pdf.worker.min.mjs` 与 `katex.min.js`（挂载到 `globalThis.katex`）。
3. 按拓扑顺序逐个重写模块源码中的相对导入语句：
   - 正则匹配 `/(from\s+['"])\.\/([A-Za-z0-9_-]+\.js)(['"])/g` 与 `/(import\s+['"])\.\/([A-Za-z0-9_-]+\.js)(['"])/g`，将 `./xxx.js` 替换为已生成的 `blobMap.get('xxx.js')`。
   - 为重写后的源码生成 `URL.createObjectURL(new Blob([rewritten], { type: 'text/javascript' }))` 并存入 `blobMap`。
4. 最后调用 `import(blobMap.get('main.js'))` 启动应用；整个过程 **0 次原生 ESM 网络请求**，Antigravity Sidecar 与 Standalone HTTP 表现完全一致。
5. 同步在 `main.mjs` 的 `UI_FILES` / `uiVersion()` 中纳入 `modules/*.js`，修改任意模块后热刷新依然生效。

---

## 5. 核心交互与 UI 规格

### 5.1 顶部多截图勾选托盘 (`tray.js`)

- **位置与布局稳定性**：位于 `#topbar`（38px）正下方的独立槽位 `#capture-tray`，默认无内容时 `height: 0` 隐藏；有截图时平滑展开为 56px 紧凑横条，不挤压顶栏按钮位置。
- **单条卡片元素**：`44×36px` 缩略图 + 左上角复选框（默认勾选）+ 页码角标（如 `p.12`）+ 右上角 `×` 删除按钮；点击缩略图弹出高清预览浮层。
- **右侧操作区**：
  - 单行疑惑输入框（`placeholder="输入关于已勾选截图的问题…"`）
  - 动作 1：**`发送至对话 (N)`**（N 为当前勾选数）——调用 POST /api/tray/handoff，以一次事务固化当前文档指纹、问题与有序截图，返回 handoff_id。发送提示包含该 ID；Standalone 将提示复制到剪贴板。
  - 动作 2：**`写入 PDF 批注`**——立即触发 `ai-annot.js` 在当前页/首个勾选图 `bbox` 上生成带公式渲染的 AI 批注。
  - 清空按钮：清空全部或仅清空已勾选。

### 5.2 Claude 风格呼吸灯 (`ai-annot.js`)

- **挂载形态**：
  - 触发“写入 PDF 批注”后，在目标页对应选区或扫描件 `bbox` 右侧/下方立即生成一个**占位批注锚点胶囊**，同时在顶部状态条显示同款呼吸灯。
- **视觉规范**：
  - 采用低饱和暖光/柔和琥珀或主题主色径向脉冲（`@keyframes ai-breathe`，周期 `2.2s`，`opacity: 0.45 ↔ 1.0` + 柔和 `box-shadow` 扩散），拒绝刺眼闪烁或廉价旋转菊花。
  - 阶段文案随状态平滑切换：`正在理解上下文…` → `正在推导与组织回答…` → `正在写入 PDF 批注…`；完成后平滑过渡为可折叠的正式批注卡片并自动渲染 KaTeX。
  - 若任务超过 90s 无进展或报错，自动切换为温和错误态并提供“重试 / 取消”。

### 5.3 KaTeX 公式渲染与双态批注编辑 (`md-math.js`)

- **渲染管线**：
  1. 先剥离围栏代码块 ```` ```...``` ```` 与行内代码 `` `...` `` 保护占位。
  2. 归一化 `\[...\]` → `$$...$$`、`\(...\)` → `$...$`。
  3. 块级 `$$...$$` 调用 `katex.renderToString(expr, { displayMode: true, throwOnError: false, strict: false })`；行内 `$...$` 调用 `displayMode: false`。
  4. 其余文本走现有 XSS 安全转义的 Markdown 解析器（支持标题、列表、表格、引用、粗斜体、链接）。
- **双态编辑**：
  - 批注卡片与 Popover 默认展示**渲染态**；点击“编辑”按钮或双击正文即原地切换为 `<textarea>` **源码态**（下方附小型实时预览区，支持 `⌘Enter` 保存、`Esc` 取消），保证 AI 生成的任何公式或文字都能被用户自由修改。

### 5.4 半屏类 Typora 笔记面板 (`notes-split.js`)

- **分屏机制**：
  - 在 `#stage` 内新增 `#split-resizer`（6px 可拖拽分隔条）与 `#notes-split`（右侧半屏面板，默认占 `#stage` 宽度的 `50%`，可拖拽范围 `35%–65%`，记住用户上次宽度）。
  - 窄屏（`stage.clientWidth < 720`）自动切换为上下 50%/50% 分屏，确保编辑区始终宽敞可读。
  - 打开半屏笔记时自动折叠原 280px 窄抽屉，避免双重侧栏挤压 PDF；顶栏按钮位置固定不抖动。
- **无冲突双页签 + 只读总览**：
  - 页签 1 **`当前页笔记 (p.X)`**：读写当前页的结构化 `kind: "note"`（存 SQLite `annotations`），保存后单向更新 `<书名>.md` 中对应的 `## Page X` 小节。
  - 页签 2 **`整书笔记 (My Notes)`**：1:1 映射 `<书名>.md` 中 `<!-- My Notes:start --> ... <!-- My Notes:end -->` 区间，与外部 Typora 双向实时同步（基于 `mdSig` + `base_my_notes_version` 乐观锁），永不与自动生成的批注列表互相覆盖。
  - 顶部辅助切换：`编辑` | `实时分栏` | `整书总览（只读）`，右侧提供 `在 Typora 打开` 按钮。
- **类 Typora 编辑体验**：支持 Markdown + 离线 KaTeX 实时预览、快捷键（`⌘B` 粗体、`⌘I` 斜体、`⌘M` 公式块、`⌘S` 立即保存）、800ms 自动保存防抖与保存状态指示灯（`草稿已保存` / `原文件已同步` / `外部有更新`）。

---

## 6. 分步实施清单（M1 Execution Plan）

以下列出 8 个实施步骤，每步均可独立测试，PR 归属和交付顺序见 §8：

1. **Step 1 · SQLite 引擎与迁移 (`server/pdf_db.py`)**：实现 WAL 连接、只读 URI 模式、Stage 1 DDL 与幂等 `migrate_v2_if_needed()`，编写单元测试验证旧版 JSON 无损迁移及只读零落盘。
2. **Step 2 · 存储门面切换 (`server/pdf_store.py`)**：将内部读写切换至 `pdf_db.py`，新增 `tray_*`、`ai_task_*`、`notes_my_*` RPC，确保现有 Python 单元测试及 `TestMcpStaticSafety` 全部保持通过。
3. **Step 3 · MCP 工具增强 (`server/mcp_server.py`)**：升级 `pdf_current()` 返回多图托盘与待处理任务；扩展 `pdf_add_note(source_task_id=...)` 闭环；补充多图返回与路径白名单单测。
4. **Step 4 · 离线 KaTeX 与网关路由 (`sidecars/reader/main.mjs`, `vendor/katex/`)**：引入离线 KaTeX 资源，新增 `/api/tray/*`、`/api/ai/annotate` + `/api/ai/task-status` + `/api/ai/task-cancel`（内存流式进度 + MCP 降级）、`/api/notes/my/read` & `/write`、`/modules/*.js` 静态路由与 `/api/poll` 扩展。
5. **Step 5 · 前端模块化拆分与拓扑 `blob:` 加载器 (`sidecars/reader/modules/*.js`, `loader.js`)**：按无环 DAG 拆解 `app.js` 并实现 `loader.js` 相对路径重写加载，验证 Antigravity Sidecar 与 Standalone 双模式零 401、零回归。
6. **Step 6 · 顶部多图托盘 + 呼吸灯 AI 批注 (`tray.js`, `ai-annot.js`, `md-math.js`)**：完成多截图勾选队列、300ms 轮询呼吸灯、双态 KaTeX 批注渲染编辑、以及原生 PDF 与扫描件的区域锚定闭环。
7. **Step 7 · 半屏类 Typora 笔记面板 (`notes-split.js`)**：替换 `#page-note` 为可拖拽 50% 分屏编辑器，接通 `当前页笔记` 与 `整书 My Notes` 双向 Typora 同步（含乐观锁冲突提示）。
8. **Step 8 · M1 全量验收与 PR**：将 `pdf_db` 纳入 `SERVER_MODULES`，跑通 Python `unittest`、Node `mcp_tools.test.mjs`、静态安全检查与手工 E2E 清单，完成下列四个 PR 的集成验收。

---

## 7. M1 测试与验收标准

| 验收项 | 验证方式 | 通过标准 |
| :--- | :--- | :--- |
| **静态安全与零回归** | `unittest` + `TestMcpStaticSafety` | 全部只读/非破坏性 AST 检查通过；既有工具行为 100% 兼容 |
| **v2 数据无损迁移** | 构造含 `library.json` + `docs/*.json` + `ocr_*.json` 的临时目录 | 首次写操作自动迁入 `knowledge.db`，条目数、页码偏移、截图路径完全一致，旧文件未被删除 |
| **多截图选择性发送** | 连续框选 3 张图，仅勾选第 1、3 张并填问题，调用 `pdf_current()` | 返回恰好 2 张 `Image` + `tray_prompt`，未勾选的第 2 张不发送 |
| **非 OCR 扫描件 AI 批注** | 在纯图片 PDF 上框选区域并触发 AI 写入批注 | 呼吸灯平滑过渡至完成，批注锚定在对应 `bbox` 上且可点击展开与编辑 |
| **KaTeX 公式双态编辑** | 写入含行内 `$\alpha+\beta$` 与块级 `$$\int_0^1 x^2 dx$$` 的批注 | 渲染正确无乱码；点击可切回源码修改并持久化到 SQLite 与 `.md` |
| **半屏笔记与 Typora 同步** | 打开半屏笔记拖拽分屏，编辑保存；外部修改 `.md` | 分屏无抖动、保存实时落盘；外部 Typora 保存后前端 1.5s 内感知并提示/同步 |
| 历史问答与按 ID 编辑 | 迁移带会话 ID、回答时间的问答，再在新书中创建批注 | 通过存储读取接口逐字段比对旧问答；省略 doc 编辑、删除新批注均成功 |
| 截图清理 | 准备四张超过年龄门槛的图片，分别仅由批注、托盘、排队任务引用及完全无引用 | 前三张保留，孤立文件被清理；引用查询失败时四张全部保留 |
| 两个宿主任务 | 不同书各提交一项，再清空托盘并切书 | 按返回顺序取得两个 ID，分别拉取时只收到原书截图 |
| 首迁切换 | 用 v2 register_doc 生成书目并保持旧宿主打开，再请求迁移 | 旧写入者退出前不切换，退出前最后保存的笔记可见；缺失 updated_at 的书目按约定回填 |
| 双标签草稿 | 两页读取同一版本后先后保存；合并预览后另一页继续编辑 | 陈旧保存返回冲突，陈旧确认不能清除新草稿 |
| 双网关 | A 执行直连任务，依次测试 B 重启、B 请求取消、A 请求取消 | B 重启不影响 A 的有效租约。B 请求取消收到归属错误，任务继续。由 A 取消成功后，两端轮询均看到 cancelled，迟到结果无法追加批注 |
| 跨书同 ID | 两本 v2 书各含相同批注 ID，升级后编辑 | 两条均保留；省略 doc 返回候选，指定书目仅更新该书 |
| 连续保存 | 连续十次自动保存后重开并合并 | 同书一份工作草稿、恢复最终编辑，发布后才显示原文件已同步 |
| 外部编辑竞争 | 在读完外部版本、准备发布草稿时让 Typora 保存另一版本 | 逐字核对原路径上的外部正文和返回的草稿内容，重启后仍可读取两份 |
| OCR 镜像失败 | 数据库提交后模拟镜像写入失败并重启 worker | OCR 查询立即可读；重试后镜像包含最新全部页 |

补充验收：将第 1、3 张截图发送到聊天后清空托盘并切书，两次按 handoff_id 拉取均得到相同的问题与两张原图，交接过期后明确提示失效。直连和宿主批注分别在等待期间登记同路径新版 PDF，再完成旧任务；验证答案可恢复且新版批注数不变。

## 8. 交付顺序与回归场景

1. 存储迁移与兼容。以含活动书目、遗忘书目、截图批注和手写笔记的 v2 书库先只读，再并发首次写入。验证迁移仅执行一次、中途失败可重试、恢复原书后 ID、页码、图片和自由笔记一致。另测已有 WAL 库的逻辑只读。
2. 前端模块拆分与打包。将 pdf_db 加入 wheel 的 py-modules，将 modules/*.js 加入 package-data。安装构建出的 wheel 后启动 Standalone 打开 PDF，核对模块、KaTeX 样式、字体和公式；在 Antigravity 验证 Sidecar 加载。
3. 多图托盘与 AI 任务。覆盖提交后切书、清空托盘、取消和完成竞争、重复回写与进程重启。核对服务端收到的截图与界面显示的接收方、数量。
4. 半屏笔记与 Typora。覆盖仅自动区变化、双端同时编辑和替换窗口内的保存，验证两份内容可恢复。每个 PR 独立验收。
