# Changelog

## v1.0.0 - 2026-11-26

Initial public release.

- **Right-hand PDF Reader sidecar** built on `pdf.js` 5.4.624: continuous reading with auto-hiding top bar, on-demand byte-range streaming for large textbooks, full-text find, bookmark outline, recent library, dark page mode, and per-PDF zoom & page memory.
- **4-color semantic highlighter & page notes**: Key Point (yellow), Hard (red), Concept (green), and Question (blue) highlights, inline comments, Highlighter Pen mode (`H`), page notes (`N`), and `⌘Z` / `⌘⇧Z` undo/redo.
- **Context-aware Ask Antigravity workflow**: one-click **Ask**, **Explain**, and **Translate** on selected text, plus viewport **Capture** and drag-to-**Crop** region screenshots; agent answers sync back into the PDF's Q&A notes automatically.
- **Live Markdown sync**: atomic per-PDF Markdown notes in `~/Documents/PDF Notes/<Title>.md` (preserving user-written summaries between `My Notes` markers), one-click open in Typora.
- **`pdf_reader_mcp` server**: `pdf_current`, `pdf_open`, `pdf_read`, `pdf_search`, `pdf_outline`, `pdf_page_image`, `pdf_notes`, `pdf_add_note`, `pdf_edit_note`, and `pdf_export_notes`.
- **English-first UI, `pdf-reader` skill, and `rules/AGENTS.md`**, with bilingual repository documentation (`README.md` + `README.zh-CN.md`).
