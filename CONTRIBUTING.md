# Contributing to PDF Reader

Thank you for your interest in improving **PDF Reader** across **Google Antigravity**, **Claude Desktop**, and **DeepSeek Harness (`dsh`)**!

## Architecture Overview

A key design goal of this plugin is **zero npm dependency bloat** paired with **shared atomic storage** between the Node.js reader UI and the Python MCP server:

- `sidecars/reader/` — Dual-mode `pdf.js` reader (`main.mjs`, `app.js`, `lib/store.mjs`, `lib/transcript.mjs`). Runs natively via `sidecar_sdk` inside Antigravity, or over built-in `node:http` (`127.0.0.1`) in standalone mode for Claude Desktop and DeepSeek Harness.
- `server/mcp_server.py` — `FastMCP` server (`pdf_reader_mcp`) exposing 11 tools for PDF reading, search, high-DPI page rendering, highlights, Q&A archiving (`pdf_save_answer`), and Typora export.
- `bin/mcp-launcher.mjs` — Cross-platform Node stdio launcher that discovers Python 3 (`mcp` + `pymupdf` / `pypdf`, or `uv`) and starts `mcp_server.py`.
- `skills/pdf-reader/SKILL.md` & `rules/AGENTS.md` — Agent skill instructions and `<PDF_READER_REQUEST>` handling rules.

> **Important Invariant**: `sidecars/reader/lib/store.mjs` and `server/mcp_server.py` share the exact same lock protocol (`<file>.lock`), full-file SHA-256 fingerprint (new IDs use the first 24 hex digits, existing IDs are preserved), and Markdown note output format. Whenever you change Markdown rendering or item schemas on one side, update the other side identically.

## Local Development Setup

1. Clone the repository and install Python dependencies:
   ```bash
   git clone https://github.com/Aludel/antigravity-pdf-reader
   cd antigravity-pdf-reader
   pip install -r requirements.txt
   ```
2. Install into your local host(s) for live testing:
   ```bash
   bash bin/install.sh --target all
   ```
3. Run the standalone reader directly for UI development:
   ```bash
   node sidecars/reader/main.mjs --standalone
   ```

## Pre-PR Verification Checklist

Before opening a Pull Request, run these checks from the repository root:

```bash
# 1. Python, JS, and Shell syntax checks
python3 -m py_compile server/mcp_server.py
for f in bin/mcp-launcher.mjs integrations/deepseek-harness/index.mjs sidecars/reader/*.mjs sidecars/reader/*.js sidecars/reader/lib/*.mjs; do
  node --check "$f"
done
bash -n bin/run-mcp-server.sh
bash -n bin/install.sh

# 2. Standalone HTTP server self-test
node sidecars/reader/main.mjs --standalone --self-test

# 3. Validate all JSON manifests
python3 -c "import json; [json.load(open(f)) for f in ['plugin.json','manifest.json','package.json','.claude-plugin/plugin.json','mcp_config.json','sidecars/reader/sidecar.json']]"
```

If you touch `renderMarkdown` / `render_markdown`, verify byte-for-byte parity using `python3 server/mcp_server.py --render-json <payload.json>` against `store.mjs`.

## Submitting Changes

1. Fork the repository and create a topic branch from `main`.
2. Keep pull requests focused on one coherent feature or bug fix.
3. Do not commit runtime state (`run/`), `__pycache__/`, `.DS_Store`, or personal PDFs/notes.
4. Update both `README.md` and `README.zh-CN.md` if user-facing tools, shortcuts, or installation steps change.
