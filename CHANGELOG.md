# Changelog

## Unreleased

- Review, translate, explain or summarize a selection or a page from the in-page composer. An opt-in standalone Orca connection lets readers choose a local workspace’s Agent, model and supported effort. Each question starts a dedicated chat. Host and clipboard handoffs remain available.
- Save a default Agent, model and effort for the current notes library and Orca workspace, or switch temporarily in the pane. A change in another window cannot redirect an existing question.
- Restore each Agent’s own waiting animation. Collapse the pane to show a transparent icon over the page. Reduced motion keeps the icon still.
- Refine the reader toolbar, notes drawer and split view across screen sizes. Improve keyboard focus, page names and saving reading position when a tab goes into the background.

## v3.0.0 - 2026-12-14

- Upgrade note: close the reader and MCP host and back up the entire notes directory first. This release migrates v2 data to SQLite; to roll back, run v2 on the pre-upgrade backup.

- Open a collapsible chat over the PDF. Share a question and optionally a reviewed page excerpt with your host Agent. The full MCP server’s new `pdf_chat_reply` tool (not available on the private ChatGPT connector) can return a single answer without creating annotations or modifying the source PDF.

- Added resumable knowledge-map generation with local evidence checks, cross-section review and reader confirmation. The host Agent can use `pdf_graph_batch` to stage suggestions for a reader-authorized book token; the reader does not call a model API directly.
- Export a PDF copy with selectable annotations and optional book notes as an appendix and embedded Markdown. Optional printable annotation summaries and knowledge cards link back to the source pages. Default destinations preserve earlier copies.
- Added per-edition knowledge maps with study and review progress, user-confirmed candidates, weighted connections and page lookup. Added resumable local PDF indexing, candidate review, per-page OCR, neighbor exploration and multiple pinned sources. This upgrades the application schema to 3.3. Back up the complete notes directory before upgrading both reader and MCP server together.
- Added SQLite migration, selectable multi-capture snapshots and host Agent annotation tasks. The old direct model integration has been removed.
- Added offline KaTeX, editable annotations and a resizable half-width page and book notes panel.
- Preserve existing Markdown originals and offer per-book drafts for manual merging.
- Read cached OCR on mixed pages, reconcile pending Markdown after interruption and protect repeated tray actions.

## v2.0.0 - 2026-12-06

Pure Context Supply Mode, single pure-stdlib Python storage kernel, 14 MCP tools, academic reading UX, on-demand update checker, and repository PR governance:

- **Pure Context Supply Mode (no conflicting second chat box)**: completely removed `#composer`, `#ask-fab`, hardcoded `Explain`/`Translate` prompts, and `sidecars/reader/lib/transcript.mjs`; added a `96px` bottom safe area on `.pdfViewer` to clear Antigravity's floating `Ask anything` pill, a fixed `38px` topbar (opt-in Auto-hide), a top Highlighter Pen palette, focus-protected text selection, and a `28px` pinned context chip (`📌`) that delivers active selections or cropped PNGs directly to the host's native chat box via `pdf_current()`.
- **1-step Area Marquee & academic reading UX**: hold `Option`/`Alt` + drag (or press `A`) to crop equations, figures, tables, or scanned regions at 2.5x–3x resolution — pin directly as ask context or save as 4-color `kind: "area"` capture notes; added Back/Forward jump history (`⌘[`/`⌘]`), 350ms internal link hover peek (`320×180`), Book Page Offset mapping (`pdf_offset` + `getPageLabels()`), 90° page rotation, `pdf_navigate` 3.5s spotlight pulse, responsive side-by-side (`>=680px`) / overlay drawer, and automatic English / Chinese UI.
- **Single Python stdlib storage kernel (`server/pdf_store.py`)**: deleted `sidecars/reader/lib/store.mjs`; unified file locking, SHA-256 fingerprinting, book-page conversion, `highlight`/`area`/`note`/legacy `qa` note items, atomic Markdown sync (preserving `My Notes`), and a lazily spawned persistent `--stdio-worker` JSON-Lines RPC worker shared with the thin Node gateway (`sidecars/reader/main.mjs`).
- **14 MCP tools (`pdf_reader_mcp`)**: added `pdf_navigate`, `pdf_set_page_offset`, `pdf_crop_image`, and macOS `Vision.framework` `pdf_ocr`; upgraded `pdf_current` (inline cropped PNG return), `pdf_read` (dual-column reordering + repeating header/footer denoising + read-only OCR cache reuse), `pdf_search` (pure-Python BM25 + exact-phrase boost + TOC section paths + multi-doc `scope="all"`), `pdf_notes` (native PDF `/Annot` read), `pdf_add_note` (`bbox` area capture support), and `pdf_export_notes` (safe `annotated_pdf` copy export that refuses to overwrite the source PDF), all with strict cross-module AST static safety.
- **On-demand update checker in `⋯ More` menu**: shows installed version offline (`v2.0.0 · Check for Updates`) with zero background network calls; clicking queries GitHub Releases API once with SemVer comparison and channel-aware upgrade commands (`PRIVACY.md` updated).
- **Repository governance**: added Conventional Commits PR title validation workflow (`.github/workflows/pr-title.yml`), One PR / One Purpose guidelines (`CONTRIBUTING.md`, `.github/PULL_REQUEST_TEMPLATE.md`), and `.github/CODEOWNERS` (`* @Aludel`).

## v1.1.1 - 2026-12-02

MCP safety annotations, strict read-only handler isolation, test suite, and directory compliance:

- **Complete MCP tool annotations (`11/11`)**: explicitly declared boolean `readOnlyHint`, `destructiveHint`, `idempotentHint`, and `openWorldHint` on every tool in `server/mcp_server.py`.
- **True zero-mutation read-only tools**: refactored `pdf_search`, `pdf_read`, `pdf_outline`, `pdf_page_image`, `pdf_notes`, and `pdf_current` to use in-memory LRU caching and read-only document resolution without writing temporary files, updating `library.json`, or making HTTP requests.
- **Isolated destructive deletions**: moved empty Markdown file cleanup (`md.unlink`) strictly into `delete_item` (`pdf_edit_note(..., delete=True)`) and separated `append_item` (`pdf_add_note`) from `modify_item`.
- **Resilience & directory compliance**: added in-memory token-bucket rate limiting (`PDF_READER_RATE_LIMIT`), explicit `try/except` error handling across all 11 handlers, `pyproject.toml`, `PRIVACY.md`, and end-to-end Python + Node test suites covering all 11 tools.

## v1.1.0 - 2026-11-27

Multi-host expansion: native support for **DeepSeek Harness (`dsh`)**, **Claude Desktop**, and **Google Antigravity**.

- **Dual-mode `pdf.js` reader backend (`sidecars/reader/main.mjs`)**: runs natively as an Antigravity sidecar inside Antigravity, and automatically runs as a standalone local HTTP server (`127.0.0.1:18765` with per-session token protection and OS theme sync) for Claude Desktop and DeepSeek Harness.
- **Cross-host Q&A round-trip (`pdf_save_answer` + `pending_qa`)**: asking questions or cropping equations in standalone mode queues `pending_qa` in `pdf_current()` and copies the structured prompt to clipboard; calling `pdf_save_answer` archives the agent's Markdown explanation directly back into the Reader's **Q&A** tab and `~/Documents/PDF Notes/<Title>.md`.
- **Claude Desktop `.mcpb` Desktop Extension bundle**: added MCPB `manifest.json`, 512×512 `assets/icon.png`, cross-platform Node stdio launcher (`bin/mcp-launcher.mjs`), `.claude-plugin/plugin.json`, and `pdf-reader-v1.1.0.mcpb` release asset.
- **DeepSeek Harness (`dsh`) integration**: added Cordis plugin entry (`package.json` + `integrations/deepseek-harness/index.mjs`), `@deepseek-ai/dsh-mcp-client` profile patch (`integrations/deepseek-harness/cordis.patch.yml`), `.dsh/mcp.json` template, and `.agents/skills/pdf-reader/SKILL.md`.
- **Unified installer (`bin/install.sh`)**: safe one-command setup (`--target antigravity | claude-desktop | deepseek-harness | all`) with automatic config backups.

## v1.0.0 - 2026-11-26

Initial public release for Google Antigravity (`pdf.js` 5.4.624 sidecar, 4-color semantic highlighter, Night Mode, region crop Q&A, live Markdown/Typora sync, and `pdf_reader_mcp` server).
