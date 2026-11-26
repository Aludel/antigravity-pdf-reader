<p align="center"><img src="assets/logo.svg" width="96" alt="PDF 阅读器 logo"></p>

# PDF 阅读器（pdf-reader）

[![Release](https://img.shields.io/github/v/release/Aludel/antigravity-pdf-reader)](https://github.com/Aludel/antigravity-pdf-reader/releases/latest)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
![Antigravity plugin](https://img.shields.io/badge/Antigravity-plugin-4285F4)

在 Antigravity 右侧面板读本地 PDF。选中文字就能高亮、批注，或直接向 Antigravity 提问；回答和标记会实时整理成 Markdown 笔记，可以用 Typora 打开。

> An [Antigravity](https://antigravity.google) plugin: a pdf.js reader pane with highlights, page notes and ask-the-agent Q&A, synced to Markdown notes, plus an MCP server that lets the agent read, search and annotate the PDF you are looking at. UI and docs are in Simplified Chinese.

## 安装

### 环境要求

- Antigravity（App 或 IDE）
- Node.js（运行右侧面板 sidecar，无需 `npm install`，没有第三方依赖）
- Python 3，装好 `mcp` 和 PyMuPDF：`pip install -r requirements.txt`（装不上 PyMuPDF 时可用 `pypdf` 代替，但 `pdf_page_image` 页面截图不可用）

### 方式一：用 agy 命令行从 GitHub 安装

```bash
agy plugin install https://github.com/Aludel/antigravity-pdf-reader
```

### 方式二：下载 Release 手动安装

1. 在 [Releases](https://github.com/Aludel/antigravity-pdf-reader/releases/latest) 下载 `pdf-reader-v1.0.0.zip`。
2. 解压到 `~/.gemini/config/plugins/`，得到 `~/.gemini/config/plugins/pdf-reader/plugin.json`：

   ```bash
   unzip pdf-reader-v1.0.0.zip -d ~/.gemini/config/plugins/
   ```

3. 插件会被自动发现，在 Antigravity 的 Customizations 里确认「PDF 阅读器」已启用，右侧面板即可打开。

### 方式三：克隆仓库

```bash
git clone https://github.com/Aludel/antigravity-pdf-reader ~/.gemini/config/plugins/pdf-reader
```

## 目录结构

```text
plugin.json               插件清单
mcp_config.json           MCP 服务 pdf_reader_mcp
bin/run-mcp-server.sh     自动寻找带 mcp + PyMuPDF 的 Python 并启动服务
server/mcp_server.py      MCP 服务实现
sidecars/reader/          右侧面板（Node sidecar + pdf.js 前端）
skills/pdf-reader/        配套技能
rules/AGENTS.md           处理 <PDF_READER_REQUEST> 的规则
assets/logo.svg           图标
```

运行时状态写在插件目录下的 `run/`（已在 `.gitignore` 中忽略），笔记写在 `~/Documents/PDF笔记/`。

## 打开 PDF

- 面板左上角「打开 PDF」→ 选择文件（系统文件选择框），或者直接把 PDF 拖进面板。
- 点开对话里的任意 `.pdf` 文件链接，会直接用这个阅读器打开。
- 在对话里说「用 PDF 阅读器打开 ~/Downloads/xxx.pdf」，回复里会出现一个可点击的入口。
- 再次打开面板时，自动回到上次读的文档和页码。左上角的书架列出最近读过的文档。

## 阅读与提问

顶栏悬浮在页面上方，向下滚动阅读时会自动收起（鼠标移到顶部边缘或向上滚动即可唤出；也可以在右上角 ⋯ 里开启「顶栏常驻」）。书架与顶栏会自动去掉文件名里的下载站后缀与冗长括号，鼠标悬停可看完整路径。

| 操作 | 方式 |
| :--- | :--- |
| 翻页 / 跳页 | 滚动，`←` `→`，或在顶栏页码框输入页码后回车 |
| 缩放 | `⌘+` / `⌘-`，触控板双指捏合；`⌘0` 或点「适宽 / 整页」切换（每本书的自定义缩放会自动记住） |
| 查找 | `⌘F`（Enter 下一个，Shift+Enter 上一个） |
| 目录 | 右上角 ☰ →「目录」 |
| 就选中内容提问 | 选中文字 →「提问」把它引用到提问框，写下问题后回车 |
| 一键解释 / 翻译 | 选中文字 →「解释」或「翻译」 |
| 直接提问 / 截图提问 | 点右下角提问按钮或按 `/` 展开提问框，可点「截图」把当前阅读区域（或再点「框选」拉框局部）加入提问（Enter 发送，Shift+Enter 换行，Esc 收起） |

回答显示在左侧对话里，完成后会自动存进这份 PDF 的「问答」笔记（☰ →「问答」）。

## 做笔记（和 note 插件一样）

| 操作 | 方式 |
| :--- | :--- |
| 高亮 | 选中文字 → 点颜色：🟨 重点、🟥 难点、🟩 概念、🟦 疑问 |
| 荧光笔模式 | 点顶栏荧光笔图标或按 `H` 开启（左下角会浮出四色圆点），之后拖选文字即直接高亮；`Esc`（或 `⌘E`）关闭 |
| 批注 / 改色 / 删除 / 追问 | 点一下已有高亮，在弹出框里操作 |
| 页面笔记 | 按 `N`，或在 ☰ →「笔记」筛选栏点「＋ 本页笔记」（也可从右上角 ⋯ →「写本页笔记」打开） |
| 撤销 / 重做 | `⌘Z` / `⌘⇧Z`（光标不在输入框时） |
| 浏览全部笔记 | 右上角 ☰ →「笔记」，可按颜色筛选，点击原文跳回 PDF 对应位置 |
| 用 Typora 打开 | ☰ →「在 Typora 中打开笔记」 |
| 顶栏常驻 / 夜间页面 | 右上角 ⋯ →「顶栏常驻」/「夜间页面」 |

## 笔记存在哪里

- `~/Documents/PDF笔记/<PDF 文件名>.md`：每份 PDF 一个文件，按页分组列出高亮、批注、页面笔记和问答，实时自动更新。自己写的总结放在文件开头「我的笔记」两行注释之间，同步时会原样保留。注释以外的部分每次同步都会重新生成。
- `~/Documents/PDF笔记/PDF原件/`：拖进面板的 PDF 会复制一份到这里。用文件选择框或路径打开的 PDF 不会复制。
- `~/Documents/PDF笔记/.pdfnotes/`：书架和笔记的原始数据，请不要手改。

想换存放位置，可以在 `sidecars/reader/sidecar.json` 和 `mcp_config.json` 里加环境变量 `PDF_READER_NOTES_DIR`，两处要设成同一个目录。

## 给 Antigravity 用的工具（MCP：`pdf_reader_mcp`）

`pdf_current`（你正在看什么）、`pdf_read`（按页读原文）、`pdf_search`（全文搜索）、`pdf_outline`（目录）、`pdf_page_image`（页面截图，用于图表和公式）、`pdf_open`（在面板打开）、`pdf_notes` / `pdf_add_note` / `pdf_edit_note`（读写笔记，Antigravity 也能直接在 PDF 上画高亮）、`pdf_export_notes`（生成笔记并用 Typora 打开）。

MCP server 需要一个装了 `mcp` 和 PyMuPDF（或 pypdf）的 Python 3，启动脚本会自动寻找；也可以用环境变量 `PDF_READER_PYTHON` 指定解释器。

## 排查

- 面板空白：在 Antigravity 的 Customizations 里确认插件已启用。sidecar 由 Antigravity 托管，修改插件文件后面板会自动刷新。
- 提问后「问答」一直显示「等待回答」：回答完成后最多几秒就会同步过来。如果对话被中断，下一轮对话开始时会以已有内容收尾。
- PDF 有密码：打开时会要求输入密码。agent 的读取工具不支持带密码的 PDF。

## 许可证

插件自身代码使用 [MIT](LICENSE) 许可证。内置的 pdf.js 5.4.624 保持其 Apache-2.0 许可证，见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。更新记录见 [CHANGELOG.md](CHANGELOG.md)。
