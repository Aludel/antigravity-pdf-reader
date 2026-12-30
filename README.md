<p align="center">
  <img src="assets/logo.svg" width="92" alt="PDF Reader logo">
</p>

<h1 align="center">PDF Reader — Universal Agent Plugin</h1>

<p align="center">
  <strong>Local <code>pdf.js</code> reading workbench &amp; host Agent chat (19 tools in the full source server) for <em>Google Antigravity</em>, <em>Claude Desktop</em>, <em>DeepSeek Harness</em>, and <em>ChatGPT</em> — distraction-free reading, precise context supply, button-first knowledge maps, and durable local notes.</strong>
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
  <a href="docs/media/pdf-reader-demo-en.mp4"><img src="docs/media/pdf-reader-preview-en.webp" width="100%" alt="Live PDF Reader demo: ask beside selected text and connect knowledge cards in the star map"></a>
</p>

<p align="center">
  <a href="docs/media/pdf-reader-demo-en.mp4"><strong>Watch the full English demo (MP4)</strong></a> · <em>Waves in Motion</em> (the Doppler effect) · Real OpenAI GPT Agent using PDF Reader over MCP
</p>

---

## Why PDF Reader

Ask about a passage without leaving the page, or save an answer beside the source as an annotation. In a connected host, the conversation controls the model. In a standalone reader you can [enable Orca](docs/reader-conversation.md#standalone-orca) and save a default model or choose one directly in the pane.

**Optional Orca setup.** Set `PDF_READER_ORCA_WORKTREE` and list only [isolated Agents](SECURITY.md#orca-isolation) in `PDF_READER_ORCA_ISOLATED_AGENTS`. A worktree path alone leaves Orca off. These settings do not affect native host chat.

- **Chat where you read**: Select a passage and choose **Chat here** to open a compact pane beside it. Collapse it while reading and reopen it for replies. Your host’s native chat and model controls remain available.
- **Explicit, Auditable Context Sharing**: Selecting text or collecting crops in the tray stays strictly local until you confirm sending. Nothing is silently streamed to a model, and your original PDF file is never modified.
- **Built for Long-Form Technical & Academic Study**: Dual-column reordering, header/footer denoising, printed book page offsets, offline KaTeX math rendering, local macOS Vision OCR, per-book knowledge maps, and persistent book project workspaces turn reading into durable knowledge.
- **Local-First & Zero npm Dependencies**: The reader uses built-in Node.js APIs. Its Python worker shares the MCP server’s local storage layer and uses PyMuPDF for PDF operations.
- **Agent annotations**: Save an answer as a reader annotation anchored to the selected text or crop. Export a separate annotated copy to share it; the original PDF stays unchanged.
---

## Core Workflows

### 1. Precise Context Supply & Two-Flow Asking

Select text on any page—including scanned pages with cached macOS Vision OCR overlays—or crop equations, figures, and tables with `Option`/`Alt` + drag (or `A`). Multi-line selections compute accurate union bounding boxes, and high-DPI crops are automatically kept within the 12 MiB stored-image limit.

Choose where the answer belongs ([two-flow design](docs/question-flows.md)):

1. **Ask & Annotate** — Save the explanation right beside the passage or figure inside the reader without mutating the source PDF.
   - Review the selection, pick a quick-prompt chip or type your own question, and confirm.
   - Send directly to the active host chat when supported, or click **Copy annotation instructions** to paste the task reference into any MCP-connected chat (re-copyable while queued).
   - Only the connected agent generates the answer. Copying a reference does not send it; paste it into an agent chat with PDF Reader MCP access.
   - Answers render offline with full **KaTeX math** (inline `$...$`, display `$$...$$`, escaped currency, and bare LaTeX environments like `align` / `cases` / `matrix`) alongside Markdown tables (horizontally scrollable), blockquotes, fenced code blocks, and preserved ordered lists. Long notes collapse cleanly and expand on click.
   - The annotation indicator pulses only once the agent reports that it has started generating.
2. **Add to Chat (`+ Add to chat`)** — Collect text snippets and up to **8 crops across multiple pages** in the capture tray, write one question, review the item count and destination, and **Send to chat** (or **Copy question**).
   - Answers stay in the chat thread—even for a single item—without creating side notes or injecting image thumbnails into an unsent composer.
   - Keep task/handoff references private: anyone with the reference and PDF Reader MCP access can retrieve the frozen snapshot for up to 24 hours. Only an annotation task can save a reader annotation.
   - **Chat over the PDF**: select text and choose **Chat here** to ask beside the passage, or open **Chat** in the lower-right corner for a question without an excerpt. Review or remove the attached selection before sending. Optionally add the current page’s text layer (up to 4,000 characters) and review the exact excerpt first. No automatic OCR, page image, previous transcript, or note is attached.
   - **Set a default** in **Settings** → **AI questions · Default model** → **Choose model**. Check the Agent, model, account source and available effort, then choose **Save as default**. The choice applies to this notes library and workspace. Saving sends no question. Click the model in the pane to make a temporary choice or use **Restore default**.
   - **Ask via Orca.** Check the destination, draft and optional excerpt before sending. A shortcut only fills in the draft. You can collapse the pane while waiting. The Agent icon stays visible over the page. Replies appear beside the passage. Each question opens a dedicated chat. Use **Quote last reply** to include a previous answer explicitly. The CLI passes question text in local process arguments. The provider may retain messages and charge for the request. A misconfigured Agent could use tools or access files. Keep sensitive text out of this route.
   - **MCP replies** work with any Agent that has the reply tool. Use a private conversation whose MCP server shares this reader’s local notes library. A host with an active conversation ID and `sendMessage` supports direct handoff. You can also copy the instruction into the **same** MCP-connected conversation. Anyone with the instruction and MCP access can submit one answer within 15 minutes via `pdf_chat_reply`. The [private ChatGPT connector](integrations/chatgpt/README.md) requires `--enable-chat-reply` for in-page answers. Without the tool, read replies in the host chat. The reply window closes after 90 seconds without a live connection. **Stop waiting** cannot recall a sent message.
   - The [pane](docs/reader-conversation.md) shows the most recent 20 turns in memory only. Reloading or switching PDF edition or connected conversation clears this local view, not the host’s own chat. The tray still sends collected materials to the native chat.

### 2. Focused Reading, 4-Color Annotations, Split Writing & Complete Export

- **4-Color Semantic Highlights & Area Notes**: Mark text as 🟨 **Key Point**, 🟥 **Hard**, 🟩 **Concept**, or 🟦 **Question** with instant follow-up commenting, or press `H` for **Highlighter Pen Mode** (`⌘Z` / `⌘⇧Z` undo & redo). Press `A` or hold `Option`/`Alt` + drag to save 4-color **area capture notes** or copy high-res PNG crops; an active top-bar pill lets you exit pen or area mode anytime.
- **Academic Reading Ergonomics**: Jump history (`⌘[` / `⌘]`), **350ms internal link & citation hover peek** (rotation-aware), **Book Page Offset** (map printed textbook page 1 to any physical PDF page), 90° page rotation, **Night Mode (`Dark Pages`)**, **Agent Spotlight** (`pdf_navigate` scrolls to and pulses the passage being discussed), automatic English / Chinese UI, and read-only viewing/pinning of native PDF `/Annot` highlights created in Preview, iPad, or Zotero.
- **Split-Screen Notes & Safe Typora Merge**: Press `N` (or click the Notes button) to write alongside the PDF with live Overview capture thumbnails and automatic book-page tab sync. Existing Markdown files in `~/Documents/PDF Notes/` are never silently overwritten; edits stage into a single working draft per book with a **3-step guided merge** in **Review merge**:
  1. Compare your original file with the staged proposal and keep any external edits.
  2. Copy the merged result and save it in Typora (if the file changed externally, copy refreshes and pauses for re-check).
  3. Click **Verify saved file** — the reader verifies contents, markers, and draft version before clearing the draft.
- **Single-File Annotated PDF & Custom Markdown Export**:
  - **More → Export Annotated PDF** creates a separate review copy (never touching the source PDF) while preserving original PDF annotations and attachments. Choose **Study copy**, **With knowledge cards**, or **Customize** (with local item counts across on-page marks and appendices: AI notes, highlighter strokes, area boxes/comments, page notes, book notes + embedded Markdown attachment, clickable printable summary, and knowledge cards). See [export guide](docs/pdf-export.md) (Chinese).
  - Custom-path Markdown export (`pdf_export_notes(..., output_path=...)`) automatically rewrites relative image paths so capture thumbnails stay intact wherever you export.

### 3. Button-First Knowledge Map & 3-Step PDF Initialization

Press `K` (or click the Map button) to open the per-edition knowledge workbench ([guide](docs/knowledge-map.md)):

- **Direct View Switch & Compact Top Bar**: Switch instantly between **Star Map** (all relationships) and **Route** (prerequisite-ordered learning path), filter isolated nodes, search inline (`⌘F`), pan with two fingers, and dock or resize the panel.
- **Edit, review, and draw links**: Click a star to edit its card in the same centered window used for new cards. Mark it learned or reviewed, step back a stage, jump to its PDF page (`p.X`), or use `⋯` for **Find evidence in book**, **Show neighbors**, opt-in **Agent self-check**, or deletion. To draw a link, click **Link**, choose a line style, then click the start and end stars. The second click saves; **Undo link** reverses it. Reading a page or viewing an Agent answer never advances mastery.
- **3-Step Guided PDF Initialization** (`More → Initialize PDF` or **Initialize** inside the map):
  1. **Local Index & Scan Check**: Index the whole book, a bookmark interval, or a custom page range (with quick ranges when no outline exists). Indexing is resumable and reports scanned/low-text pages and indexed ranges.
  2. **Local macOS Vision OCR**: When scanned pages are detected, inspect flagged pages and run single-page or throttled, pausable **serial batch OCR** locally on macOS.
  3. **Map generation & candidate review**: Authorize your host MCP Agent to work on the latest range or all indexed pages with live progress, cycle-free prerequisite checking, batch select controls (`Select All` / `None` / `Concepts`), and clickable `p.X` source-page jumps for every proposed item—alongside local rule candidates that open the same **`+ New card`** editor.
- **Optional Agent assistance**: Enable [self-checks](docs/knowledge-mastery.md) per book or ask for [link suggestions](docs/knowledge-links.md) for one card. Preview the sources before each handoff. Only you can save suggestions or confirm progress. Creating a card or drawing a link stays local.

### 4. Per-PDF Book Project Workspace & Cross-Session Memory

Opening or importing any PDF automatically provisions a dedicated workspace at `~/Documents/PDF Notes/Books/<book>/` (configurable via `PDF_READER_NOTES_DIR`, isolated per PDF edition). See [book project guide](docs/book-project.md) (Chinese).

- `AGENTS.md` — Deterministic workspace instructions bound to `doc_id` (never embeds raw PDF text, never overwrites user edits).
- `STATUS.md` — Auto-refreshed read-only dashboard mirroring current page, annotation counts, index diagnostics, and knowledge-map mastery progress.
- `BOOK_BRIEF.md`, append-only `STUDY_LOG.md`, and `sessions/` — Durable cross-session notes readable and updatable from any host via `pdf_current`, `pdf_memory_read`, and `pdf_memory_write`.

---

## Supported Hosts & Quick Start

| Host | Reader Experience | Integration | Quick Install |
| :--- | :--- | :--- | :--- |
| **Google Antigravity** | Docked right-hand sidecar pane (`sidecar://pdf-reader/reader/`) with 96px bottom safe area | `plugin.json` + `mcp_config.json` + `skills/` + `rules/AGENTS.md` | `agy plugin install ...` or `bash bin/install.sh --target antigravity` |
| **Claude Desktop** *(+ Claude Code)* | Local standalone `pdf.js` web reader (`http://127.0.0.1:18765`, auto-launched on `pdf_open`) | One-click `.mcpb` (`manifest.json`) + `claude_desktop_config.json` + `~/.claude/skills` | Double-click `pdf-reader-v3.0.0.mcpb` or `bash bin/install.sh --target claude-desktop` |
| **DeepSeek Harness (`dsh`)** | Local standalone `pdf.js` web reader (`http://127.0.0.1:18765`, auto-launched on `pdf_open`) | DSH plugin bundle (`dsh.bundle` in `package.json`) + `@deepseek-ai/dsh-mcp-client` + bundled skills | Paste repo URL in DSH **Plugins** (`dsh plugin --profile web add https://github.com/Aludel/antigravity-pdf-reader`) or `bash bin/install.sh --target deepseek-harness` |
| **ChatGPT** | Local reader sharing explicitly confirmed text and crops | Private OpenAI Secure MCP Tunnel (annotation writeback & graph review) | [ChatGPT Setup Guide](integrations/chatgpt/README.md) |

> **Upgrading from v2**
> Install the **v3.0.0** `.mcpb` or `.zip` from [GitHub Releases](https://github.com/Aludel/antigravity-pdf-reader/releases/tag/v3.0.0). The full MCP server has **19 tools**; the private ChatGPT connector has **3**. Before upgrading, close the reader and MCP host and back up the entire `~/Documents/PDF Notes` folder (including `.pdfnotes/`). v3 migrates the library to SQLite; install the reader and MCP server together. To return to v2, use your pre-upgrade backup with v2 instead of opening the migrated library.

**Upgrading the standalone reader:** Save edits and finish or cancel tasks in old browser tabs before updating. Reopen the PDF through your updated agent rather than reusing a bookmarked localhost URL. A compatible reader may use a new port while an older one is still running; the update does not terminate that process or delete notes. Without a connected host, run `antigravity-pdf-reader --call pdf_open --args '{"path":"/absolute/path/book.pdf"}'` (use `python3 server/mcp_server.py` in a source checkout).

### Prerequisites

- **Node.js >= 18** (zero third-party npm packages — no `npm install` required)
- **Python 3.10+** with `mcp` and `pymupdf` (the launcher auto-detects conda, Homebrew, system Python, or `uv`):
  ```bash
  pip install -r requirements.txt
  ```

### Unified One-Step Installer (Recommended for Source)

Clone the repository and run the installer (automatically backs up existing configs before merging; add `--dry-run` to preview):

```bash
git clone https://github.com/Aludel/antigravity-pdf-reader
cd antigravity-pdf-reader
pip install -r requirements.txt

# Configure all three desktop/agent hosts at once:
bash bin/install.sh --target all

# Or target a single host:
bash bin/install.sh --target antigravity
bash bin/install.sh --target claude-desktop
bash bin/install.sh --target deepseek-harness
```

### Host-Specific Notes

- **Google Antigravity**: Install via `agy plugin install https://github.com/Aludel/antigravity-pdf-reader`, run `bash bin/install.sh --target antigravity`, or unzip a release archive into `~/.gemini/config/plugins/`.
- **Claude Desktop**: Double-click `pdf-reader-v3.0.0.mcpb` (or install via **Settings → Extensions → Advanced settings → Install Extension…**), or use the source installer / [`integrations/claude-desktop/claude_desktop_config.example.json`](integrations/claude-desktop/claude_desktop_config.example.json). Then ask Claude: *"Open `~/Downloads/paper.pdf` on page 4 with PDF Reader."*
- **DeepSeek Harness (`dsh`)**: Install directly as a DSH plugin bundle from **Plugins → Add** using `https://github.com/Aludel/antigravity-pdf-reader` (or `dsh plugin --profile web add https://github.com/Aludel/antigravity-pdf-reader`). Alternatively, `bash bin/install.sh --target deepseek-harness` installs skills (`~/.dsh/skills/` & `~/.agents/skills/`), registers `pdf_reader_mcp` in `~/.dsh/cordis.patch.yml`, and writes `~/.dsh/mcp.json` (use either the bundle or the global `~/.dsh/cordis.patch.yml` entry, not both at once, to avoid duplicate `pdf_reader_mcp` server names). Manual profile template: [`integrations/deepseek-harness/cordis.patch.yml`](integrations/deepseek-harness/cordis.patch.yml).
- **Standalone Agent Icon (Optional)**: Set `PDF_READER_HOST_AGENT` to `claude`, `deepseek`, `openai`, `gemini`, or `antigravity` to match your standalone chat host.

---

## Keyboard Shortcuts & Controls

| Action | Shortcut / Gesture |
| :--- | :--- |
| Previous / Next page, Jump to page | Scroll, `←` / `→`, or type a page number in the top bar and press `Enter` |
| Back / Forward jump history | `⌘[` / `⌘]`, or the toolbar arrows. In narrow panes, use **More** (`⋯`) for available jumps. |
| Recent PDFs and More | Focus the book title or `⋯`. Press `Enter` or `↓` to open, `↑` / `↓` to move, `Home` / `End` for the first or last item, and `Esc` to return to the button. |
| Find in document / Search knowledge map | `⌘F` or `Ctrl+F`. After a keyboard search in the PDF, `Esc` returns focus to the page. |
| Zoom, Fit Width / Page & Rotate | `⌘+` / `⌘-`, pinch, `⌘0` (Fit Width / Page), `⋯ → Rotate 90°` |
| Preview internal citation / link | Hover an internal link; click to jump. Turn previews off in **Settings** without disabling links. |
| Book page offset | Click the page suffix in the top bar to set "Current PDF page = Book page 1" |
| Highlight selected text | Select text → choose 🟨 **Key Point**, 🟥 **Hard**, 🟩 **Concept**, or 🟦 **Question** |
| Highlighter Pen Mode | `H` (drag-select highlights immediately; exit via `Esc`, `⌘E`, or top-bar pill) |
| 1-Step Area Marquee / Crop | `A` or hold `Option`/`Alt` + drag (exit via `Esc`, `⌘E`, or top-bar pill) |
| Ask about selection or crop | Select text or crop an area → **Ask & annotate** or **＋ Add to chat** |
| Split Notes & Page Note | `N` (or click **Notes** in the top bar / **＋ Page Note** in the `☰` drawer) |
| Switch tabs without turning the page | With a drawer tab focused, use `←` / `→` to switch between **Contents** and **Notes**. In split notes, focus the page tab or **Book Notes**. Use `←` / `→` to move focus, then press `Enter` or `Space` to switch. |
| Resize side-by-side notes | Focus the divider. Use `←` / `→` to adjust the width, or `Home` to restore the default. |
| Knowledge Map | `K` (`Esc` cancels active interaction or closes when idle) |
| Undo / Redo annotations | `⌘Z` / `⌘⇧Z` |
| Reader settings | **Settings** (gear): language, dark PDF pages, auto-hide, and optional features |
| Initialize PDF / Typora / Export PDF / Book Project | `⋯` menu (**Initialize PDF**, **Open Notes in Typora**, **Export Annotated PDF**, **Open Book Project Folder**) |

The knowledge-map interface loads on first use, not on PDF open. Turn off **Knowledge map and PDF initialization** to hide those entry points without deleting maps or local indexes. Loaded modules remain until a normal reload. Turning off link previews clears their image canvas; turning off the list of embedded annotations stops the separate reader extraction and clears its results. Navigation, PDF contents, and your own notes are unchanged. Changes to reader settings, pen color and default zoom are saved in the local notes library under `.pdfnotes/preferences.json` and cached in the browser. They apply across browser profiles using that library. Per-book zoom stays in browser storage.

---

## MCP Tools Reference (`pdf_reader_mcp` — 19 Tools)

| Tool | Safety Hint | Description |
| :--- | :--- | :--- |
| `pdf_current` | Read-Only | Inspect the active PDF, physical/book page, live text selection, and book project summary; pass `task_id` or `handoff_id` to retrieve a confirmed frozen snapshot with up to 8 inline PNGs (use 1-based `image_index` to fetch one image at a time; reports `capture_warning` if a live capture exceeds 12 MiB). |
| `pdf_open` | Write (Non-destructive) | Open a local PDF in Antigravity's sidecar pane or launch the standalone `pdf.js` web reader (supports `use_book_page`). |
| `pdf_navigate` | Write (Non-destructive) | Smoothly scroll the open reader to a page, quote, or normalized `bbox` and flash a temporary spotlight without creating a permanent note. |
| `pdf_set_page_offset` | Write (Non-destructive) | Map which physical PDF page corresponds to printed book page 1 (`pdf_offset = pdf_page_for_book_page_1 - 1`). |
| `pdf_read` | Read-Only | Dual-column-reordered, header/footer-denoised text extraction (`"3"`, `"3-5"`, `"current"`, `"all"`; supports `use_book_pages` and cached OCR). |
| `pdf_search` | Read-Only | Pure read-only BM25 + exact-phrase search with TOC section paths across the current PDF or all registered PDFs (`scope="all"`), deduplicated per page and reusing cached OCR. |
| `pdf_outline` | Read-Only | Read PDF metadata, `pdf_offset`, embedded `page_labels` summary, and built-in table of contents. |
| `pdf_page_image` | Read-Only | Render any PDF page in memory to a PNG image for page-wide figures, tables, or scans (supports `use_book_page`). |
| `pdf_crop_image` | Read-Only | Render a normalized `[x, y, w, h]` region in memory at high DPI (up to 2400px) for dense equations or subfigures. |
| `pdf_ocr` | Write (Non-destructive) | Run local macOS Vision OCR on up to 20 scanned pages per call (supports `use_book_pages` and `lang`) and cache recognized text & word boxes in `.pdfnotes/cache/`. |
| `pdf_notes` | Read-Only | List plugin highlights, area captures, page notes, AI annotations (`ai_note`), legacy Q&A items, and read-only native PDF `/Annot` annotations (`include_native=True`). |
| `pdf_add_note` | Write (Append) | Append a text highlight (`quote`), area capture note (`bbox`), page note, or complete an authorized `source_task_id` annotation (up to 20,000 characters) and stage Markdown drafts. |
| `pdf_edit_note` | Destructive | Update a plugin note's comment/color or permanently delete it (native `pdf_*` annotations are read-only and protected). |
| `pdf_export_notes` | Destructive (Overwrite) | Export working Markdown drafts or custom-path Markdown (with automatic relative image-path rewriting), open in Typora/Finder, or create a separate annotated PDF copy (never overwrites the source PDF). |
| `pdf_chat_reply` | Write (Non-destructive) | Return one answer to the in-page conversation using a reader-issued token. Cannot read a selection or save an annotation. |
| `pdf_graph_batch` | Write (Non-destructive) | Use a reader-issued token for indexed book batches or one card (links or self-check). Stage proposals only; the reader reviews and accepts them. |
| `pdf_knowledge_read` | Read-Only | Inspect a PDF's saved knowledge map (concepts, supplements, mastery stages, connections, isolated nodes, and pinned evidence) without mutating state. |
| `pdf_memory_read` | Read-Only | Inspect a PDF's persistent book-project memory (`BOOK_BRIEF.md`, `STUDY_LOG.md`, `sessions/`) and live plugin progress without creating or modifying files. |
| `pdf_memory_write` | Write (Non-destructive) | Initialize a book project (`init`) or update `BOOK_BRIEF.md`, append `STUDY_LOG.md`, and save `sessions/` cards without overwriting `AGENTS.md` or altering mastery progress (idempotent via `idempotency_key`). |

---

## Architecture & Further Reading

```text
plugin.json / manifest.json / package.json   Host manifests (Antigravity, Claude Desktop .mcpb, dsh)
bin/mcp-launcher.mjs & bin/install.sh        Cross-platform Python/uv auto-discovery launcher & unified installer
server/mcp_server.py & chatgpt_mcp.py        19-tool FastMCP server & ChatGPT private connector (3 tools + optional reply)
server/pdf_store.py & pdf_db.py              Storage, SQLite transactions, Markdown merge and stdio entry point
server/pdf_rpc_*.py & pdf_preferences.py     Reader requests by domain and versioned library preferences
server/pdf_layout.py & pdf_ocr_mac.py        Dual-column reorder, BM25 search, native annotations & macOS Vision OCR
server/pdf_export.py & pdf_appendix.py       Single-file annotated PDF copy, printable summary & knowledge cards
server/pdf_index.py, pdf_graph.py,           Resumable indexing, staged AI graph proposals, knowledge cards,
  pdf_knowledge.py & pdf_mastery.py          mastery evaluation & per-book AI link suggestions
server/pdf_project.py                        Per-book project workspace (`AGENTS.md`, `STATUS.md`, memory files)
sidecars/reader/main.mjs                     Node gateway, routes and embedded or standalone asset delivery
  store-worker.mjs & reader-*.mjs            Python workers, reader state, host commands and runtime files
  app.js, loader.js & modules/               PDF.js viewer, offline KaTeX, menus, settings and annotations
skills/ & .agents/skills/ & rules/AGENTS.md  Synced cross-host skills (`pdf-reader`, `pdf-init`) & safety rules
```

### Guides & Documentation

- [Development Progress & Status](docs/PROGRESS.md)
- [Two-Flow Question Design](docs/question-flows.md) *(Chinese)*
- [Knowledge Map & PDF Initialization Guide](docs/knowledge-map.md) *(Chinese)*
- [Knowledge Map Linking](docs/knowledge-links.md) *(Chinese)*
- [AI Self-Check & Mastery Evidence](docs/knowledge-mastery.md) *(Chinese)*
- [Annotated PDF Export Guide](docs/pdf-export.md) *(Chinese)*
- [Per-PDF Book Project & Cross-Session Memory](docs/book-project.md) *(Chinese)*
- [ChatGPT Private Tunnel Setup](integrations/chatgpt/README.md) *(Chinese)*
- [Contributing Guide](CONTRIBUTING.md) · [Changelog](CHANGELOG.md)

---

## Privacy, Security & License

- **Local processing and agent handoff**: PDF parsing, indexing, macOS Vision OCR and KaTeX rendering run locally. The reader does not use model API keys or send material directly to a model provider. Your connected agent handles AI requests under its own privacy and usage policies. Manual update checks contact GitHub. See [PRIVACY.md](PRIVACY.md) and [SECURITY.md](SECURITY.md).
- **License**: Plugin source code is licensed under the [MIT License](LICENSE). Vendored `pdf.js` (`5.4.624`) and KaTeX retain their upstream open-source licenses — see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

<!-- mcp-name: io.github.Aludel/antigravity-pdf-reader -->
