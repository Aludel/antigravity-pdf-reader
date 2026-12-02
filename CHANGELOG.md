# Changelog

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
