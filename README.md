<p align="center">
  <img src="assets/logo.svg" width="92" alt="PDF Reader logo">
</p>

<h1 align="center">PDF Reader — Universal Agent Plugin</h1>

<p align="center">
  <strong>Local <code>pdf.js</code> context canvas &amp; 18-tool MCP server for <em>Antigravity</em>, <em>Claude Desktop</em>, and <em>DeepSeek Harness</em> — 1-step area crop, dual-column clean read, BM25 search, native PDF annotations, macOS Vision OCR, and Markdown drafts for Typora.</strong>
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
  <strong>English</strong> · <a href="README.zh-CN.md">简体中文</a>
</p>

<p align="center">
  <img src="assets/demo.svg" width="100%" alt="PDF Reader interactive workflow demo: Highlight, Night Mode, Area Crop, and Typora Markdown drafts">
</p>

---

## 🌐 Reader integrations

| Host | Visual Reader Experience | MCP & Skill Integration | One-Step Install |
| :--- | :--- | :--- | :--- |
| **Google Antigravity** | Docked right-hand sidecar pane (`sidecar://pdf-reader/reader/`) with 96px bottom safe area | `plugin.json` + `mcp_config.json` + `SKILL.md` + `AGENTS.md` | `agy plugin install ...` or unzip `pdf-reader-v2.0.0.zip` |
| **Claude Desktop** *(+ Claude Code)* | Local standalone `pdf.js` web reader (`http://127.0.0.1:18765`, auto-launched on `pdf_open`) | One-click `.mcpb` bundle (`manifest.json`) + `claude_desktop_config.json` + `~/.claude/skills` | Double-click `pdf-reader-v2.0.0.mcpb` or `bash bin/install.sh --target claude-desktop` |
| **DeepSeek Harness (`dsh`)** | Local standalone `pdf.js` web reader (`http://127.0.0.1:18765`, auto-launched on `pdf_open`) | Cordis plugin (`package.json`) + `@deepseek-ai/dsh-mcp-client` (`cordis.patch.yml`) + `.agents/skills` | `bash bin/install.sh --target deepseek-harness` |
| **ChatGPT** | Local reader with selected images and text | Private Secure MCP Tunnel · annotation writeback and graph review | [Setup](integrations/chatgpt/README.md) |

---

> **Release and source versions**
> The v2.0.0 downloads include 14 MCP tools and predate the multi-capture tray, host annotation tasks, SQLite migration, offline math and split notes. The development source described below has 18 tools. Install the reader and MCP server from the same revision.

[Development status](docs/PROGRESS.md) · [Knowledge map guide](docs/knowledge-map.md) (Chinese) · [Per-PDF book project guide](docs/book-project.md) (Chinese)

## ✨ Key Features

- **Pure Context Supply Mode (No Conflicting Second Chat Box)**:
  - Keep using your host's native chat box (`Ask anything`, Claude Desktop, or `dsh`) with full model switching, voice, `/` commands, `@` file mentions, and streaming stop — zero duplicate chat input covering the viewer, with a 96px bottom safe area so the last page stays unobstructed.
  - Select text or crop a figure with `Option`/`Alt` + drag (or press `A`). Choose where the answer goes: beside the selection as an annotation, or in the host chat.
- **1-Step Area Marquee & 4-Color Semantic Annotations**:
  - Highlight text as 🟨 **Key Point**, 🟥 **Hard**, 🟩 **Concept**, or 🟦 **Question** with instant inline follow-up commenting, or press `H` for **Highlighter Pen Mode** (`⌘Z` / `⌘⇧Z` undo & redo).
  - Hold `Option`/`Alt` + drag (or press `A`) on equations, figures, tables, or scanned pages to save 4-color **area capture notes** (`kind: "area"`), pin as ask context, or copy the high-res crop.
- **Academic Reading UX**:
  - **Back / Forward Jump History (`⌘[` / `⌘]`)**, **Internal Link Hover Peek** (hover citations/equations for 350ms to preview the target slice), **Book Page Offset** (map printed textbook page 1 to any PDF physical page), **90° Page Rotation**, **Agent Spotlight** (`pdf_navigate` scrolls and pulses the explained passage), **Night Mode (`Dark Pages`)**, responsive side-by-side drawer on wide panes, and automatic English / Chinese UI.
- **Dual-Column Clean Read, BM25 Multi-Doc Search & macOS Vision OCR**:
  - `pdf_read` reorders two-column academic layouts and strips repeating headers/footers; `pdf_search` ranks hits with pure-Python BM25 + exact-phrase boost + TOC section paths across the current PDF or all registered PDFs (`scope="all"`).
  - `pdf_crop_image` zooms into dense equations/subfigures at up to 280+ DPI in memory; `pdf_ocr` runs local Apple Vision OCR on scanned pages on macOS and caches results locally for `pdf_read` and `pdf_search`. Both use cached OCR even on scans with a selectable header or page number. Search ranks each page once.
- **Knowledge map**. Open **More → Knowledge map** to add a concept, method, author’s thesis or external supplement. Attach a page or the first checked area from the tray. Choose Learn, Review, Link or Edit first, then click a card. For a link, pick a relationship line first, then choose the starting and ending cards and confirm. Prerequisite and application links are directional; related and contrast links are not. Only prerequisites order the route. Stars show all connections, fill halfway after study and fully after review, then brighten on recorded mentions. Progress is local to each PDF edition.
  - [AI self-check](docs/knowledge-mastery.md) and [AI link suggestions](docs/knowledge-links.md) are independently opt-in per book. The reader shows the destination and what it will send. Reading a page or seeing an AI answer does not count as mastery.
  - Use two fingers on the trackpad to pan the map. Use the − and + buttons to zoom. Drag the detail panel handle vertically to adjust its height.
- **Initialize PDF and Find in book**. Open **More → Initialize PDF**. Select the whole book, a bookmark interval or a page range. Keep reading while indexing in the same window. Resume explicitly after reload. Review or skip suggestions, restore skipped items, and pin verified sources from name and alias matches. When you run **Find in book** again, check the flagged excerpts and OCR regions against the original page. Use **Neighbors** to explore prerequisites and related cards. On macOS, run local OCR on individual pages without text.
  - In **Initialize PDF → Generate a map with AI**, confirm the current agent or copy the task to an MCP chat. Direct AI remains optional. Both paths process indexed text and cached OCR in batches, save progress and stage proposals for review. [Workflow](docs/knowledge-map.md).
- **Two ways to ask**. Select text or crop a figure, then choose one:
  1. **Ask & annotate**. Review the selection, enter a question and confirm. The answer is saved beside that selection in the reader without changing the source PDF. If the reader can send to the current chat it offers that destination. Otherwise, choose **Copy annotation instructions** and paste into a chat with PDF Reader MCP. During a queued task, **Copy instructions** retrieves the same reference. A configured direct provider is an optional choice in this dialog, with the recipient, model and possible charges shown before submitting.
  2. **Add to chat**. Collect text and up to eight selected crops across pages. Enter a question and review the selected count and destination. **Send to chat** shares a frozen question with the current chat. **Copy question** is offered when the reader cannot send directly. Answers stay in the chat, even if the collection has just one item. The reader does not create a note or place image thumbnails in an unsent composer.
  - Keep references private. With the reference and PDF Reader MCP access, a connected chat can retrieve selected material for up to 24 hours. Only an annotation task can save a response. Adding materials alone does not share the tray with the agent. Older live auto-annotation consent is retired, never restored or renewed. See the [two-flow design](docs/question-flows.md).
  - The annotation icon pulses only during generation, after the host signals `begin_generation` or a direct provider starts. Queued tasks show status without pulsing. Optional `PDF_READER_HOST_AGENT` names for standalone launches include `claude`, `deepseek`, `openai`, `gemini` and `antigravity`.
- **Native PDF Annotations and Markdown Drafts**:
  - `pdf_notes` reads both plugin notes and native PDF `/Annot` highlights/comments (created in Preview, iPad, or Zotero).
  - Save notes manually or through `pdf_add_note`. The first save creates `~/Documents/PDF Notes/<Title>.md` if needed. For existing files, changes go to a single working draft per book. The proposal includes the `My Notes` section and legacy `qa` notes.
  - In the split notes pane, choose **Review merge**. Compare the original with the proposal and keep any external edits you need. Changes in this dialog are temporary. If the original changed since you opened it, **Copy proposal** refreshes the original and pauses so you can review it again. Copy the result into the original file in Typora, save it, then choose **Verify saved file**. The reader checks the file contents, markers and draft version before clearing the draft.
  - The reader ignores older auto-sync settings and keeps the original even after you delete the last annotation. If the filesystem lacks hard links, save the first draft manually at the displayed path. Reading changes stay in the local notes library. The source PDF stays unchanged.
  - **Export one PDF (development source)**. In **More → Export Annotated PDF**, select AI items, highlighter strokes, area boxes and comments, page notes, and book notes. The default **Study copy** includes all five and a printable summary with links to the source pages. Choose **With knowledge cards** for all seven options or **Customize** to select individual items. Book notes use the saved draft when available and appear as both an appendix and an embedded Markdown file. Original annotations and attachments remain. For MCP, use `pdf_export_notes(format="annotated_pdf", include_book_notes=True, include_summary=True, include_knowledge=True)`. See the [export guide in Chinese](docs/pdf-export.md).
- **Per-PDF Book Project & Cross-Session Memory (`~/Documents/PDF Notes/Books/<book>/`)**:
  - Importing or opening any PDF automatically initializes a dedicated workspace folder containing a deterministic `AGENTS.md` (bound to `doc_id`, never embedding raw PDF text and never overwriting user edits), an auto-refreshed read-only `STATUS.md` mirroring live page/annotation/knowledge-map mastery state, `BOOK_BRIEF.md`, append-only `STUDY_LOG.md`, and `sessions/`. Open the folder directly as an Antigravity Workspace or read/append from any session via `pdf_current()["book_project"]`, `pdf_memory_read`, and `pdf_memory_write`. See [book project guide](docs/book-project.md).
- **18-Tool MCP Server (`pdf_reader_mcp`) & Single Python Storage Kernel**:
  - One zero-dependency Python stdlib storage kernel (`server/pdf_store.py` + `server/pdf_project.py`) shared by both the MCP server and the thin Node gateway (`sidecars/reader/main.mjs`), with strict read-only / non-destructive AST safety guarantees.

---

## 🚀 Installation

### Before switching development builds

Close the reader and all MCP processes, then back up your entire notes directory, including the hidden `.pdfnotes` folder. Check `TARGET_SCHEMA_VERSION` in [`server/pdf_db.py`](server/pdf_db.py). A build targeting 3.3 cannot upgrade to or open a 3.4 database.

This documentation change does not implement edition-specific filtering or a combined direct-AI image limit. Until the corresponding runtime changes ship, do not rely on this build to hide stale tray entries or exclude all annotations from another edition on export. Reselect legacy captures from the current PDF before sharing. Follow [edition safety (#43)](https://github.com/Aludel/antigravity-pdf-reader/pull/43) and [transfer limits (#44)](https://github.com/Aludel/antigravity-pdf-reader/pull/44) for implementation details.

### Prerequisites (All Hosts)

- **Node.js** >= 18 (zero `npm install` needed — uses built-in Node APIs only)
- **Python 3.10+** with `mcp` and `pymupdf` (or `uv` installed — the launcher auto-detects conda, Homebrew, system Python, or `uv run`):
  ```bash
  pip install -r requirements.txt
  ```

---

### Quick Install (Any or All Hosts)

Clone the repository anywhere and run the unified installer (automatically backs up existing configs before merging):

```bash
git clone https://github.com/Aludel/antigravity-pdf-reader
cd antigravity-pdf-reader
pip install -r requirements.txt

# Install for all three hosts at once:
bash bin/install.sh --target all

# Or target a single host:
bash bin/install.sh --target antigravity
bash bin/install.sh --target claude-desktop
bash bin/install.sh --target deepseek-harness
```

---

### Host-Specific Setup Details

#### 1. Claude Desktop (One-Click `.mcpb` Extension)

1. Download **`pdf-reader-v2.0.0.mcpb`** from [Releases](https://github.com/Aludel/antigravity-pdf-reader/releases/latest).
2. Double-click `pdf-reader-v2.0.0.mcpb` — or open **Claude Desktop → Settings → Extensions → Advanced settings → Install Extension…** and select the `.mcpb` file.
3. Ask Claude: *"Open `~/Downloads/paper.pdf` on page 4 with PDF Reader"* — your browser opens the interactive reader side-by-side with Claude Desktop!

*(Manual `claude_desktop_config.json` template is also provided in [`integrations/claude-desktop/claude_desktop_config.example.json`](integrations/claude-desktop/claude_desktop_config.example.json).)*

#### 2. DeepSeek Harness (`dsh`)

`bash bin/install.sh --target deepseek-harness` sets up everything automatically:
- Copies `SKILL.md` into `~/.dsh/skills/pdf-reader/SKILL.md` and `~/.agents/skills/pdf-reader/SKILL.md` (and `.agents/skills/pdf-reader/SKILL.md` is bundled in-repo for workspace auto-discovery).
- Registers `pdf_reader_mcp` via `@deepseek-ai/dsh-mcp-client` in `~/.dsh/cordis.patch.yml` (exposing `mcp__pdf_reader_mcp__pdf_open`, `mcp__pdf_reader_mcp__pdf_current`, etc.) and writes `~/.dsh/mcp.json`.
- Also exports a native Cordis plugin entry (`integrations/deepseek-harness/index.mjs` via root `package.json`). See [`integrations/deepseek-harness/cordis.patch.yml`](integrations/deepseek-harness/cordis.patch.yml) for manual profile patching (`~/.dsh/profiles/web/cordis.patch.yml`).

#### 3. Google Antigravity

```bash
# Option A: agy CLI
agy plugin install https://github.com/Aludel/antigravity-pdf-reader

# Option B: Release zip
mkdir -p ~/.gemini/config/plugins
unzip pdf-reader-v2.0.0.zip -d ~/.gemini/config/plugins/
```

---

## ⌨️ Controls & Shortcuts

| Action | Shortcut / Gesture |
| :--- | :--- |
| Previous / Next page, Jump to page | Scroll, `←` / `→`, or type a page number in the top bar and press `Enter` |
| Back / Forward jump history | `⌘[` / `⌘]` or click `↩` / `↪` in the top bar |
| Preview internal citation / link | Hover an internal link for `350ms` to open the hover peek card; click preview to jump |
| Book page offset | Click the page suffix in the top bar to set "Current PDF page = Book page 1" |
| Zoom, Fit mode & Rotate | `⌘+` / `⌘-`, pinch, `⌘0` or **Width / Page**, and `↻` to rotate 90° |
| Night Mode (`Dark Pages`) | Top-right `⋯` → **Dark Pages** |
| Highlight selected text | Select text → click 🟨 **Key Point**, 🟥 **Hard**, 🟩 **Concept**, or 🟦 **Question** (follow-up bar lets you add a comment or undo immediately) |
| Highlighter Pen Mode | Click the pen icon or press `H` (drag-select highlights immediately; `Esc` exits) |
| 1-step Area Crop / Area Note | Press `A` or hold `Option`/`Alt` + drag anywhere → save as a four-color area note or copy the image |
| Ask about a selection | Select text or crop a figure, then **Ask & annotate** or **Add to chat** |
| Add a page note | Press `N`, or click **＋ Page Note** inside the `☰` Notes drawer |
| Undo / Redo annotations | `⌘Z` / `⌘⇧Z` |
| Open notes in Typora / Export PDF | `☰` drawer or `⋯` → **Open Notes in Typora** / **Export Annotated PDF** |

---

## 🛠️ MCP Tools (`pdf_reader_mcp` — 18 Tools)

| Tool | Safety Hints (`RO` / `Destructive`) | Description |
| :--- | :--- | :--- |
| `pdf_current` | Read-Only | Inspect the current PDF, page and live text selection, or pass an explicit `task_id` or `handoff_id` to read a confirmed snapshot with any selected PNGs |
| `pdf_open` | Write (Non-destructive) | Opens a local PDF in Antigravity's sidecar pane or launches the standalone `pdf.js` web reader (supports `use_book_page`) |
| `pdf_navigate` | Write (Non-destructive) | Smoothly scrolls the open reader to a page, quote, or `bbox` and flashes a temporary spotlight without adding a permanent note |
| `pdf_set_page_offset` | Write (Non-destructive) | Sets which physical PDF page corresponds to printed book page 1 (`pdf_offset = pdf_page_for_book_page_1 - 1`) |
| `pdf_read` | Read-Only | Dual-column-reordered, header/footer-denoised text extraction (`"3"`, `"3-5"`, `"current"`, `"all"`; supports `use_book_pages` and cached OCR) |
| `pdf_search` | Read-Only | Pure read-only BM25 + exact-phrase search with TOC `section` paths across the current PDF or all registered PDFs (`scope="all"`) |
| `pdf_outline` | Read-Only | Reads PDF metadata, `pdf_offset`, embedded `page_labels` summary, and built-in table of contents |
| `pdf_page_image` | Read-Only | Renders any page in memory to PNG (returned as an MCP `Image`) for page-wide figures, tables, or scans |
| `pdf_crop_image` | Read-Only | Renders a normalized `[x, y, w, h]` region in memory at high DPI (up to 2400px) for dense equations or subfigures |
| `pdf_ocr` | Write (Non-destructive) | Local macOS Vision OCR on up to 20 scanned pages per call; caches recognized text and word boxes in `.pdfnotes/cache/` |
| `pdf_notes` | Read-Only | Lists plugin highlights, area captures, page notes, legacy Q&A items, and native PDF `/Annot` annotations (`include_native=True`) |
| `pdf_add_note` | Write (Append) | Appends a text highlight (`quote`), high-res area capture note (`bbox`), or page note (`comment`) and reports pending Markdown drafts |
| `pdf_edit_note` | Destructive | Updates a plugin note's comment/color or permanently deletes it (read-only native `pdf_*` annotations cannot be deleted) |
| `pdf_export_notes` | Destructive (Overwrite) | Exports the working draft when `markdown_pending` is true (`original_path` identifies the original), opens the original or a new custom export in Typora/Finder, or exports a separate annotated PDF copy (never overwrites source PDF) |
| `pdf_graph_batch` | Write (staged) | Use a user-authorized book token to read indexed batches (range or whole book), enforce DAG & evidence rules, and stage concepts, supplements and relationships for review. |
| `pdf_knowledge_read` | Read-Only | Inspect a PDF's saved knowledge map (concepts, supplements, mastery stages, connections, isolated nodes, and pinned evidence) without mutating state. |
| `pdf_memory_read` | Read-Only | Inspect a PDF's persistent book-project memory (`BOOK_BRIEF.md`, `STUDY_LOG.md`, `sessions/`) and live plugin state summary without creating or modifying files. |
| `pdf_memory_write` | Write (Non-destructive) | Initialize a book project (`AGENTS.md`, `STATUS.md`, `BOOK_BRIEF.md`, `STUDY_LOG.md`, `sessions/`) or record cross-session study reflections without overwriting `AGENTS.md` or altering mastery progress. Interrupted writes can finish later. For a safe retry, reuse the original `idempotency_key` and identical content. |

---

## 📂 Repository Layout

```text
plugin.json                     Antigravity plugin manifest
manifest.json                   Claude Desktop .mcpb extension manifest
package.json                    DeepSeek Harness (dsh) / Cordis package manifest
.claude-plugin/plugin.json      Claude Code plugin manifest
.agents/skills/pdf-reader/      DeepSeek Harness workspace auto-discovered skill
mcp_config.json                 Antigravity MCP server config
bin/mcp-launcher.mjs            Cross-platform Python/uv auto-discovery stdio launcher
bin/run-mcp-server.sh           POSIX shell launcher & CLI tool runner
bin/install.sh                  Safe multi-host installer (--target antigravity|claude-desktop|deepseek-harness|all)
server/mcp_server.py            18-tool FastMCP server & standalone reader supervisor
server/pdf_store.py             Pure-stdlib single storage kernel, book page offset, Markdown sync & --stdio-worker RPC
server/pdf_project.py           Pure-stdlib per-book workspace (`AGENTS.md`, `STATUS.md`, `BOOK_BRIEF.md`, `STUDY_LOG.md`, `sessions/`)
server/pdf_layout.py            PyMuPDF dual-column reorder, header/footer denoise, BM25 search, bbox crop & native annotation reading
server/pdf_export.py            PDF copy, annotation filters and native annotations
server/pdf_appendix.py          Printable notes, annotation summary, knowledge cards, source links and Markdown attachment
server/pdf_index.py             Resumable per-edition text indexing and page checks
server/pdf_knowledge.py         Knowledge cards, relationships, evidence and candidate review
server/pdf_ocr_mac.py           Local macOS Vision.framework on-demand OCR & cache
sidecars/reader/                Dual-mode pdf.js context canvas (thin Node gateway + pure context supply UI)
integrations/                   Ready-to-use configs for Claude Desktop & DeepSeek Harness (cordis.patch.yml)
skills/pdf-reader/SKILL.md      Cross-host agent skill instructions (synced with .agents/skills/)
rules/AGENTS.md                 Always-on rule for live PDF context supply & prompt-injection safety
assets/                         Logo (logo.svg, icon.png) & showcase (demo.svg)
```

---

## 🔒 Privacy & License

- **Local reading and optional AI**. Parsing, OCR and offline KaTeX run locally. The MCP action queues a task for your host. With an API key configured, a separate direct button identifies the recipient and selected image count. Direct submission sends the document name, question and selected material to that service. Checking for updates contacts GitHub. See [privacy](PRIVACY.md) and [security](SECURITY.md).
- **License**: Plugin source code is licensed under the [MIT License](LICENSE). Vendored `pdf.js` (`5.4.624`) remains under its original Apache-2.0 license — see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) and [CHANGELOG.md](CHANGELOG.md).

<!-- mcp-name: io.github.Aludel/antigravity-pdf-reader -->
