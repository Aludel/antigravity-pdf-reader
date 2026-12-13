# Antigravity PDF Reader v3 总体架构设计文档与分阶段路线图

> 本文以 v2.0.0（`2541966`）为设计基线，记录 V3 目标与后续契约修订。当前实现与验收情况见[开发进度](PROGRESS.md)。

> 文档状态：架构定稿（Architecture Spec v3.0）
> 基线版本：`v2.0.0`（以 origin/main 合并提交 2541966 为实现基线）
> 适用范围：Google Antigravity Sidecar / Claude Desktop / DeepSeek Harness / Standalone Web Reader

---

## 1. 背景与核心权衡：从 v2 到 v3

### 1.1 现有 v2 架构的资产（必须保留）

v2 已经跑通了一套极其干净、跨宿主的本地阅读器内核，v3 绝不推倒重来，而是保留以下核心资产：

1. **纯标准库冷启动内核 (`server/pdf_store.py`)**：顶层零第三方依赖，被 `main.mjs` 以 `--stdio-worker` 常驻子进程方式复用，冷启动 `<20ms`。
2. **双模运行网关 (`sidecars/reader/main.mjs`)**：一套前端 UI 与 API 路由同时运行在 Antigravity 原生 `sidecar_sdk` 和本地 `127.0.0.1` Standalone HTTP 服务器之上。
3. **本地学术 PDF 处理能力 (`server/pdf_layout.py` & `server/pdf_ocr_mac.py`)**：双栏阅读顺序重排、页眉页脚去噪、BM25 全文检索、高精度矢量区域裁剪、macOS Vision 本地零成本 OCR、以及只读原生 `/Annot` 兼容与安全副本导出。
4. **严格的 MCP 安全不变量 (`tests/test_mcp_server.py::TestMcpStaticSafety`)**：只读工具零磁盘写入，非破坏性工具严禁触发 `unlink`/`delete_item`/`modify_item`。

### 1.2 v2 面对 v3 12 项新需求时的 3 个结构性瓶颈

| 瓶颈维度 | v2 现状 | v3 新需求带来的冲击 | v3 架构决策 |
| :--- | :--- | :--- | :--- |
| **存储与查询引擎** | `library.json` + 每书一个 `docs/<id>.json` + `FileLock` 目录锁 | 知识图谱（节点/边/权重/孤立点）、掌握度状态机、多图队列、按知识点分级反查、全书级索引 | **升级为单库 SQLite (`knowledge.db`, WAL 模式)**，继续使用 Python 内置 `sqlite3`（零外部依赖），同时保留 `.md` 镜像供人类阅读与 Typora 双向同步 |
| **前端代码组织** | `sidecars/reader/app.js` 单文件 3800+ 行 | 新增顶部多图托盘、半屏笔记编辑器、KaTeX 公式渲染、呼吸灯、知识导图/星图双视图 | **拆分为独立源码模块 (`sidecars/reader/modules/*.js`)，由 `loader.js` 经拓扑 `blob:` URL 重写加载**（规避 Antigravity `plugin://` 代理对原生 ESM 的 401 拦截），零打包器、严格无环 DAG 依赖 |
| **AI 交互与宿主边界** | 单图 `active_context` 挂载，纯等待宿主对话拉取 | 连续多截图勾选发送、选择“写入 PDF 批注”或“发到聊天框”、Claude 风格思考呼吸灯、后台建目录与知识导图 | **混合双通道 + 异步任务轮询架构**：升级 MCP `pdf_current` 支持多图+问题批量拉取；插件内直连 LLM 时由 Node 后端流式接收并缓存增量状态，前端 300ms 轮询驱动呼吸灯（彻底规避 `sidecar_sdk` 不支持 SSE 的限制；无 Key 时仅提供宿主通道） |

---

## 2. 总体系统架构

```mermaid
flowchart TB
  subgraph Host["宿主环境 (Antigravity / Claude Desktop / DeepSeek / Browser)"]
    Chat["宿主主对话框 (Agent)"]
    Typora["外部 Typora (可选双向同步)"]
  end

  subgraph Frontend["阅读器前端 (sidecars/reader/, 原生 ESM)"]
    Viewer["PDF.js 渲染与框选层 (viewer.js)"]
    Tray["顶部多截图勾选托盘 (tray.js)"]
    Breath["AI 思考呼吸灯与批注写入 (ai-annot.js)"]
    SplitNote["半屏类 Typora 笔记面板 (notes-split.js)"]
    MdMath["Markdown + 离线 KaTeX 渲染编辑 (md-math.js)"]
    GraphUI["知识导图 (DAG) / 星图 (Canvas) 双视图 (graph-view.js)"]
  end

  subgraph Gateway["Node 双模网关 (sidecars/reader/main.mjs)"]
    HTTP["Sidecar SDK / 127.0.0.1 HTTP API"]
    Watch["Markdown 文件监听 (My Notes 区间双向同步)"]
    LLMProxy["可选 LLM 后台流式客户端 + 内存任务进度缓存"]
  end

  subgraph Backend["Python 核心服务 (server/)"]
    MCP["MCP Server (mcp_server.py)"]
    Store["存储门面与 stdio-worker (pdf_store.py)"]
    DB["SQLite WAL 引擎 (pdf_db.py, stdlib sqlite3)"]
    Layout["排版清理 / 矢量裁剪 / 原生批注 (pdf_layout.py)"]
    OCR["macOS Vision 后台分批 OCR (pdf_ocr_mac.py)"]
    KG["知识图谱与渐进索引引擎 (pdf_knowledge.py)"]
  end

  subgraph Disk["本地持久化 (~/Documents/PDF Notes/)"]
    SQLite[(".pdfnotes/knowledge.db (主库 + FTS5)")]
    MD["<书名>.md (实时双向镜像)"]
    Supps[".pdfnotes/supplements/*.md (书外补充卡片)"]
    PNGs[".pdfnotes/captures/*.png (截图资产)"]
  end

  Chat <-->|MCP stdio| MCP
  Typora <-->|文件读写| MD
  Frontend <-->|HTTP POST / 状态轮询| HTTP
  Watch <--> MD
  HTTP <-->|JSON-Lines RPC| Store
  HTTP --> LLMProxy
  MCP --> Store
  MCP --> Layout
  MCP --> OCR
  MCP --> KG
  Store --> DB
  KG --> DB
  DB <--> SQLite
  Store <--> MD
  KG <--> Supps
  Store <--> PNGs
```

---

## 3. 12 项核心需求的架构决策映射

### 3.1 知识导图、星图状态机与知识本体（需求 1、2、4、5、12）

1. **Gemini 四角星视觉状态机（需求 1）**：
   - 每个知识点节点渲染为统一几何比例的四角星，由两个正交字段驱动：
     - `mastery_stage`：`unlearned`（空心描边、无光晕）→ `learned`（半填充、微弱柔光）→ `reviewed`（完全填满、稳定光晕）。
     - `mention_count`（整数，记录复习、AI 问答引用、跨章节再次命中的累计次数）→ 映射为 `brightness_tier`（`0`–`4` 档，控制外发光半径与核心亮度）。
   - 状态跃迁支持**自动建议 + 手动确认**：读完锚定页/完成批注时可一键点亮为 `learned`；复习卡片或再次被 AI/用户提及自动递增 `mention_count`。
2. **双视图切换（需求 2）**：
   - 共享同一套节点/边 JSON 数据，仅切换布局与视觉主题：
     - **知识点图（Route 模式）**：仅对 prerequisite 边（先修 → 后续）做拓扑排序的有向分层图（DAG），按章节与先修关系从左到右/从上到下排布，突出学习路线。
     - **星图（Constellation 模式）**：深空底色 + 轻量力导向聚簇（Canvas 2D 渲染，以 500 节点、60fps 为目标，按 M4 基准验收），按章节形成星云，直观查看全书掌握完成度与暗区。
3. **知识点定义、作者独有思想与新知识准入（需求 4）**：
   - **三元准入标准**：① 可独立命名且边界清晰；② 具承重性或复用性（后文依赖或可迁移）；③ 可检验（可围绕它提出检验理解的问题）。
   - **作者独有思想**：明确纳入知识点体系，通过 `origin` 字段区分为 `canonical`（学科通用概念）、`author_thesis`（作者独创观点/定律/框架）、`external_supplement`（书外前置补充）。
   - **新知识判定管线**：M2 提供本章生成入口和人工确认，M3 接入虚拟目录及 OCR。候选抽取 → 别名归一化合并 → 准入打分（定义/定理/核心论点高权重，修辞/过渡句低权重）→ 未达阈值的内容降级为对应主节点的“例证/注脚”，避免图谱噪声。
4. **节点类型分类：方法与思想（需求 12）**：
   - 采纳四类轻量 `kind` 标签而非强制二选一：`concept`（概念/定义/模型）、`method`（方法/算法/流程）、`principle`（思想/原则/权衡/作者洞见）、`prerequisite`（前置知识）。支持在双视图中按类型一键过滤。
5. **联系程度、孤立点与书外补充知识（需求 5）**：
   - 边（`concept_edges`）具备 `relation_type`（`prerequisite` / `derives` / `contrasts` / `applies`）与 `weight`（`0.0..1.0`，映射线宽与透明度）。
   - 孤立点定义为无向度为 0 的节点，在图谱工具栏提供一键筛选“仅看孤立点”与“AI 建议关联”。
   - **书外补充知识点**：存入 concepts 中 doc_id 为空的全局节点，书内节点以 global_id 引用它（可跨书复用掌握进度）并在 `.pdfnotes/supplements/<slug>.md` 生成独立笔记卡；在当前书图谱中以虚线星标展示并连向依赖它的书内节点。

### 3.2 AI 询问流、多图托盘、公式批注与呼吸灯（需求 3、6）

6. **顶部多截图勾选托盘与两种工作流（需求 3）**：
   - 框选区域后不再立即覆盖唯一上下文，而是进入**顶部多截图托盘（`capture_tray`）**，支持连续截取多张图、独立勾选/取消、放大预览、拖拽排序、以及附带一段用户疑惑文本。
   - **工作流 A（发送至宿主聊天框）**：用户勾选 1~N 张图 + 写下问题，点击“挂载到对话”。提交时创建不可变聊天交接，宿主按 handoff_id 读取提交时的问题及截图，详见 M1。
   - **工作流 B（AI 直接写入 PDF 成为批注）**：
     - 无论原生文本 PDF 还是**无 OCR 扫描件**均支持：有文字层时可锚定 `highlight` rects，无文字层扫描件直接锚定 `kind: "area"` 的归一化 `bbox`（`[x, y, w, h]`）并在角标挂载批注气泡。
     - **呼吸灯进度（Sidecar 兼容）**：由于 Antigravity `sidecar_sdk` 仅支持一次性请求-响应（不支持长连接 HTTP SSE），统一采用 **异步任务 + 300ms 轻量状态轮询（`POST /api/ai/task-status`）**。用户选择标明服务名和截图数的直连动作且后端配置密钥时，Node 网关在后台流式消费 LLM 输出并实时刷新内存里的 `stage`（`thinking` → `streaming` → `anchoring` → `done`）与 `partial_text`；未配置 Key 时走 MCP `ai_tasks` 队列由宿主 Agent 接单并调 `pdf_add_note` 回写，两个入口均使用状态轮询。
7. **公式渲染与自由编辑（需求 6）**：
   - 前端离线内置 **KaTeX**（`sidecars/reader/vendor/katex/`），在批注卡片、悬浮 Popover、半屏笔记中统一走 `md-math.js` 渲染管线。
   - 渲染前自动规范化 `\(...\)` → `$...$`、`\[...\]` → `$$...$$`，保护代码块内容不被误解析，并开启 `throwOnError: false` 防止单个公式语法瑕疵破坏整条批注。
   - 所有 AI 生成批注与手动批注平等，点击即切换“渲染态 ↔ Markdown 源码编辑态”，支持随时编辑与版本保存。

### 3.3 半屏笔记、Typora 协同与底层数据管理（需求 7、9、11）

8. **半屏笔记面板（需求 7）**：
   - 将现有小浮窗 `#page-note` 升级为可拖拽 **50% / 50% 左右分屏面板**（分隔条支持 `35%–65%` 自由调节，窄屏 `<720px` 自动切为上下分屏），支持“当前页笔记”与“整书自由笔记（`My Notes`）”两个编辑页签，并附带整书完整 Markdown 只读预览。
9. **Typora 深度协同 + 本地免费版双轨与无冲突所有权模型（需求 11）**：
   - 鉴于 Typora 为闭源商业软件、无法嵌入网页控件内部，且 `<书名>.md` 下半部分 `## Page N` 批注列表由插件自动覆盖生成，必须明确数据所有权以彻底避免双向覆盖冲突：
     - **`My Notes` 自由笔记区（双向同步）**：`<!-- My Notes:start -->` 与 `<!-- My Notes:end -->` 之间的内容支持在插件右半屏（内置类 Typora 即时渲染 Markdown + KaTeX 编辑器）与外部 Typora 中任意双向编辑，通过包含全文 SHA-256 的 `mdSig` + 乐观锁 `base_my_notes_version` 检测外部更新。无法原子校验并替换已有文件时，保留外部文件并按书复用可合并草稿。
     - **结构化页笔记与批注（单向镜像）**：单页笔记（`kind: "note"`）、高亮与 AI 批注的单一事实源在 SQLite `annotations` 中；在插件内修改即时落库并单向刷新 `<书名>.md` 的 `## Page N` 区域，镜像发布遵循同一草稿与合并规则。
10. **底层统一管理方案（需求 9）**：
    - `~/Documents/PDF Notes/.pdfnotes/knowledge.db` 作为单一事实源（SQLite WAL 模式），统一管理书目、目录、全文/OCR 索引、批注、知识图谱、学习进度与多图托盘；
    - `~/Documents/PDF Notes/<书名>.md` 作为人类可读且可被 Typora 编辑的双向同步镜像；
    - `.pdfnotes/captures/*.png` 与 `.pdfnotes/supplements/*.md` 存储二进制与独立补充资产。

### 3.4 渐进式初始化、无目录建索引与按知识点反查（需求 8、10）

11. **渐进式三阶段初始化（需求 10）**：
    - **L0 快速体检（以 1s 为目标，超时后后台继续）**：检查内置 TOC、抽样估算文本覆盖率（判定原生/混合/扫描件）、探测 `pdf_offset`。
    - **L1 目录重建**：有内置 TOC 直接落库；无内置 TOC 时扫描前 15 页寻找印刷目录（扫描件仅对这 15 页跑局部 Vision OCR），由 AI 结构化生成虚拟目录；无印刷目录时，文字层使用字体字号提取标题；纯扫描页使用 OCR 文本与版面，证据不足时保留按页导航。
    - **L2 按章增量提取与后台 OCR**：默认**按章懒加载 + 可选全书后台队列**（支持暂停/断点续跑），扫描件采用本地 Vision OCR 每批 10–20 页后台识别，读到哪章点亮哪章，不阻塞阅读。
12. **按知识点反查课本与提及角色分级（需求 8）**：
    - 建立三层混合检索：① 优先命中建图期落盘的 `concept_mentions` 精确页码与坐标；② SQLite FTS5 / BM25 结合概念别名与关键词召回；③ 可选语义重排。
    - 非 OCR 页面在后台 Vision OCR 完成后自动入库并支持识别块级 `bbox` 高亮跳转；尚未 OCR 的章节提示一键触发局部 OCR。
    - **区分“真正讲解”与“顺带举例”**：每条 `concept_mentions` 强制记录 `role`（`definition` / `derivation` / `application` / `passing_mention`）。`passing_mention` **不构成强知识边**，默认折叠在“次要提及”中。

---

## 4. SQLite 核心数据模型总览 (`knowledge.db`)

```sql
CREATE TABLE document_keys (
  id                TEXT PRIMARY KEY,
  items_version_seq INTEGER NOT NULL DEFAULT 0,
  tray_version_seq  INTEGER NOT NULL DEFAULT 0,
  ocr_version_seq   INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE forgotten_documents (id TEXT PRIMARY KEY REFERENCES document_keys(id), fp TEXT NOT NULL, md_name TEXT, pdf_offset INTEGER DEFAULT 0);
CREATE TABLE ocr_mirror_pending (doc_id TEXT PRIMARY KEY REFERENCES document_keys(id) ON DELETE CASCADE, target_version INTEGER NOT NULL, updated_at TEXT NOT NULL);
CREATE TABLE notes_drafts (doc_id TEXT PRIMARY KEY REFERENCES document_keys(id) ON DELETE CASCADE, draft_version INTEGER NOT NULL DEFAULT 0, draft_text TEXT DEFAULT NULL, base_my_notes_version TEXT NOT NULL DEFAULT '', draft_path TEXT NOT NULL DEFAULT '', updated_at TEXT NOT NULL);

-- 1. 书目与初始化状态（替代 library.json）
CREATE TABLE documents (
  id              TEXT PRIMARY KEY,
  fp              TEXT NOT NULL,
  path            TEXT NOT NULL,
  name            TEXT NOT NULL,
  title           TEXT NOT NULL,
  meta_title      TEXT DEFAULT '',
  pages           INTEGER DEFAULT 0,
  size            INTEGER DEFAULT 0,
  mtime           INTEGER DEFAULT 0,
  last_page       INTEGER DEFAULT 1,
  pdf_offset      INTEGER DEFAULT 0,
  page_labels_json TEXT DEFAULT NULL,
  md_name         TEXT NOT NULL,
  doc_kind        TEXT DEFAULT 'unknown',     -- native | mixed | scanned
  init_stage      TEXT DEFAULT 'L0',          -- L0 | L1 | L2_partial | L2_done
  -- 遗忘记录存入 forgotten_documents，稳定 ID 由 document_keys 管理
  added_at        TEXT NOT NULL,
  opened_at       TEXT NOT NULL,
  updated_at      TEXT NOT NULL
);

-- 2. 批注、高亮、区域截图、页笔记与 AI 批注（替代 docs/<id>.json）
CREATE TABLE annotations (
  id              TEXT NOT NULL,
  doc_id          TEXT NOT NULL REFERENCES document_keys(id) ON DELETE CASCADE,
  kind            TEXT NOT NULL,              -- highlight | area | note | qa | ai_note
  page            INTEGER NOT NULL,
  color           TEXT DEFAULT 'yellow',
  quote           TEXT DEFAULT '',
  prefix          TEXT DEFAULT '',
  suffix          TEXT DEFAULT '',
  comment         TEXT DEFAULT '',
  question        TEXT DEFAULT '',
  answer          TEXT DEFAULT '',
  conversation_id   TEXT NOT NULL DEFAULT '',
  answered_at      TEXT NOT NULL DEFAULT '',
  answer_status   TEXT DEFAULT '',            -- pending | streaming | done | error
  rects_json      TEXT DEFAULT '[]',
  anchor_fp       TEXT DEFAULT '',
  image           TEXT DEFAULT '',
  author          TEXT DEFAULT 'user',        -- user | agent | ai_direct
  source_task_id  TEXT DEFAULT '',
  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL,
  PRIMARY KEY (doc_id, id)
);
CREATE INDEX idx_annotation_lookup ON annotations(id);

-- 3. 顶部多截图勾选托盘（M1）
CREATE TABLE capture_tray (
  id              TEXT PRIMARY KEY,
  doc_id          TEXT NOT NULL REFERENCES document_keys(id) ON DELETE CASCADE,
  page            INTEGER NOT NULL,
  kind            TEXT NOT NULL,              -- area | selection
  quote           TEXT DEFAULT '',
  bbox_json       TEXT DEFAULT NULL,
  image_rel       TEXT DEFAULT '',
  selected        INTEGER DEFAULT 1,          -- 1=勾选待发送, 0=暂不发送
  sort_order      INTEGER DEFAULT 0,
  created_at      TEXT NOT NULL
);

-- 4. AI 异步任务与呼吸灯状态（M1）
CREATE TABLE ai_tasks (
  id              TEXT PRIMARY KEY,
  doc_id          TEXT NOT NULL REFERENCES document_keys(id) ON DELETE CASCADE,
  owner_id TEXT,
  lease_expires_at INTEGER,
  execution_mode  TEXT NOT NULL CHECK (execution_mode IN ('direct','mcp')),
  target_mode     TEXT NOT NULL,              -- pdf_annotation | chat_handoff | toc_build | kg_extract
  status          TEXT NOT NULL,              -- queued | thinking | streaming | anchoring | done | error | cancelled
  prompt          TEXT NOT NULL,
  source_fp TEXT NOT NULL,
  expires_at INTEGER,  -- 聊天交接到期的 UTC Unix 秒
  snapshot_json   TEXT NOT NULL,
  anchor_page     INTEGER DEFAULT 0,
  anchor_bbox_json TEXT DEFAULT NULL,
  anchor_quote    TEXT DEFAULT '',
  result_text     TEXT DEFAULT '',
  result_note_id  TEXT DEFAULT '',
  error_msg       TEXT DEFAULT '',
  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL
);

-- 5. 知识点与跨书全局池（M2）
CREATE TABLE concepts (
  id              TEXT PRIMARY KEY,
  doc_id          TEXT REFERENCES document_keys(id) ON DELETE CASCADE, -- NULL 表示跨书全局补充节点
  global_id       TEXT DEFAULT NULL REFERENCES concepts(id) ON DELETE RESTRICT,
  name            TEXT NOT NULL,
  aliases_json    TEXT DEFAULT '[]',
  summary         TEXT DEFAULT '',
  kind            TEXT NOT NULL DEFAULT 'concept',      -- concept | method | principle | prerequisite
  origin          TEXT NOT NULL DEFAULT 'canonical',    -- canonical | author_thesis | external_supplement
  chapter_id      TEXT DEFAULT '',
  archived_at TEXT,
  last_studied_at TEXT,
  mastery_stage   TEXT NOT NULL DEFAULT 'unlearned',    -- unlearned | learned | reviewed
  mention_count   INTEGER NOT NULL DEFAULT 0,
  supplement_md   TEXT DEFAULT '',
  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL
);

CREATE UNIQUE INDEX idx_book_global_concept ON concepts(doc_id, global_id)
  WHERE doc_id IS NOT NULL AND global_id IS NOT NULL;

CREATE TABLE review_events (
  event_id TEXT PRIMARY KEY NOT NULL,
  event_type TEXT NOT NULL CHECK (event_type IN ('review', 'mention')),
  concept_id TEXT NOT NULL REFERENCES concepts(id),
  occurred_at TEXT NOT NULL
);
-- M2：每个批次包含完整、可恢复的候选集与确认回执。
CREATE TABLE graph_batches (
  batch_id TEXT PRIMARY KEY NOT NULL,
  doc_id TEXT NOT NULL,
  source_fp TEXT NOT NULL,
  page_range_json TEXT NOT NULL,
  candidates_json TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending', 'confirmed')),
  confirmation_hash TEXT,
  outcome_json TEXT,
  CHECK ((status = 'pending' AND confirmation_hash IS NULL AND outcome_json IS NULL)
      OR (status = 'confirmed' AND confirmation_hash IS NOT NULL AND outcome_json IS NOT NULL))
);
-- M4：UTC 日历日作为首版复习周期。
CREATE TABLE review_reminders (
  concept_id TEXT NOT NULL REFERENCES concepts(id),
  cycle_date TEXT NOT NULL,
  completed_at TEXT,
  PRIMARY KEY (concept_id, cycle_date)
);
CREATE TABLE concept_edges (
  id              TEXT PRIMARY KEY,
  doc_id          TEXT NOT NULL REFERENCES document_keys(id) ON DELETE CASCADE,
  source_id       TEXT NOT NULL REFERENCES concepts(id) ON DELETE CASCADE,
  target_id       TEXT NOT NULL REFERENCES concepts(id) ON DELETE CASCADE,
  relation_type   TEXT NOT NULL,              -- prerequisite | derives | contrasts | applies
  weight          REAL NOT NULL DEFAULT 0.6,
  evidence        TEXT DEFAULT '',
  created_at      TEXT NOT NULL
);

CREATE TABLE concept_mentions (
  id              TEXT PRIMARY KEY,
  doc_id          TEXT NOT NULL REFERENCES document_keys(id) ON DELETE CASCADE,
  concept_id      TEXT NOT NULL REFERENCES concepts(id) ON DELETE CASCADE,
  page            INTEGER NOT NULL,
  source_fp       TEXT,
  role            TEXT NOT NULL,              -- definition | derivation | application | passing_mention
  snippet         TEXT DEFAULT '',
  rects_json      TEXT DEFAULT '[]',
  confidence      REAL NOT NULL DEFAULT 0.8
);

-- 6. 目录树与全文/OCR 索引（M3）
CREATE TABLE toc_nodes (
  id              TEXT PRIMARY KEY,
  doc_id          TEXT NOT NULL REFERENCES document_keys(id) ON DELETE CASCADE,
  parent_id       TEXT DEFAULT NULL,
  level           INTEGER NOT NULL,
  title           TEXT NOT NULL,
  page            INTEGER NOT NULL,
  source          TEXT NOT NULL DEFAULT 'native', -- native | ai_toc_page | ai_headings | user
  sort_order      INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE page_index (
  doc_id          TEXT NOT NULL REFERENCES document_keys(id) ON DELETE CASCADE,
  page            INTEGER NOT NULL,
  source          TEXT NOT NULL,              -- native | ocr
  text            TEXT NOT NULL,
  blocks_json     TEXT DEFAULT '[]',
  fp              TEXT NOT NULL,
  updated_at      TEXT NOT NULL,
  PRIMARY KEY (doc_id, page)
);

-- 每本书一个当前索引任务；任务替换时生成新的 job_id。
CREATE TABLE index_jobs (
  doc_id TEXT PRIMARY KEY REFERENCES document_keys(id) ON DELETE CASCADE,
  job_id TEXT NOT NULL UNIQUE, fp TEXT NOT NULL, pipeline_version TEXT NOT NULL,
  target_pages_json TEXT NOT NULL, paused INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE index_pages_done (
  doc_id TEXT NOT NULL REFERENCES document_keys(id) ON DELETE CASCADE,
  page INTEGER NOT NULL, fp TEXT NOT NULL, pipeline_version TEXT NOT NULL,
  PRIMARY KEY (doc_id, page)
);
CREATE VIRTUAL TABLE page_fts USING fts5(doc_id UNINDEXED, page UNINDEXED, text);
-- 中文子串召回使用 page_index.text，详见 M3。
```

---

## 5. 分阶段开发路线图（M1 – M4）

每个阶段独立可交付，M1 分四个可独立验收的 PR、独立通过自动化回归测试，不留半成品分支：

| 阶段 | 里程碑名称 | 核心交付内容 | 对应用户需求 | 详细文档 |
| :--- | :--- | :--- | :--- | :--- |
| **Stage 1 (M1)** | **底座升级与核心阅读交互闭环** | SQLite WAL 引擎 + v2 无损迁移；`app.js` 原生 ESM 拆分；顶部多截图勾选托盘 + `pdf_current` 多图拉取；Claude 风格呼吸灯与 AI 写入 PDF 批注（含非 OCR 区域锚定）；离线 KaTeX 公式渲染与双态自由编辑；半屏类 Typora 笔记分屏 + Typora 文件监听 | #3, #6, #7, #9, #11 | [`docs/v3-stage-1-spec.md`](./v3-stage-1-spec.md) |
| **Stage 2 (M2)** | **知识导图、星图双视图与知识本体** | `concepts`/`concept_edges`/`concept_mentions` 完整读写与 MCP 工具；Gemini 四角星掌握度状态机与 5 档亮度光晕；知识点图（DAG）与星图（Canvas 星空）一键切换；节点类型（概念/方法/思想/前置）过滤；连线权重、孤立点高亮；书外补充知识点与跨书全局池 | #1, #2, #4, #5, #12 | [M2 详细规格](./v3-stage-2-spec.md) |
| **Stage 3 (M3)** | **渐进式初始化、无目录建索引与概念反查** | L0/L1/L2 渐进初始化面板；无目录 PDF 印刷目录识别与 AI 虚拟目录生成；macOS Vision 后台分批 OCR 调度器；按知识点三层混合反查（锚点 + FTS5/BM25 + 别名）；提及角色分级（过滤 `passing_mention`） | #8, #10 | [M3 详细规格](./v3-stage-3-spec.md) |
| **Stage 4 (M4)** | **Typora 深度协同、跨书星图与发布打磨** | macOS Typora 一键左右平铺与冲突合并；跨书知识关联与复习提醒；性能压测（1000 页 PDF + 500 节点星图）；多宿主打包（Antigravity / `.mcpb` / PyPI / DeepSeek）与完整文档更新 | #9, #11 及全局收口 | [M4 详细规格](./v3-stage-4-spec.md) |

---

## 6. MCP 工具演进计划（跨阶段契约）

为保证 `manifest.json`、`SKILL.md`、`tests/test_mcp_server.py` 与 `tests/mcp_tools.test.mjs` 的工具清单与 4 项布尔安全注解始终严格一致，各阶段 MCP 工具数量按以下计划演进：

| 阶段 | 工具总数 | 工具变更说明 | 静态安全注解 |
| :--- | :--- | :--- | :--- |
| **M1** | **14（不变）** | 不新增工具；增强 `pdf_current`（返回多图托盘与按 created_at、rowid 升序排列的 pending_ai_tasks，按 task_id 或 handoff_id 拉取相应快照）和 `pdf_add_note`（支持 `source_task_id` 闭环） | 完全维持既有 14 工具注解 |
| **M2** | **16（+2）** | 新增 `pdf_knowledge_read`（查询图谱、星图状态、孤立点、书外补充）与 `pdf_knowledge_write`（写入/更新知识点、边、掌握度与补充卡） | `read`: `readOnly=True`; `write`: `readOnly=False, destructive=False` |
| **M3** | **17（+1）** | 新增 `pdf_concept_lookup`（按知识点三层混合反查原文并按 `role` 过滤 `passing_mention`）；增强 `pdf_outline` 返回 AI 虚拟目录 | `lookup`: `readOnly=True, idempotent=True` |

> 每次扩充工具的 PR 必须同步更新 `server/mcp_server.py`、`manifest.json`、`skills/pdf-reader/SKILL.md`、`tests/test_mcp_server.py`（`ALL_TOOL_NAMES` 与注解集合）以及 `tests/mcp_tools.test.mjs`。

## 7. 跨阶段工程约束与静态安全基线

1. **零新增 Python 强依赖**：`server/pdf_db.py` 与 `server/pdf_store.py` 顶层仅允许 Python 标准库（含 `sqlite3`），保证 `--stdio-worker` 冷启动 `<25ms`。
2. **`TestMcpStaticSafety` 持续全绿**：
   - 新增 `server/pdf_db.py` 时，必须将其加入 `tests/test_mcp_server.py` 的 `SERVER_MODULES` 接受跨模块 AST 调用图检查。
   - 所有 `readOnlyHint=True` 工具访问 SQLite 时，必须先检查 `db_path.is_file()` 再通过 `sqlite3.connect(f"file:{db_path}?mode=ro", uri=True)` 只读打开；迁移前只读回退至旧 JSON；已有 WAL 库允许 SQLite 辅助文件，绝不调用 `mkdir`、`FileLock` 或隐式建库。
   - 所有 `destructiveHint=False` 工具严禁触达 `unlink`、`os.remove`、`delete_item`、`modify_item`。
3. **兼容既有持久化测试**：`pdf_store.py` 保留原有门面函数签名（`load_library`/`save_library`/`load_items`/`save_items`/`read_ocr_cache_page` 等），且 `pdf_ocr_mac.py` 保持对 `CACHE_DIR/ocr_<doc_id>.json` 的提交后兼容镜像，失败后从数据库重建，确保既有集成测试无破坏性断裂。
4. **Sidecar 与 Standalone 双模一致**：前端模块加载必须走 `window.sidecar.fetch` + 拓扑 `blob:` URL 重写（禁止网络相对路径 ESM `import`）；长耗时 AI 进度必须走异步任务 + 状态轮询（禁止依赖 `sidecar_sdk` 不支持的 SSE）。
5. **UI 布局稳定性**：顶栏按钮位置固定、切页/切面板/切开关零横向抖动、侧边栏与半屏面板可平滑滚动到底部、空态清晰简洁且无重复功能按钮。
