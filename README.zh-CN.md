<p align="center">
  <img src="assets/logo.svg" width="92" alt="PDF Reader logo">
</p>

<h1 align="center">PDF Reader — 跨平台 AI 阅读与知识沉淀插件</h1>

<p align="center">
  <strong>支持 <em>Google Antigravity</em>、<em>Claude Desktop</em>、<em>DeepSeek Harness</em> 与 <em>ChatGPT</em> —— 在原生 AI 对话框旁提供无干扰本地阅读、精准上下文挂载、按键优先知识导图与完整本地笔记工作台。</strong>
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
  <a href="docs/media/pdf-reader-demo-en.mp4"><img src="docs/media/pdf-reader-preview-en.webp" width="100%" alt="PDF Reader 英文实录：在选文旁提问、给知识星图连线"></a>
</p>

<p align="center">
  <a href="docs/media/pdf-reader-demo-en.mp4"><strong>观看完整版英文实录（MP4）</strong></a> · 《Waves in Motion》（多普勒效应） · OpenAI GPT Agent 通过 MCP 真实调用
</p>

---

## 为什么选择 PDF Reader

读到不懂的地方，可以在原文旁直接提问，也可以把解释保存为批注。连接宿主对话时，在宿主中选择模型。[启用 Orca](docs/reader-conversation.md#standalone-orca) 的独立阅读器可以记住默认问答模型，也能在提问时临时切换。

**可选的 Orca 通道。** 设置 `PDF_READER_ORCA_WORKTREE` 后，还需在 `PDF_READER_ORCA_ISOLATED_AGENTS` 中列出[已隔离的 Agent](SECURITY.md#orca-isolation)。仅设置工作树路径时通道保持关闭。宿主原生问答不受影响。

- **边读边问**：选中文字后点「就地对话」，在原文旁的小窗里接着问；也可以点右下角「对话」从空白问题开始。宿主原有的对话框和模型切换功能照常可用。
- **边界清晰的本地优先设计**：选文、框选截图和托盘收集在确认发送前完全留在本地，不会静默上传；所有高亮、批注和导图均存入本地笔记库，源 PDF 文件保持原样。
- **面向长文与专业书籍的精读闭环**：双栏论文重排与页眉页脚去噪、印刷书页偏移映射、离线 KaTeX 数学公式渲染、macOS 原生 Vision 本地 OCR、按书隔离的知识导图与单书项目工作区，让阅读直接沉淀为可复用的知识。
- **轻量易部署**：阅读器使用 Node.js 内置 API，无需 `npm install`。Python 工作进程与 MCP 服务共用本地存储层，通过 PyMuPDF 处理 PDF。
- **提问并批注**：选中文字或框选图片后，Agent 的回答会作为阅读器批注保存在选区旁。源 PDF 不变；需要分享时，可另行导出带批注的 PDF 副本。
---

## 核心工作流

### 1. 精准挂载上下文与双轨提问

在任意页面选中文字（包含已做 macOS 本地 OCR 叠层的扫描页），或按住 `Option`/`Alt` 拖拽（按 `A` 也可切换）框选公式、图表与表格。多行选区自动计算完整外接框，高清区域截图自动控制在 `12 MiB` 存储上限内。

按回答的去处选择两种提问方式（详见[提问设计说明](docs/question-flows.md)）：

1. **提问并批注** —— 把完整解答直接保存在这处选区旁，不修改源 PDF。
   - 核对选区内容，可点选快捷提问词片或输入问题后提交。
   - 支持直发当前宿主对话，也可点击**复制批注指令**粘贴到任意已连接 PDF Reader MCP 的对话（排队期间可随时重新复制）。
   - 回答只由宿主 Agent 生成。复制指令不等于发送，粘贴到已连接 PDF Reader MCP 的对话并发送后，Agent 才能处理。
   - 批注内容采用离线 **KaTeX 公式**（支持行内/块级公式、转义金额符以及裸 `align`/`cases`/`matrix` 等 LaTeX 环境）与完整 Markdown（横向滚动表格、引用块内公式、代码块、保留序号的有序列表）渲染，超长批注支持自动折叠与展开。
   - 仅在 Agent 报告开始生成后显示呼吸灯。
2. **＋ 加入对话** —— 在收集栏中跨页收集文字与最多 **8 张区域截图**，统一输入问题、核对勾选数量与目标会话后，点击**发送到对话**或**复制提问指令**。
   - 即使只勾一项，回答也只留在对话里，不会额外生成页边批注，也不会在未发送的宿主输入框中插入缩略图。
   - 请勿转发指令：持有任务/交接引用且可访问 PDF Reader MCP 的会话最多在 24 小时内读取该次冻结快照；仅批注任务可以保存阅读器批注。
   - **页内对话**：选中文字后点「就地对话」，在选区旁提问，发送前可核对或移除选文。也可以从 PDF 右下角打开「对话」，默认只发送问题。需要引用本页时，点击「＋ 第 N 页文字」，核对最多 4,000 字的文字层节选。不会自动 OCR，也不附带整页截图、历史对话或笔记。
   - **选择模型**时，打开「设置」→「AI 问答 · 默认模型」→「选择模型」，选好 Agent、模型来源和可用的推理档位，点「保存为默认」。选择仅保存在当前笔记库和工作区。保存不会发送问题。要临时更换，点问答框里的模型名，之后可点「恢复默认」。
   - **通过 Orca 提问**时，核对模型、引文和问题再发送。点「解释」「翻译」「归纳」只会填写草稿。等待时可以收起面板，透明图标随接收问题的 Agent 变化。回答显示在原文旁。每题新建一个对话，要追问可点「引用上答」。问题和引文会出现在本机进程参数里。服务商可能留存对话并收费。隔离配置有误时，Agent 可能调用工具或访问文件。请勿发送敏感材料。
   - **通过 MCP 回传**时，请使用私有对话，并确保 MCP 服务连接的是当前阅读器的同一本地笔记库。宿主提供当前对话 ID 和 `sendMessage` 时可以直发。也可以将指令粘贴到**同一个**已连接 MCP 的对话。拥有指令和 MCP 权限的人，可在 15 分钟内通过 `pdf_chat_reply` 回答一次。[ChatGPT 私有连接器](integrations/chatgpt/README.md) 需加 `--enable-chat-reply` 启用回传。宿主缺少该工具时，请在宿主对话中查看回答。阅读器连续 90 秒失联后，回答权限即失效。「停止等待」不能撤回已发送的内容。
   - [对话框](docs/reader-conversation.md)仅在内存中保留最近 20 轮。刷新、切换 PDF 版本或切换已连接的宿主对话会清空此窗口记录，不删除宿主历史。收集栏多材料提问仍在宿主原生对话中回答。

### 2. 专注阅读、四色批注、分屏写作与完整导出

- **四色语义高亮与一步框选**：选中文本即可标为 🟨 **重点**、🟥 **难点**、🟩 **概念**、🟦 **疑问**并立刻写评论；按 `H` 进入**荧光笔模式**（支持 `⌘Z` / `⌘⇧Z` 撤销重做）；按 `A` 或 `Option`/`Alt` + 拖拽直接保存四色**区域截图笔记**或复制高清 PNG，顶部状态胶囊随时一键退出模式。
- **学术精读体验**：跳转历史栈（`⌘[` / `⌘]`）、**350ms 文内引用/公式悬停预览**（自动适配页面旋转）、**书页偏移映射**（设定物理页与印刷正文第 1 页的对应关系）、页面 90° 旋转、**夜间护眼模式（`Dark Pages`）**、**智能体聚光灯**（`pdf_navigate` 平滑滚至对应段落并闪烁定位）、中英双语自适应界面，以及只读查看/固定 PDF 原生 `/Annot` 批注（兼容 macOS 预览、iPad、Zotero）。
- **分屏笔记与 Typora 三步安全合并**：按 `N`（或顶栏**笔记写作**按钮）在 PDF 旁分屏整理整书笔记，总览视图自动加载截图缩略图并实时同步书页偏移。`~/Documents/PDF Notes/` 下已有文件绝不静默覆盖，变更先存入每书独立草稿，通过**查看合并稿**分三步安全合并：
  1. 对照原文件与合并建议，保留你的外部手改内容。
  2. 复制合并结果并在 Typora 保存（若期间原文件有外部变动，复制前会自动刷新并暂停确认）。
  3. 点击**核对并确认**，校验文件内容、标记和草稿版本一致后才清空草稿。
- **单文件带批注 PDF 副本与自定义目录 Markdown 导出**：
  - 进入 **更多 → 导出带批注 PDF**，生成独立复习副本（始终保留源 PDF 原有批注与附件，永不覆盖源文件）。提供**复习版**、**含知识卡片**和**自定义**三档，并实时显示本地已有条目计数，可自由勾选原页标记（AI 批注、荧光笔、区域框与高亮批注、页笔记）与文末附录（全书笔记 + 嵌入 Markdown 附件、可点击跳回原页的可打印批注汇总、知识卡片与关系）。详见[导出指南](docs/pdf-export.md)。
  - 通过 `pdf_export_notes(..., output_path=...)` 导出 Markdown 到自定义目录时，会自动重写截图相对路径，确保图片链接不失效。

### 3. 按键优先的单书知识导图与 3 步 PDF 初始化

按 `K`（或顶栏导图按钮）打开按书本版本独立保存的知识工作台（详见[知识导图指南](docs/knowledge-map.md)）：

- **直达视图切换与精简操作区**：顶栏一键切换 **[ 星图 | 路线图 ]**（星图展示全部关系，路线图按先修关系排布），内嵌搜索框（`⌘F`）、轻量化筛选（未连线节点、星名显示），支持双指平移、缩放与面板停靠。
- **编辑、复习与画线**：点星打开与新建卡片相同的中央窗口。可标记学完或复习、回退一级、点 `原文 p.X` 回到原页，或从 `⋯` 反查书中依据、仅看关联、按需使用 Agent 自测或删除。画线时先点**连线**，选择线型，再点起点和终点。点终点即保存，误连可点**撤销连线**。单纯翻页或查看 Agent 回答不会推进掌握度。
- **3 步向导式 PDF 初始化**（`更多 → PDF 初始化` 或导图顶栏**初始化**）：
  1. **本地索引与扫描体检**：支持全书、书签区间或自定义页码（无目录时提供快捷范围），进度可暂停续做，自动统计已索引区间、空白页与低文本扫描页。
  2. **串行可控本地 OCR（macOS）**：识别到扫描件时自动展开待检查页，提供单页 OCR 或带节流间隔、随时可暂停的**批量串行 OCR**，避免轻薄本持续高负载发烫。
  3. **Agent 生成知识图谱与候选核对**：授权宿主 MCP Agent 按本次范围或全部已索引页分批建图，实时展示节点/连线与复核进度，自动检测并取消勾选会与现有图谱成环的先修边；审核面板支持全选/全不选/仅选知识点，且每条书内条目均可点 `原文 p.X` 跳回原页核对；同时提供本地规则候选，点击 **`＋ 新建卡片`** 打开同一个编辑窗口，核对后保存。
- **按需使用 Agent**：按书开启[自测](docs/knowledge-mastery.md)，或单独为一张卡片[推荐连线](docs/knowledge-links.md)。每次交给 Agent 前先预览依据，建议和进度由读者确认。手动建卡和画线仅在本机进行。

### 4. 单书项目工作区与跨会话记忆

导入或打开任意 PDF 时，插件会在 `~/Documents/PDF Notes/Books/<书名>/`（受 `PDF_READER_NOTES_DIR` 控制，按文档版本隔离）自动初始化该书专属项目目录（详见[单书项目说明](docs/book-project.md)）：

- `AGENTS.md` —— 绑定 `doc_id` 的工作区指引（不写入 PDF 原文，永不覆盖用户手改）。
- `STATUS.md` —— 自动刷新的只读状态面板，同步当前阅读页、批注数、索引诊断与知识导图掌握进度。
- `BOOK_BRIEF.md`、追加式 `STUDY_LOG.md` 与 `sessions/` —— 跨会话学习记忆，在任意宿主中都可通过 `pdf_current`、`pdf_memory_read`、`pdf_memory_write` 读取与沉淀。

---

## 支持平台与快速安装

| 宿主平台 | 阅读器体验 | 集成方式 | 快速安装 |
| :--- | :--- | :--- | :--- |
| **Google Antigravity** | 右侧内嵌面板（`sidecar://pdf-reader/reader/`），底部预留 `96px` 安全区 | `plugin.json` + `mcp_config.json` + `skills/` + `rules/AGENTS.md` | `agy plugin install ...` 或 `bash bin/install.sh --target antigravity` |
| **Claude Desktop** *(含 Claude Code)* | 调用 `pdf_open` 自动拉起本地独立 `pdf.js` 阅读器（`http://127.0.0.1:18765`） | 一键 `.mcpb` 扩展包（`manifest.json`）+ `claude_desktop_config.json` + `~/.claude/skills` | 双击 `pdf-reader-v3.0.0.mcpb` 或 `bash bin/install.sh --target claude-desktop` |
| **DeepSeek Harness (`dsh`)** | 调用 `pdf_open` 自动拉起本地独立 `pdf.js` 阅读器（`http://127.0.0.1:18765`） | DSH 组合包（`package.json` 的 `dsh.bundle`）+ `@deepseek-ai/dsh-mcp-client` + 内置技能 | 在 DSH **插件**页粘贴仓库地址（或 `dsh plugin --profile web add https://github.com/Aludel/antigravity-pdf-reader`），或 `bash bin/install.sh --target deepseek-harness` |
| **ChatGPT** | 本地阅读器，按勾选分享文字与截图 | 私有 OpenAI Secure MCP Tunnel（支持批注回写与建图复核） | [ChatGPT 连接指南](integrations/chatgpt/README.md) |

> **从 v2 升级**
> 从 [GitHub Releases](https://github.com/Aludel/antigravity-pdf-reader/releases/tag/v3.0.0) 下载 **v3.0.0** 的 `.mcpb` 或 `.zip`。通用 MCP 服务提供 **19 个工具**，ChatGPT 私有连接器提供 **3 个**。升级前请关闭阅读器和 MCP 宿主，并备份整个 `~/Documents/PDF Notes`（包括 `.pdfnotes/`）。v3 会将笔记库迁移到 SQLite，请同步升级阅读器和 MCP 服务。若需回到 v2，请让 v2 使用升级前的备份，不要打开已迁移的笔记库。

**升级独立阅读器：** 先保存旧标签页的编辑，完成或取消其中的任务。升级后请通过新版 Agent 重新打开 PDF，不要沿用收藏的本地地址。旧进程仍在运行时，新版可能使用另一个端口，不会终止旧进程或删除笔记。未接入宿主时可运行 `antigravity-pdf-reader --call pdf_open --args '{"path":"/absolute/path/book.pdf"}'`；源码版将命令开头替换为 `python3 server/mcp_server.py`。

### 环境准备

- **Node.js >= 18**（零第三方 npm 依赖，无需 `npm install`）
- **Python 3.10+**，安装 `mcp` 与 `pymupdf`（启动器会自动探测 conda、Homebrew、系统 Python 或 `uv`）：
  ```bash
  pip install -r requirements.txt
  ```

### 一键脚本安装（源码版推荐）

克隆仓库后运行统一安装脚本（修改配置前自动备份原文件，可加 `--dry-run` 预演）：

```bash
git clone https://github.com/Aludel/antigravity-pdf-reader
cd antigravity-pdf-reader
pip install -r requirements.txt

# 一次性配置三大宿主平台：
bash bin/install.sh --target all

# 或仅安装指定宿主：
bash bin/install.sh --target antigravity
bash bin/install.sh --target claude-desktop
bash bin/install.sh --target deepseek-harness
```

### 各宿主补充说明

- **Google Antigravity**：支持 `agy plugin install https://github.com/Aludel/antigravity-pdf-reader`、`bash bin/install.sh --target antigravity`，或将发行包解压到 `~/.gemini/config/plugins/`。
- **Claude Desktop**：可直接双击安装 `pdf-reader-v3.0.0.mcpb`（或在 **Settings → Extensions → Advanced settings → Install Extension…** 选择），或运行源码安装脚本 / 参考 [`integrations/claude-desktop/claude_desktop_config.example.json`](integrations/claude-desktop/claude_desktop_config.example.json)。安装后对 Claude 说 *"Open `~/Downloads/paper.pdf` on page 4 with PDF Reader"* 即可拉起阅读器。
- **DeepSeek Harness (`dsh`)**：可在 DSH **插件**页直接粘贴 `https://github.com/Aludel/antigravity-pdf-reader` 安装组合包（或运行 `dsh plugin --profile web add https://github.com/Aludel/antigravity-pdf-reader`）。也可运行 `bash bin/install.sh --target deepseek-harness` 自动安装技能（`~/.dsh/skills/` 与 `~/.agents/skills/`）、写入 `~/.dsh/cordis.patch.yml` 并生成 `~/.dsh/mcp.json`（组合包与全局 `~/.dsh/cordis.patch.yml` 二选一启用，避免重复注册同一个 `pdf_reader_mcp` 名称）；手动配置特定 profile 可参考 [`integrations/deepseek-harness/cordis.patch.yml`](integrations/deepseek-harness/cordis.patch.yml)。
- **独立模式宿主图标（可选）**：设置环境变量 `PDF_READER_HOST_AGENT` 为 `claude`、`deepseek`、`openai`、`gemini` 或 `antigravity`，可在独立阅读器中显示对应宿主生成图标。

---

## 快捷键与常用操作速查

| 操作 | 快捷键 / 手势 |
| :--- | :--- |
| 翻页 / 跳转指定页 | 滚轮、`←` / `→`，或在顶栏输入页码后按 `Enter` |
| 跳转回退 / 前进 | `⌘[` / `⌘]`，或使用顶栏箭头。窄窗下可在「更多」`⋯` 中查看可用的跳转操作。 |
| 最近阅读与更多菜单 | 聚焦书名或 `⋯`，按 `Enter` 或 `↓` 打开，`↑` / `↓` 移动，`Home` / `End` 跳到首末项，`Esc` 返回原按钮。 |
| 文档内查找 / 导图内搜索 | `⌘F` 或 `Ctrl+F`。用快捷键查找 PDF 内容后，按 `Esc` 即可回到正文。 |
| 缩放、适配宽度/整页与旋转 | `⌘+` / `⌘-`、双指缩放、`⌘0`（切换适配模式）、`⋯ → 旋转 90°` |
| 文内引用悬停预览 | 悬停在 PDF 内部链接上可预览，点击可跳转。在**设置**关闭预览后，链接仍可正常点击。 |
| 设置书页偏移 | 点击顶栏页码后缀，设定“当前 PDF 页 = 书本第 1 页” |
| 四色文字高亮 | 选中文字 → 点击 🟨 **重点**、🟥 **难点**、🟩 **概念** 或 🟦 **疑问** |
| 荧光笔模式 | 按 `H` 开启（划选即高亮；按 `Esc`、`⌘E` 或顶部退出胶囊关闭） |
| 一步区域框选 / 截图 | 按 `A` 或按住 `Option`/`Alt` 拖拽（按 `Esc`、`⌘E` 或顶部退出胶囊关闭） |
| 就选区或截图提问 | 选中文字或框选区域 → 选择 **提问并批注** 或 **＋ 加入对话** |
| 分屏笔记 / 页笔记 | 按 `N`（或顶栏**笔记写作**按钮 / `☰` 抽屉内 **＋ 页笔记**） |
| 切换侧栏与笔记标签 | 焦点在侧栏标签上时，用 `←` / `→` 切换目录与笔记。在分屏笔记中，先将焦点移到页码或「全书笔记」标签上。用 `←` / `→` 移动焦点，再按 `Enter` 或空格切换。 |
| 调整左右分栏宽度 | 聚焦分隔条，按 `←` / `→` 调整笔记宽度，`Home` 恢复默认宽度。 |
| 知识导图 | 按 `K` 打开（`Esc` 取消当前连线/操作，空闲时关闭导图） |
| 撤销 / 重做批注 | `⌘Z` / `⌘⇧Z` |
| 阅读器设置 | 顶栏齿轮**设置**：界面语言、深色 PDF 页面、自动隐藏顶栏与可选功能 |
| 初始化、Typora、导出与项目目录 | `⋯` 菜单（**PDF 初始化**、**在 Typora 打开笔记**、**导出带批注 PDF**、**打开单书项目文件夹**） |

知识导图的界面在首次打开时才加载，不随 PDF 启动。关闭**知识导图与 PDF 初始化**会隐藏入口，保留卡片和本地索引；已经加载的模块在正常重载后释放。关闭链接预览会清空预览画布，关闭内嵌批注列表会停止阅读器单独提取并清空其结果。翻页、PDF 内容及自己的笔记都不受影响。更改后的阅读器设置、画笔颜色和默认缩放保存在本地笔记库的 `.pdfnotes/preferences.json` 下，并在浏览器中缓存。使用同一笔记库的不同浏览器会共享这些设置。单本书的缩放记录仍保存在浏览器中。

---

## 19 个 MCP 工具一览（`pdf_reader_mcp`）

| 工具名称 | 安全级别 | 核心用途 |
| :--- | :--- | :--- |
| `pdf_current` | 只读 | 读取当前 PDF、物理/书页、实时选文与单书项目摘要；传入 `task_id` 或 `handoff_id` 获取已确认冻结快照与最多 8 张内联 PNG（支持 1-based `image_index` 逐张取图；实时截图超 12 MiB 时返回 `capture_warning`）。 |
| `pdf_open` | 写入（非破坏性） | 在 Antigravity 面板或本地独立阅读器打开指定 PDF 并跳转至物理页或书页（支持 `use_book_page`）。 |
| `pdf_navigate` | 写入（非破坏性） | 驱动阅读器平滑滚至指定页、原句或归一化 `bbox` 并闪烁临时聚光灯，不创建永久笔记。 |
| `pdf_set_page_offset` | 写入（非破坏性） | 设定印刷正文第 1 页对应的物理页码（存储 `pdf_offset` 供书页导航换算）。 |
| `pdf_read` | 只读 | 按物理页或书页范围提取双栏重排、去页眉页脚后的干净文本（自动只读复用本地 OCR 缓存）。 |
| `pdf_search` | 只读 | 纯只读 BM25 + 精确短语混合检索，返回章节路径与书页，按页去重并复用 OCR 缓存，支持 `scope="all"` 跨文档检索。 |
| `pdf_outline` | 只读 | 读取文档元数据、`pdf_offset`、内嵌 `page_labels` 摘要与内置目录大纲。 |
| `pdf_page_image` | 只读 | 内存渲染整页 PNG 图像（支持 `use_book_page`），适合查看整页排版、图表与扫描页。 |
| `pdf_crop_image` | 只读 | 按归一化 `[x, y, w, h]` 在内存中高清重采样局部公式、表格或子图（最高 2400px）。 |
| `pdf_ocr` | 写入（非破坏性） | 在 macOS 上调用原生 Vision 框架对最多 20 页扫描页执行本地 OCR（支持 `use_book_pages` 与 `lang`），缓存结果至 `.pdfnotes/cache/`。 |
| `pdf_notes` | 只读 | 列出插件高亮、区域截图笔记、页笔记、AI 批注（`ai_note`）、历史问答及只读 PDF 原生 `/Annot` 批注（`include_native=True`）。 |
| `pdf_add_note` | 写入（追加） | 新增文字高亮（`quote`）、区域截图批注（`bbox`）、页笔记，或完成已授权的 `source_task_id` 批注回写（最高 20,000 字）并生成待合并 Markdown 草稿。 |
| `pdf_edit_note` | 破坏性 | 修改或永久删除插件笔记（PDF 原生 `pdf_*` 批注为只读，受保护不可删）。 |
| `pdf_export_notes` | 破坏性（覆盖） | 导出待合并 Markdown 草稿或自定义路径 Markdown（自动重写图片相对路径）、在 Typora/Finder 打开，或另存单文件带批注 PDF 副本（严禁覆盖源 PDF）。 |
| `pdf_chat_reply` | 写入（非破坏性） | 凭阅读器签发的单轮指令向页内对话框返回一次回答。不能读取选区、写入笔记或批注。 |
| `pdf_graph_batch` | 写入（非破坏性） | 凭阅读器授权令牌分批建图，或为单张卡片推荐连线、评估自测。仅暂存建议，保存和进度变更须由读者确认。 |
| `pdf_knowledge_read` | 只读 | 只读查询当前或指定 PDF 已保存的知识导图（概念、书外补充、掌握阶段、关系、孤立点与已钉依据）。 |
| `pdf_memory_read` | 只读 | 只读查询单书项目记忆（`BOOK_BRIEF.md`、`STUDY_LOG.md`、`sessions/`）与实时插件进度，不创建或修改文件。 |
| `pdf_memory_write` | 写入（非破坏性） | 初始化单书项目（`init`）、更新书本导读、追加学习日志或保存会话复盘卡；永不覆盖 `AGENTS.md`，不改动掌握度（通过 `idempotency_key` 保障安全重试）。 |

---

## 架构概览与延伸文档

```text
plugin.json / manifest.json / package.json   多宿主清单（Antigravity、Claude Desktop .mcpb、dsh）
bin/mcp-launcher.mjs & bin/install.sh        跨平台 Python/uv 自动探测启动器与统一安装脚本
server/mcp_server.py & chatgpt_mcp.py        通用 FastMCP 服务端（19 项）与 ChatGPT 私有连接器（默认 3 项，可选页内回传）
server/pdf_store.py & pdf_db.py              本地存储、SQLite 事务、Markdown 合并与 stdio 入口
server/pdf_rpc_*.py & pdf_preferences.py     按业务拆分的阅读器请求处理、带版本的笔记库偏好设置
server/pdf_layout.py & pdf_ocr_mac.py        双栏重排、BM25 检索、原生批注读取与 macOS Vision 本地 OCR
server/pdf_export.py & pdf_appendix.py       单文件带批注 PDF 副本、可打印汇总附录与知识卡片排版
server/pdf_index.py, pdf_graph.py,           可续做索引、AI 建图暂存、知识卡片、掌握度自测与连线推荐
  pdf_knowledge.py & pdf_mastery.py
server/pdf_project.py                        单书项目工作区（AGENTS.md、STATUS.md 与跨会话记忆）
sidecars/reader/main.mjs                     Node 网关、路由、嵌入与独立模式资源加载
  store-worker.mjs & reader-*.mjs            Python 工作进程、阅读状态、宿主指令与运行时文件
  app.js, loader.js & modules/               PDF.js 阅读界面、离线 KaTeX、菜单、偏好与批注
skills/ & .agents/skills/ & rules/AGENTS.md  同步的跨宿主技能（pdf-reader、pdf-init）与安全规则
```

### 专题文档

- [开发进度与验收状态](docs/PROGRESS.md)
- [提问设计与双轨流程](docs/question-flows.md)
- [知识导图与 PDF 初始化指南](docs/knowledge-map.md)
- [知识导图连线说明](docs/knowledge-links.md)
- [AI 自测与掌握度依据](docs/knowledge-mastery.md)
- [带批注 PDF 导出指南](docs/pdf-export.md)
- [单书项目工作区与跨会话记忆](docs/book-project.md)
- [ChatGPT 私有隧道连接指南](integrations/chatgpt/README.md)
- [贡献指南](CONTRIBUTING.md) · [更新日志](CHANGELOG.md)

---

## 隐私安全与开源许可

- **本地处理与 Agent 交接**：PDF 解析、索引、macOS Vision OCR 与 KaTeX 渲染均在本地完成。阅读器不使用模型 API 密钥，也不直接向模型服务商发送材料。所有 AI 任务都由宿主 Agent 处理，适用宿主的隐私与用量规则。手动检查更新会访问 GitHub。详见 [PRIVACY.md](PRIVACY.md) 与 [SECURITY.md](SECURITY.md)。
- **开源许可**：插件源码采用 [MIT License](LICENSE) 开源；内置的 `pdf.js`（`5.4.624`）与 KaTeX 遵循各自原有开源许可，详见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
