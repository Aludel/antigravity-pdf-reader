# Contributing to PDF Reader

Thank you for your interest in improving **PDF Reader** across **Google Antigravity**, **Claude Desktop**, and **DeepSeek Harness (`dsh`)**!

## Architecture Overview

A key design goal of this plugin is **zero npm dependency bloat** paired with **shared atomic storage** between the Node.js reader UI and the Python MCP server:

- `sidecars/reader/` — Dual-mode `pdf.js` reader (`main.mjs`, `app.js`, `lib/store.mjs`, `lib/transcript.mjs`). Runs natively via `sidecar_sdk` inside Antigravity, or over built-in `node:http` (`127.0.0.1`) in standalone mode for Claude Desktop and DeepSeek Harness.
- `server/mcp_server.py` — `FastMCP` server (`pdf_reader_mcp`) exposing 11 tools for PDF reading, search, high-DPI page rendering, highlights, Q&A archiving (`pdf_save_answer`), and Typora export.
- `bin/mcp-launcher.mjs` — Cross-platform Node stdio launcher that discovers Python 3 (`mcp` + `pymupdf` / `pypdf`, or `uv`) and starts `mcp_server.py`.
- `skills/pdf-reader/SKILL.md` & `rules/AGENTS.md` — Agent skill instructions and `<PDF_READER_REQUEST>` handling rules.

> **Important Invariant**: `sidecars/reader/lib/store.mjs` and `server/mcp_server.py` share the exact same lock protocol (`<file>.lock`), full-file SHA-256 fingerprint (new IDs use the first 24 hex digits, existing IDs are preserved), and Markdown note output format. Whenever you change Markdown rendering or item schemas on one side, update the other side identically.

## Pull Request Standards

### PR Naming Standard

All Pull Request titles are automatically validated in CI by [`.github/workflows/pr-title.yml`](.github/workflows/pr-title.yml) using the format `<type>: <description>` (or `<type>(<scope>): <description>`):

```text
<type>: <description>
<type>(<scope>): <description>
```

- Use a lowercase `<type>` from the table below, an optional lowercase `(<scope>)` (allowed chars: `a-z`, `0-9`, `.`, `_`, `/`, `-`), and an optional `!` before `:` for breaking changes.
- Follow `:` with a single space and a concise, non-empty description.
- Do **not** end the title with a period (`.` / `。`) or add leading/trailing whitespace.

| Type | Purpose | 说明 |
| :--- | :--- | :--- |
| `feat` | New user-facing feature or MCP tool capability | 新功能 |
| `fix` | Bug fix | 问题修复 |
| `docs` | Documentation, README, skill, or rule updates | 文档与说明更新 |
| `style` | Formatting, CSS/visual polish without behavior changes | 格式或纯样式调整 |
| `refactor` | Code restructuring without changing external behavior | 代码重构 |
| `perf` | Performance or memory improvements | 性能优化 |
| `test` | Adding or updating automated tests | 测试新增或修改 |
| `build` | Packaging, wheel/mcpb/npm build, or dependency changes | 构建与打包配置 |
| `ci` | GitHub Actions workflows or CI configuration | CI/CD 工作流调整 |
| `chore` | Maintenance tasks not fitting the above categories | 日常维护与杂项 |
| `revert` | Reverting a previous commit or PR | 回滚既有改动 |

**Valid examples:**
- `fix: fix the highlight anchor offset on zoomed pages`
- `feat: add keyboard shortcut for Night Mode`
- `refactor(reader): simplify selection toolbar event handling`
- `docs: add PR naming standard and atomic scope guidelines`
- `ci: add automated PR title validation workflow`

**Invalid examples:**
- `Update README` (missing `<type>: `)
- `Fix: handle missing capture file.` (uppercase type + trailing period)
- `fix:handle missing capture file` (missing space after `:`)
- `misc: tweak styles` (unsupported type `misc`)

### One PR, One Purpose

Each Pull Request must follow the **One PR, One Purpose (Atomic Scope)** rule — **一个 PR 只做一件事**:

- **Single cohesive goal**: Focus each PR on one independent bug fix, one self-contained feature, one targeted refactor, or one documentation/CI change.
- **No mixed changes**: Do not bundle unrelated refactors, drive-by formatting sweeps, extra features, or unrelated doc edits into the same PR. Split independent changes into separate PRs so each can be reviewed, verified, and reverted cleanly.
- **Single clear title**: If you cannot summarize your PR accurately in a single `<type>: <description>` title without "and ...", split it into multiple PRs.

### Maintainer Review (CODEOWNERS)

All Pull Requests targeting `main` are protected by [`.github/CODEOWNERS`](.github/CODEOWNERS) and the repository's branch ruleset:

- **Code owner approval**: Every PR requires approval from `@Aludel` (automatically requested via `CODEOWNERS`), and stale approvals are dismissed when new commits are pushed.
- **Required CI checks**: Both the `test` and `validate-pr-title` status checks must pass, and all review conversations must be resolved before merging.
- **Maintainer self-PR note**: Because GitHub does not allow a PR author to approve their own Pull Request, repository administrator bypass is configured solely to prevent the maintainer from being locked out when merging their own PRs after CI passes.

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
2. Follow the [Pull Request Standards](#pull-request-standards): keep every PR strictly focused on one single goal and title it as `<type>: <description>`.
3. Do not commit runtime state (`run/`), `__pycache__/`, `.DS_Store`, or personal PDFs/notes.
4. Update both `README.md` and `README.zh-CN.md` if user-facing tools, shortcuts, or installation steps change.
