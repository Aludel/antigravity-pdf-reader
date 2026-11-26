<p align="center">
  <img src="assets/logo.svg" width="92" alt="PDF Reader logo">
</p>

<h1 align="center">PDF Reader for Antigravity</h1>

<p align="center">
  <strong>Read local PDFs side-by-side with Antigravity — highlight, crop equations, ask questions, and sync everything live to Markdown.</strong>
</p>

<p align="center">
  <a href="https://github.com/Aludel/antigravity-pdf-reader/releases/latest"><img src="https://img.shields.io/github/v/release/Aludel/antigravity-pdf-reader?style=flat-square&color=2563eb" alt="Release"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-0ea5e9?style=flat-square" alt="License: MIT"></a>
  <img src="https://img.shields.io/badge/Antigravity-Plugin-6366f1?style=flat-square" alt="Antigravity Plugin">
  <img src="https://img.shields.io/badge/MCP%20%2B%20Sidecar-pdf.js%205.4-10b981?style=flat-square" alt="MCP + Sidecar">
</p>

<p align="center">
  <strong>English</strong> · <a href="README.zh-CN.md">简体中文</a>
</p>

<p align="center">
  <img src="assets/demo.svg" width="100%" alt="Antigravity PDF Reader interactive workflow demo">
</p>

---

## ✨ Highlights

- **Immersive Right-Hand Reader (`pdf.js` 5.4)**: Smooth continuous reading with an auto-hiding frosted top bar, smart range-streaming for multi-hundred-MB textbooks, dark page mode, per-book zoom memory, and automatic resume at your last-read page.
- **4-Color Semantic Highlighter & Page Notes**: Tag passages as 🟨 **Key Point**, 🟥 **Hard**, 🟩 **Concept**, or 🟦 **Question**, attach inline comments, or press `H` for **Highlighter Pen Mode** (drag-select to highlight immediately, with full `⌘Z` / `⌘⇧Z` undo & redo).
- **One-Click Ask, Explain, Translate & Region Crop**: Select any passage or drag a **Crop** box around dense equations, figures, or tables to ask Antigravity in your active chat. Once Antigravity finishes replying, its answer is **automatically archived** back into that PDF's **Q&A** tab.
- **Real-Time Markdown Sync (Typora / Obsidian Ready)**: Every highlight, comment, page note, and Q&A pair syncs atomically into `~/Documents/PDF Notes/<Title>.md`, grouped by page while preserving your own handwritten summary block.
- **10-Tool MCP Server (`pdf_reader_mcp`)**: Gives Antigravity live awareness of which PDF, page, and text selection you are looking at — plus tools to search, read pages, render high-DPI page screenshots, and draw highlights directly onto your PDF.

---

## 🚀 Installation

### Prerequisites

- **Antigravity** (App or IDE)
- **Node.js** (runs the right-hand reader sidecar — zero `npm install` needed, no external npm dependencies)
- **Python 3** with `mcp` and `pymupdf`:
  ```bash
  pip install -r requirements.txt
  ```
  *(Falls back to `pypdf` if `pymupdf` is unavailable, though `pdf_page_image` rendering requires `pymupdf`.)*

### Option 1: Install via `agy` CLI

```bash
agy plugin install https://github.com/Aludel/antigravity-pdf-reader
```

### Option 2: Download Release `.zip`

1. Download `pdf-reader-v1.0.0.zip` from [Releases](https://github.com/Aludel/antigravity-pdf-reader/releases/latest).
2. Extract it into `~/.gemini/config/plugins/` so `plugin.json` sits at `~/.gemini/config/plugins/pdf-reader/plugin.json`:
   ```bash
   mkdir -p ~/.gemini/config/plugins
   unzip pdf-reader-v1.0.0.zip -d ~/.gemini/config/plugins/
   ```
3. Confirm **PDF Reader** is enabled under **Customizations** in Antigravity.

### Option 3: Clone directly

```bash
git clone https://github.com/Aludel/antigravity-pdf-reader ~/.gemini/config/plugins/pdf-reader
```

---

## ⌨️ Reading, Annotating & Asking

### Opening a PDF

- Click **Open PDF** in the top-left corner of the pane, or **drag & drop** any `.pdf` onto the pane.
- Click any `.pdf` file link inside an Antigravity conversation.
- Ask in chat: *"Open `~/Downloads/paper.pdf` with PDF Reader"* — Antigravity returns a one-click `sidecar://` pill that opens the file at the target page.

### Controls & Shortcuts

| Action | Shortcut / Gesture |
| :--- | :--- |
| Previous / Next page, Jump to page | Scroll, `←` / `→`, or type a page number in the top bar and press `Enter` |
| Zoom & Fit mode | `⌘+` / `⌘-`, trackpad pinch, `⌘0` or click **Width / Page** (saved per document) |
| Find in document | `⌘F` (`Enter` next match, `Shift+Enter` previous, `Esc` close) |
| Table of Contents / Notes / Q&A | Top-right `☰` drawer |
| Highlight selected text | Select text → click 🟨 **Key Point**, 🟥 **Hard**, 🟩 **Concept**, or 🟦 **Question** |
| Highlighter Pen Mode | Click the pen icon or press `H` (drag-select highlights immediately; `Esc` or `⌘E` exits) |
| Edit / Recolor / Delete / Follow up | Click any existing highlight on the page to open its popover |
| Add a page note | Press `N`, or click **＋ Page Note** inside the Notes drawer |
| Undo / Redo annotations | `⌘Z` / `⌘⇧Z` |
| Ask / Explain / Translate selection | Select text → **Ask**, **Explain**, or **Translate** |
| Ask with viewport or cropped screenshot | Press `/` (or click the bottom-right `?` button) → **Capture** (or **Crop** to drag a box) → `Enter` |
| Pin top bar / Dark pages / Open in Typora | Top-right `⋯` menu |

---

## 📝 Where Your Notes Live

By default, notes are stored in `~/Documents/PDF Notes/`:

- `~/Documents/PDF Notes/<PDF Name>.md` — One clean Markdown file per PDF, grouped by page with highlights, inline comments, page notes, and synced Q&A answers. Anything you write between `<!-- My Notes:start ... -->` and `<!-- My Notes:end -->` at the top is preserved untouched across syncs.
- `~/Documents/PDF Notes/Imported PDFs/` — Copies of PDFs opened via drag-and-drop (PDFs opened by file picker or path are read in place without copying).
- `~/Documents/PDF Notes/.pdfnotes/` — Internal library index, JSON annotations, and Q&A region captures (managed atomically by the sidecar and MCP server; do not edit manually).

**Customizing paths & Python:**
- Set `PDF_READER_NOTES_DIR` in both `sidecars/reader/sidecar.json` and `mcp_config.json` to relocate the notes folder.
- Set `PDF_READER_PYTHON` in `mcp_config.json` to pin a specific Python interpreter.

---

## 🛠️ MCP Tools (`pdf_reader_mcp`)

| Tool | Description |
| :--- | :--- |
| `pdf_current` | Returns the active PDF, current/visible pages, active text selection, and recent library items |
| `pdf_open` | Registers and opens a local PDF in the reader pane at a specific page |
| `pdf_read` | Extracts text for a page spec (`"3"`, `"3-5"`, `"1,4,7-9"`, `"current"`, `"all"`) |
| `pdf_search` | Whitespace- and hyphen-tolerant full-text search with context snippets |
| `pdf_outline` | Reads PDF metadata and built-in bookmark hierarchy |
| `pdf_page_image` | Renders any page to PNG for equations, figures, tables, or scanned PDFs |
| `pdf_notes` | Lists highlights, comments, page notes, and Q&A items (filterable by page or kind) |
| `pdf_add_note` | Adds a page note or draws a colored highlight directly onto the PDF |
| `pdf_edit_note` | Updates a note's comment/color or deletes it |
| `pdf_export_notes` | Syncs the Markdown note file and opens it in Typora or Finder |

---

## 📂 Repository Layout

```text
plugin.json               Plugin manifest
mcp_config.json           MCP server entry (pdf_reader_mcp)
bin/run-mcp-server.sh     Auto-discovers Python 3 with mcp + pymupdf/pypdf
server/mcp_server.py      FastMCP server & shared atomic Markdown store
sidecars/reader/          Right-hand reader sidecar (Node HTTP + vendored pdf.js 5.4.624)
skills/pdf-reader/        Agent skill instructions (SKILL.md)
rules/AGENTS.md           Always-on rule for handling <PDF_READER_REQUEST> prompts
assets/                   Plugin logo (logo.svg) & animated showcase (demo.svg)
```

---

## 🔧 Troubleshooting

- **Blank reader pane**: Confirm **PDF Reader** is enabled under **Customizations** in Antigravity. Sidecars reload automatically when plugin files change.
- **Q&A stays on "Waiting for Antigravity…"**: Answers sync within ~3 seconds after the agent finishes its turn. If a turn was interrupted, starting the next turn finalizes any partial response.
- **Password-protected PDFs**: The reader prompts for the password to display encrypted PDFs, while MCP text-extraction tools require an unlocked copy.

---

## 📄 License

Plugin source code is licensed under the [MIT License](LICENSE). Vendored `pdf.js` (`5.4.624`) remains under its original Apache-2.0 license — see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) and [CHANGELOG.md](CHANGELOG.md).
