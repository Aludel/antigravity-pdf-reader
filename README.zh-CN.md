<p align="center">
  <img src="assets/logo.svg" width="92" alt="PDF Reader logo">
</p>

<h1 align="center">PDF Reader for Antigravity</h1>

<p align="center">
  <strong>在 Antigravity 右侧面板沉浸式读本地 PDF —— 划重点、框选公式截图提问、回答自动归档并实时同步为 Markdown 笔记。</strong>
</p>

<p align="center">
  <a href="https://github.com/Aludel/antigravity-pdf-reader/releases/latest"><img src="https://img.shields.io/github/v/release/Aludel/antigravity-pdf-reader?style=flat-square&color=2563eb" alt="Release"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-0ea5e9?style=flat-square" alt="License: MIT"></a>
  <img src="https://img.shields.io/badge/Antigravity-Plugin-6366f1?style=flat-square" alt="Antigravity Plugin">
  <img src="https://img.shields.io/badge/MCP%20%2B%20Sidecar-pdf.js%205.4-10b981?style=flat-square" alt="MCP + Sidecar">
</p>

<p align="center">
  <a href="README.md">English</a> · <strong>简体中文</strong>
</p>

<p align="center">
  <img src="assets/demo.svg" width="100%" alt="Antigravity PDF Reader 交互工作流演示动画">
</p>

---

## ✨ 核心特性

- **右侧沉浸式阅读面板（`pdf.js` 5.4）**：顶栏随向下滚动自动收起、移至顶部唤出；支持上百 MB 教材按需分块流式加载、夜间页面模式、每本书独立记忆缩放比例与上次阅读页码。
- **四色语义高亮与页面笔记**：支持 🟨 **Key Point（重点）**、🟥 **Hard（难点）**、🟩 **Concept（概念）**、🟦 **Question（疑问）** 四色标记与行内批注；按 `H` 开启**荧光笔模式**后拖选即高亮，完整支持 `⌘Z` / `⌘⇧Z` 撤销重做。
- **一键提问 / 解释 / 翻译与框选公式截图**：选中文字即可一键发送给 Antigravity，或按 `/` 展开提问框点 **Capture / Crop** 框选复杂公式、图表附在提问中；Antigravity 回答完毕后，答案会**自动归档**回该 PDF 的 **Q&A** 面板。
- **实时同步 Markdown（直连 Typora / Obsidian）**：所有高亮、批注、页面笔记与问答按页分组实时同步到 `~/Documents/PDF Notes/<文件名>.md`，文件顶部 `My Notes` 注释区内的手写总结每次同步都会原样保留。
- **10 个配套 MCP 工具（`pdf_reader_mcp`）**：让 Antigravity 实时感知你正在看哪份 PDF、哪一页、选中了哪段话，并支持全文搜索、高分辨率页面渲染（看公式/图表）以及直接在 PDF 页面上画高亮。

---

## 🚀 安装方式

### 环境要求

- **Antigravity**（App 或 IDE）
- **Node.js**（运行右侧面板 sidecar，零第三方 npm 依赖，无需 `npm install`）
- **Python 3**，安装 `mcp` 与 `pymupdf`：
  ```bash
  pip install -r requirements.txt
  ```
  *（若无法安装 `pymupdf`，可退回使用 `pypdf`，但 `pdf_page_image` 页面渲染截图需要 `pymupdf`。）*

### 方式一：通过 `agy` 命令行安装

```bash
agy plugin install https://github.com/Aludel/antigravity-pdf-reader
```

### 方式二：下载 Release `.zip` 手动安装

1. 在 [Releases](https://github.com/Aludel/antigravity-pdf-reader/releases/latest) 下载 `pdf-reader-v1.0.0.zip`。
2. 解压到 `~/.gemini/config/plugins/`，使清单位于 `~/.gemini/config/plugins/pdf-reader/plugin.json`：
   ```bash
   mkdir -p ~/.gemini/config/plugins
   unzip pdf-reader-v1.0.0.zip -d ~/.gemini/config/plugins/
   ```
3. 在 Antigravity 的 **Customizations** 页面确认 **PDF Reader** 已启用。

### 方式三：直接克隆仓库

```bash
git clone https://github.com/Aludel/antigravity-pdf-reader ~/.gemini/config/plugins/pdf-reader
```

---

## ⌨️ 阅读、批注与提问操作

### 打开 PDF

- 点击面板左上角 **Open PDF** 选择本地文件，或直接将 `.pdf` 拖入面板。
- 点击对话中的任意 `.pdf` 文件链接，会自动在右侧阅读器中打开。
- 在对话里说：「Open `~/Downloads/paper.pdf` with PDF Reader」，点击返回的链接即可跳转至目标页。

### 快捷键与交互一览

| 操作 | 方式 / 快捷键 |
| :--- | :--- |
| 翻页 / 跳页 | 滚动、`←` / `→`，或在顶栏页码框输入页码后回车 |
| 缩放与适宽切换 | `⌘+` / `⌘-`、触控板双指捏合、`⌘0` 或点击 **Width / Page**（每本书独立记忆） |
| 全文查找 | `⌘F`（`Enter` 下一个，`Shift+Enter` 上一个，`Esc` 关闭） |
| 目录 / 笔记 / 问答抽屉 | 右上角 `☰` 按钮 |
| 四色高亮 | 选中文字 → 点击 🟨 / 🟥 / 🟩 / 🟦 色块 |
| 荧光笔模式 | 点击顶栏荧光笔图标或按 `H` 开启，拖选文字直接高亮；`Esc` 或 `⌘E` 关闭 |
| 批注 / 改色 / 删除 / 追问 | 点击页面上已有的高亮块，在弹出面板中操作 |
| 写本页笔记 | 按 `N`，或在 `☰ → Notes` 栏点击 **＋ Page Note** |
| 撤销 / 重做 | `⌘Z` / `⌘⇧Z` |
| 就选中文字提问 / 解释 / 翻译 | 选中文字 → 点击 **Ask**、**Explain** 或 **Translate** |
| 局部截图提问 | 按 `/`（或点右下角 `?`）→ 点击 **Capture**（或点 **Crop** 拖拽框选局部公式/图表）→ `Enter` 发送 |
| 顶栏常驻 / 夜间页面 / Typora 导出 | 右上角 `⋯` 菜单 |

---

## 📝 笔记存储位置

默认存放在 `~/Documents/PDF Notes/`：

- `~/Documents/PDF Notes/<PDF 文件名>.md`：每份 PDF 对应一份按页分组的 Markdown 笔记，实时自动更新。写在顶部 `<!-- My Notes:start ... -->` 与 `<!-- My Notes:end -->` 之间的个人总结在每次同步时原样保留。
- `~/Documents/PDF Notes/Imported PDFs/`：通过拖拽导入的 PDF 副本（通过文件选择框或路径打开的 PDF 原地读取，不会重复拷贝）。
- `~/Documents/PDF Notes/.pdfnotes/`：书架索引、标注原始 JSON 与提问截图缓存（由插件原子读写维护，请勿手改）。

如需自定义目录或指定 Python 环境：
- 在 `sidecars/reader/sidecar.json` 与 `mcp_config.json` 中同时设置相同的 `PDF_READER_NOTES_DIR` 环境变量。
- 在 `mcp_config.json` 中可通过 `PDF_READER_PYTHON` 指定解释器路径。

---

## 🛠️ MCP 工具列表（`pdf_reader_mcp`）

`pdf_current`（当前阅读状态与选区）、`pdf_open`（在面板打开并跳页）、`pdf_read`（按页抽取原文）、`pdf_search`（忽略换行与连字符的全文搜索）、`pdf_outline`（元数据与书签目录）、`pdf_page_image`（高分辨率页面渲染看图/看公式）、`pdf_notes` / `pdf_add_note` / `pdf_edit_note`（读写笔记并在 PDF 上直接画高亮）、`pdf_export_notes`（导出并用 Typora 打开）。

---

## 📄 开源许可

插件自身代码采用 [MIT License](LICENSE) 开源；内置的 `pdf.js`（`5.4.624`）保持其原有的 Apache-2.0 许可，详见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) 与 [CHANGELOG.md](CHANGELOG.md)。
