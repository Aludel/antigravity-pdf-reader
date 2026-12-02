<p align="center">
  <img src="assets/logo.svg" width="92" alt="PDF Reader logo">
</p>

<h1 align="center">PDF Reader — 跨平台智能体 PDF 阅读与笔记插件</h1>

<p align="center">
  <strong>同时原生支持 <em>Google Antigravity</em>、<em>Claude Desktop</em> 与 <em>DeepSeek Harness (`dsh`)</em> —— 四色高亮、夜间护眼模式、框选公式提问、回答自动归档并实时同步至 Typora / Markdown。</strong>
</p>

<p align="center">
  <a href="https://m8ven.ai/mcp/aludel/antigravity-pdf-reader?s=readme"><img src="https://m8ven.ai/badge/mcp/aludel/antigravity-pdf-reader" alt="M8ven"></a>
  <a href="https://github.com/Aludel/antigravity-pdf-reader/releases/latest"><img src="https://img.shields.io/github/v/release/Aludel/antigravity-pdf-reader?style=flat-square&color=2563eb" alt="Release"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-0ea5e9?style=flat-square" alt="License: MIT"></a>
  <img src="https://img.shields.io/badge/Google-Antigravity-4285F4?style=flat-square" alt="Antigravity">
  <img src="https://img.shields.io/badge/Claude_Desktop-.mcpb-D97757?style=flat-square" alt="Claude Desktop">
  <img src="https://img.shields.io/badge/DeepSeek_Harness-dsh%20%2F%20Cordis-4F46E5?style=flat-square" alt="DeepSeek Harness">
  <img src="https://img.shields.io/badge/Typora-Live%20Sync-10b981?style=flat-square" alt="Typora Live Sync">
</p>

<p align="center">
  <a href="README.md">English</a> · <strong>简体中文</strong>
</p>

<p align="center">
  <img src="assets/demo.svg" width="100%" alt="PDF Reader 5 幕镜头追踪演示动画：划重点、夜间模式、框选提问、AI 解答与 Typora 实时同步">
</p>

---

## 🌐 一套代码，三大宿主原生适配

| 宿主平台 | 可视化阅读器体验 | MCP 与 Skill 集成方式 | 一键安装方式 |
| :--- | :--- | :--- | :--- |
| **Google Antigravity** | 右侧内嵌原生面板（`sidecar://pdf-reader/reader/`） | `plugin.json` + `mcp_config.json` + `SKILL.md` + `AGENTS.md` | `agy plugin install ...` 或解压 `pdf-reader-v1.1.0.zip` |
| **Claude Desktop** *(及 Claude Code)* | 调用 `pdf_open` 自动在本地拉起独立 `pdf.js` 阅读器（`http://127.0.0.1:18765`） | 原生 `.mcpb` 扩展包（`manifest.json`）+ `claude_desktop_config.json` + `~/.claude/skills` | 双击安装 `pdf-reader-v1.1.0.mcpb` 或运行 `bash bin/install.sh --target claude-desktop` |
| **DeepSeek Harness (`dsh`)** | 调用 `pdf_open` 自动在本地拉起独立 `pdf.js` 阅读器（`http://127.0.0.1:18765`） | Cordis 插件入口（`package.json`）+ `@deepseek-ai/dsh-mcp-client`（`cordis.patch.yml`）+ `.agents/skills` | `bash bin/install.sh --target deepseek-harness` |

---

## ✨ 核心亮点

- **沉浸式 `pdf.js` 5.4 阅读器 + 夜间护眼模式（`Dark Pages`）**：顶栏随向下滚动自动收起、移至顶部唤出；支持上百 MB 教材按需分块加载、一键开启 **Dark Pages** 夜间模式、独立记忆每本书缩放比例与上次阅读页码。
- **四色语义高亮与页面笔记**：支持 🟨 **Key Point（重点）**、🟥 **Hard（难点）**、🟩 **Concept（概念）**、🟦 **Question（疑问）** 四色标记与批注；按 `H` 开启**荧光笔模式**拖选即高亮，支持 `⌘Z` / `⌘⇧Z` 撤销重做。
- **框选公式提问 + 跨宿主回答归档闭环**：
  - 选中文字或点 **Capture → Crop** 框选复杂公式与图表提问。
  - **在 Antigravity 中**：问题直接发入左侧对话，回答完毕后自动写回阅读器 **Q&A** 面板。
  - **在 Claude Desktop 与 DeepSeek Harness 中**：问题与截图自动排入 `pdf_current().pending_qa` 并复制到剪贴板（`⌘V` 粘贴即可提问，也可直接说「回答我在阅读器里提的问题」）；智能体调用 `pdf_save_answer` 后，答案立即同步回阅读器 **Q&A** 面板与 Markdown 笔记！
- **实时同步 Markdown 与一键连接 Typora**：所有高亮、批注、页面笔记和问答按页实时同步至 `~/Documents/PDF Notes/<文件名>.md`，保留顶部 `My Notes` 手写总结区，随时点击 **Open Notes in Typora** 在 Typora 中打开。
- **11 个配套 MCP 工具（`pdf_reader_mcp`）**：涵盖当前页与选区感知、打开文档、按页读原文、全文搜索、目录提取、高分辨率页面渲染（`pdf_page_image`）、画高亮改笔记、跨宿主归档回答（`pdf_save_answer`）与导出 Typora。

---

## 🚀 安装指南

### 通用前置依赖

- **Node.js** >= 18（零第三方 npm 依赖，无需 `npm install`）
- **Python 3**，安装 `mcp` 与 `pymupdf`（启动器会自动探测 conda、Homebrew、系统 Python 或 `uv`）：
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

1. 在 [Releases](https://github.com/Aludel/antigravity-pdf-reader/releases/latest) 下载 **`pdf-reader-v1.1.0.mcpb`**。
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
# 或下载 Release 中的 pdf-reader-v1.1.0.zip 解压至 ~/.gemini/config/plugins/
```

---

## 🔒 隐私与开源许可

- **纯本地零外传隐私承诺**：所有 PDF 解析、页面渲染、高亮批注与问答归档均 100% 在本机完成，零遥测、零外部网络请求，详见 [PRIVACY.md](PRIVACY.md) 与 [SECURITY.md](SECURITY.md)。
- **开源许可**：插件自身代码采用 [MIT License](LICENSE) 开源；内置的 `pdf.js`（`5.4.624`）保持其原有的 Apache-2.0 许可，详见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) 与 [CHANGELOG.md](CHANGELOG.md)。
