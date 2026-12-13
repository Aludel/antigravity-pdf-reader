<p align="center">
  <img src="assets/logo.svg" width="92" alt="PDF Reader logo">
</p>

<h1 align="center">PDF Reader — 跨平台智能体 PDF 阅读与上下文画布插件</h1>

<p align="center">
  <strong>同时原生支持 <em>Google Antigravity</em>、<em>Claude Desktop</em> 与 <em>DeepSeek Harness (`dsh`)</em> —— 纯上下文供给无冲突提问、一步框选公式图表、书页页码映射、双栏重排、BM25 跨文档检索、PDF 原生批注互通、macOS Vision 本地 OCR 与 Typora 笔记合并。</strong>
</p>

<p align="center">
  <a href="https://m8ven.ai/mcp/aludel/antigravity-pdf-reader?s=readme"><img src="https://m8ven.ai/badge/mcp/aludel/antigravity-pdf-reader" alt="M8ven"></a>
  <a href="https://github.com/Aludel/antigravity-pdf-reader/releases/latest"><img src="https://img.shields.io/github/v/release/Aludel/antigravity-pdf-reader?style=flat-square&color=2563eb" alt="Release"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-0ea5e9?style=flat-square" alt="License: MIT"></a>
  <img src="https://img.shields.io/badge/Google-Antigravity-4285F4?style=flat-square" alt="Antigravity">
  <img src="https://img.shields.io/badge/Claude_Desktop-.mcpb-D97757?style=flat-square" alt="Claude Desktop">
  <img src="https://img.shields.io/badge/DeepSeek_Harness-dsh%20%2F%20Cordis-4F46E5?style=flat-square" alt="DeepSeek Harness">
  <img src="https://img.shields.io/badge/Typora-Markdown%20drafts-10b981?style=flat-square" alt="Typora Markdown drafts">
</p>

<p align="center">
  <a href="README.md">English</a> · <strong>简体中文</strong>
</p>

<p align="center">
  <img src="assets/demo.svg" width="100%" alt="PDF Reader 演示动画：四色高亮、夜间模式、框选公式与 Typora 笔记合并">
</p>

---

## 🌐 阅读器与宿主适配

| 宿主平台 | 可视化阅读器体验 | MCP 与 Skill 集成方式 | 一键安装方式 |
| :--- | :--- | :--- | :--- |
| **Google Antigravity** | 右侧内嵌原生面板（`sidecar://pdf-reader/reader/`），底部预留 `96px` 安全区 | `plugin.json` + `mcp_config.json` + `SKILL.md` + `AGENTS.md` | `agy plugin install ...` 或解压 `pdf-reader-v2.0.0.zip` |
| **Claude Desktop** *(及 Claude Code)* | 调用 `pdf_open` 自动在本地拉起独立 `pdf.js` 阅读器（`http://127.0.0.1:18765`） | 原生 `.mcpb` 扩展包（`manifest.json`）+ `claude_desktop_config.json` + `~/.claude/skills` | 双击安装 `pdf-reader-v2.0.0.mcpb` 或运行 `bash bin/install.sh --target claude-desktop` |
| **DeepSeek Harness (`dsh`)** | 调用 `pdf_open` 自动在本地拉起独立 `pdf.js` 阅读器（`http://127.0.0.1:18765`） | Cordis 插件入口（`package.json`）+ `@deepseek-ai/dsh-mcp-client`（`cordis.patch.yml`）+ `.agents/skills` | `bash bin/install.sh --target deepseek-harness` |
| **ChatGPT** | 本地阅读器，按勾选分享截图和选文 | 私有 Secure MCP Tunnel，支持批注回写和全书建图 | [连接指南](integrations/chatgpt/README.md) |

---

> **发布版与开发版**
> v2.0.0 下载包提供 14 个 MCP 工具，尚未包含多截图托盘、宿主批注任务、SQLite 迁移、离线公式和半屏笔记。下文介绍的开发版提供 18 个 MCP 工具。请从同一提交安装阅读器和 MCP 服务。

[开发进度与验收说明](docs/PROGRESS.md) · [知识图谱使用与实现](docs/knowledge-map.md) · [单书项目工作区与跨会话记忆](docs/book-project.md)

## ✨ 核心亮点

- **纯上下文供给模式（彻底告别双聊天框遮挡）**：
  - 移除插件内重复自建的底部聊天框，阅读器底部预留 `96px` 安全区，完整保留宿主原生提问框（Antigravity `Ask anything`、Claude Desktop、`dsh`）的切换模型、语音、`/` 命令、`@` 引用与中途停止能力。
  - 在阅读器中选中文字或按住 `Option`/`Alt` 拖拽框选公式/图表（或按 `A` 切换框选工具）挂载到顶部上下文胶囊条，直接切回宿主输入框自然提问 —— 智能体调用 `pdf_current()` 一次即可拿到选区文字、书页映射与高清框选 PNG 图片！
- **一步式区域框选与四色语义标注**：
  - 支持 🟨 **重点**、🟥 **难点**、🟩 **概念**、🟦 **疑问** 四色文字高亮（选完即弹出紧凑跟进条支持立刻写批注或撤销）、按 `H` 进入**荧光笔模式**、`⌘Z` / `⌘⇧Z` 撤销重做。
  - 支持在公式、图表、三线表或无文字层的扫描页上直接拉框，一步存为四色**区域截图笔记（`kind: "area"`）**、设为提问上下文或复制高清截图。
- **学术精读交互体验**：
  - **跳转回退/前进栈（`⌘[` / `⌘]`）**、**文内引用悬停预览**（悬停公式或文献引用 `350ms` 浮窗预览目标切片）、**印刷书页偏移映射**（如“物理第 16 页 = 书本第 1 页”）、**页面 90° 旋转**、**智能体聚光灯联动**（`pdf_navigate` 平滑滚至讲解段落并脉冲高亮）、**夜间护眼模式（`Dark Pages`）**、宽屏并排侧栏与中英双语自适应界面。
- **双栏论文重排、BM25 跨文档检索与 macOS 本地 OCR**：
  - `pdf_read` 自动重排双栏学术论文阅读顺序并过滤跨页重复页眉页脚；`pdf_search` 采用纯 Python BM25 + 精确短语加分并附带目录章节路径，支持 `scope="all"` 跨已注册文档联合检索。
  - `pdf_crop_image` 可在内存中对局部公式/子图做 280+ DPI 无损高清重采样；`pdf_ocr` 在 macOS 上调用原生 Apple Vision 框架对扫描页按需本地 OCR 并缓存结果。即使扫描页带有可选中的页眉或页码，`pdf_read` 和 `pdf_search` 也会复用该页 OCR 缓存，搜索结果按页去重。
- **知识导图与星图**。从“更多”打开，添加本页概念、作者观点、方法或书外补充。可引用托盘中首个勾选的截图区域。选中先修知识，再指定后续知识和关系强度。路线图只按先修关系排序，星图显示全部关系。依次确认学完、完成复习和再次提及，星星会半填、全填、增亮。每个 PDF 版本独立保存。
  - 在触控板上双指滑动可平移画布，用底部的 − 和 + 按钮缩放。上下拖动详情面板的把手可调整高度。
- **PDF 初始化与反查**。进入「更多 → PDF 初始化」，选择全书、书签区间或自定页码。关闭图谱后可以继续阅读，刷新后可手动续做。候选经核对才加入图谱，跳过后可恢复。反查时可以保存多处原文依据，再次反查时可按提示复核找不到的摘录和发生变化的 OCR 区域。在「关联视图」中浏览先修、后续和相关知识。macOS 可在待检查页逐页触发本地 OCR。见[操作与存储说明](docs/knowledge-map.md)。
  - 完成全书索引后，在「AI 生成全书图谱」选择当前 Agent、复制 MCP 指令或直连服务。确认后分批读取全书文字与缓存 OCR，可续做、跨章节复核并在阅读器确认入图。[操作说明](docs/knowledge-map.md)。
- **多图提问**。逐次框选并加入托盘，勾选最多 8 张截图，输入疑问。Antigravity 提供当前会话接口时，可点**发到当前对话**，核对会话与所选数量后发送问题和快照令牌。Agent 通过 `pdf_current(handoff_id=...)` 取回所选 PNG。也可点**复制提问指令**，手动粘贴至支持此插件的宿主。复制前也需确认。持有令牌且可访问本机 PDF Reader MCP 的人能在 24 小时内读取所选材料。升级后，旧时间戳编号需重新生成。两种方式都不会在未发送的输入框中插入图片缩略图。
- **AI 回答自动写入批注**。点击顶栏页笔记旁带星光的对话气泡。默认关闭，当前浏览器会记住开关。开启后，托盘发送、复制或按回车都会请求将完整回答保存为批注，不会修改原 PDF。直接在宿主里提问时，需要宿主读取 `pdf_current()` 并遵循新版 MCP 写回指令。ChatGPT 专用连接器只接受阅读器生成的快照，请先在托盘点击**复制批注指令**。开关不会自动启用付费直连。
  - 生成期间请保持阅读器在线。关闭自动批注以服务器确认为准，断线时会重试，旧授权自上次更新起最多仍有效 **30 秒**。切换文档或阅读器报告的对话后，旧自动任务失效；实时提问还会核对选区或页码。阅读器只能核对宿主报告的对话编号，不能验证外部 MCP 调用方的身份；独立模式下可能没有对话编号。请勿转发任务编号。
- **宿主批注**。勾选托盘材料，点击**宿主批注**，再将指令粘贴到宿主对话中。自动复制失败时，弹窗会显示可手动复制的指令。排队期间，刷新后仍可从任务状态栏点击**复制指令**，继续使用同一任务。任务过期后请重新选择材料提交。
  - 仅在宿主报告开始生成批注或直连请求开始后显示呼吸灯。排队、写入、完成、取消及失败时不闪动。无法识别服务商时显示通用 AI 图标。 独立模式下若未识别宿主，可在启动前将 `PDF_READER_HOST_AGENT` 设为 `claude`、`deepseek`、`openai`、`gemini` 或 `antigravity`。
- **PDF 原生批注互通 + Markdown 草稿合并**：
  - `pdf_notes` 可同时读取插件笔记与 PDF 自带的标准 `/Annot` 原生高亮和批注（如在 macOS 预览、iPad 或 Zotero 中画的批注）。
  - 手动标注或按需调用 `pdf_add_note` 保存笔记。首次保存时，若文件不存在，会创建 `~/Documents/PDF Notes/<文件名>.md`。已有文件始终保留原文，每本书共用一份工作草稿。合并稿包含 `My Notes` 手写区和历史 `qa` 笔记。
  - 在分屏笔记中点击**查看合并稿**，对照原文件保留所需的外部修改。弹窗内的编辑只临时保留。点击**复制合并稿**时，若原文件又有改动，阅读器会刷新原文并暂停复制，方便再次核对。将合并稿复制到 Typora，在原文件保存后点击**核对并确认**。文件内容、标记和草稿版本均符合要求时才会清除草稿。
  - 旧版自动同步设置不再生效。删除最后一条批注也会保留原文件。如果文件系统不支持硬链接，请将首份草稿手动保存到提示路径。阅读时的标记保存在本地笔记库，源 PDF 保持原样。
  - **整本导出（开发源码）**。进入 **更多 → 导出带批注 PDF**，选择 AI 批注、荧光笔、区域框与高亮评论、逐页笔记和整书笔记。默认「复习版」包含上述五项及可打印的批注汇总。点击附录中的页码可回到原文。点「含知识卡片」得到一个 PDF，保留原生标记和三部分附录，整书笔记另附 Markdown 原文。原 PDF 自带的批注和附件始终保留。MCP 调用使用 `pdf_export_notes(format="annotated_pdf", include_book_notes=True, include_summary=True, include_knowledge=True)`。见[导出开关与笔记来源](docs/pdf-export.md)。
- **单书项目工作区与跨会话长期记忆（`~/Documents/PDF Notes/Books/<书名>/`）**：
  - 导入或打开任意 PDF 时，插件自动初始化该书专属项目目录：确定性模板 `AGENTS.md`（绑定 `doc_id`、绝不写入 PDF 原文、永不覆盖用户修改）、自动刷新的只读插件状态面板 `STATUS.md`（同步当前页、批注数、知识导图掌握进度与可学先修队列）、书本导读 `BOOK_BRIEF.md`、追加式学习日志 `STUDY_LOG.md` 及 `sessions/` 会话复盘卡。既可直接将该目录作为 Antigravity 项目打开，也可在任意会话通过 `pdf_current()`、`pdf_memory_read`、`pdf_memory_write` 无缝续读。详见[单书项目说明](docs/book-project.md)。
- **18 个配套 MCP 工具（`pdf_reader_mcp`）与 Python 单一存储内核**：
  - 由纯标准库 `server/pdf_store.py` 与 `server/pdf_project.py` 统一驱动 MCP 与轻量 Node 网关，严格满足只读与非破坏性安全注解约束。

---

## 🛠️ 18 个 MCP 工具一览（`pdf_reader_mcp`）

| 工具名称 | 安全级别 | 核心用途 |
| :--- | :--- | :--- |
| `pdf_current` | 只读 | 获取当前文档、物理/书本页码、页码偏移、实时选区、挂载上下文，若有框选截图则直接附带 PNG 图像 |
| `pdf_open` | 写入（非破坏性） | 在 Antigravity 面板或本地独立阅读器打开 PDF 并跳转到指定物理页或书页 |
| `pdf_navigate` | 写入（非破坏性） | 驱动阅读器平滑滚至指定页/句/框并闪烁临时聚光灯（原位置入回退栈，不建永久笔记） |
| `pdf_set_page_offset` | 写入（非破坏性） | 设定书本正文第 1 页对应的 PDF 物理页码（存储 `pdf_offset` 供书页导航换算） |
| `pdf_read` | 只读 | 按物理页或书页范围提取双栏重排、去页眉页脚后的干净文本（自动只读复用本地 OCR 缓存） |
| `pdf_search` | 只读 | BM25 + 精确短语混合检索，返回章节路径与书页，支持 `scope="all"` 跨文档检索 |
| `pdf_outline` | 只读 | 查看文档元数据、页码偏移、内嵌 `page_labels` 摘要与目录大纲 |
| `pdf_page_image` | 只读 | 内存渲染整页 PNG 图像，适合查看整页排版、图表与扫描页 |
| `pdf_crop_image` | 只读 | 按归一化 `[x, y, w, h]` 在内存中高清重采样局部公式、表格或子图（最高 2400px） |
| `pdf_ocr` | 写入（非破坏性） | macOS 原生 Vision 本地 OCR（单次最多 20 页），缓存文本与词框至 `.pdfnotes/cache/` |
| `pdf_notes` | 只读 | 列出插件高亮、区域截图笔记、页笔记、历史问答及 PDF 文件自带的原生 `/Annot` 批注 |
| `pdf_add_note` | 写入（追加） | 按需新增文字高亮（`quote`）、区域截图批注（`bbox`）或页面总结笔记并返回 Markdown 待合并状态 |
| `pdf_edit_note` | 破坏性 | 修改或删除插件笔记（PDF 原生 `pdf_*` 批注为只读，拒绝误删） |
| `pdf_export_notes` | 破坏性（覆盖） | 有待合并内容时导出工作草稿（`markdown_pending` 为真，`original_path` 指向原文件），可在 Typora/Finder 打开原文件或新导出的副本，或另存带标准原生批注的 PDF 副本（严禁覆盖源 PDF） |
| `pdf_graph_batch` | 写入候选 | 通过用户确认的单书令牌读取已索引范围或全书批次，实时校验原句与先修无环并暂存概念、书外补充与关系，正式入图需读者确认。 |
| `pdf_knowledge_read` | 只读 | 只读查询当前或指定 PDF 已保存的知识图谱（概念、书外补充、掌握度、关系、孤立点与已存依据），方便问答联动。 |
| `pdf_memory_read` | 只读 | 只读读取单书项目记忆（`BOOK_BRIEF.md`、`STUDY_LOG.md`、`sessions/`）及实时插件状态快照，不写入任何文件。 |
| `pdf_memory_write` | 写入（非破坏性） | 初始化单书项目骨架（`init`）、更新书本导读小节（`brief`）、追加学习日志（`log`）或保存会话复盘卡（`session`）；永不覆盖 `AGENTS.md`，不改动掌握度。中断的写入可能随后完成，重试必须沿用首次提交的 `idempotency_key` 和相同内容。 |

---

## 🚀 安装指南

### 切换开发版本前

请先关闭阅读器和所有 MCP 进程，再备份整个笔记目录，包括隐藏的 `.pdfnotes` 文件夹。查看 [`server/pdf_db.py`](server/pdf_db.py) 中的 `TARGET_SCHEMA_VERSION`。如果目标版本是 3.3，该版本既不能将数据库升级到 3.4，也不能打开已升级到 3.4 的数据库。

本次文档更新不包含按 PDF 版本过滤的功能，也不新增直连 AI 图片总量上限。在相应代码发布前，不要依赖此版本自动隐藏过期托盘条目，也不要假定导出会排除其他版本的所有批注。分享前请从当前 PDF 重新选取旧截图。实现进度见[版本校验（#43）](https://github.com/Aludel/antigravity-pdf-reader/pull/43)和[传输限制（#44）](https://github.com/Aludel/antigravity-pdf-reader/pull/44)。

### 通用前置依赖

- **Node.js** >= 18（零第三方 npm 依赖，无需 `npm install`）
- **Python 3.10+**，安装 `mcp` 与 `pymupdf`（启动器会自动探测 conda、Homebrew、系统 Python 或 `uv`）：
  ```bash
  pip install -r requirements.txt
  ```

---

### 方式一：统一脚本一键安装（自动备份原配置）

```bash
git clone https://github.com/Aludel/antigravity-pdf-reader
cd antigravity-pdf-reader
pip install -r requirements.txt

# 一次性同时配置三大平台：
bash bin/install.sh --target all

# 或单独安装到指定宿主：
bash bin/install.sh --target antigravity
bash bin/install.sh --target claude-desktop
bash bin/install.sh --target deepseek-harness
```

---

### 方式二：按各宿主原生包安装

#### 1. Claude Desktop（一键 `.mcpb` 桌面扩展包）

1. 在 [Releases](https://github.com/Aludel/antigravity-pdf-reader/releases/latest) 下载 **`pdf-reader-v2.0.0.mcpb`**。
2. 直接双击打开该文件，或在 **Claude Desktop → Settings → Extensions → Advanced settings → Install Extension…** 中选中安装。
3. 在对话中对 Claude 说：*"Open `~/Downloads/paper.pdf` on page 4 with PDF Reader"*，即可自动弹出本地交互式 PDF 阅读器与 Claude 并排联动。

#### 2. DeepSeek Harness (`dsh`)

运行 `bash bin/install.sh --target deepseek-harness` 会自动完成：
- 将技能安装到 `~/.dsh/skills/pdf-reader/SKILL.md` 与 `~/.agents/skills/pdf-reader/SKILL.md`（仓库内同时自带 `.agents/skills/pdf-reader/SKILL.md` 供工作区自动发现）。
- 在 `~/.dsh/cordis.patch.yml` 中注入 `@deepseek-ai/dsh-mcp-client` 实例（工具自动挂载为 `mcp__pdf_reader_mcp__*`），并生成 `~/.dsh/mcp.json`。
- 若需手动合并到特定 profile（如 `~/.dsh/profiles/web/cordis.patch.yml`），可直接参考 [`integrations/deepseek-harness/cordis.patch.yml`](integrations/deepseek-harness/cordis.patch.yml)。

#### 3. Google Antigravity

```bash
agy plugin install https://github.com/Aludel/antigravity-pdf-reader
# 或下载 Release 中的 pdf-reader-v2.0.0.zip 解压至 ~/.gemini/config/plugins/
```

---

## 🔒 隐私与开源许可

- **本地阅读与可选 AI 服务**。解析、OCR 与离线公式渲染均在本地完成。宿主批注通过 MCP 入队。配置密钥后，独立的直连按钮会显示接收方和截图数，点击后将文档名、问题和勾选内容发送给该服务。手动检查更新会访问 GitHub。详见[隐私说明](PRIVACY.md)和[安全说明](SECURITY.md)。
- **开源许可**：插件自身代码采用 [MIT License](LICENSE) 开源；内置的 `pdf.js`（`5.4.624`）保持其原有的 Apache-2.0 许可，详见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) 与 [CHANGELOG.md](CHANGELOG.md)。
