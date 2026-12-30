# Contributing to PDF Reader

Thank you for your interest in improving **PDF Reader** across **Google Antigravity**, **Claude Desktop**, and **DeepSeek Harness (`dsh`)**!

## Architecture Overview

A key design goal of this plugin is **zero npm dependency bloat** paired with **shared atomic storage** between the Node.js reader UI and the Python MCP server:

- `sidecars/reader/` — Dual-mode `pdf.js` reader (`main.mjs`, `app.js`, `loader.js`, `modules/*.js`). Runs natively via `sidecar_sdk` inside Antigravity, or over built-in `node:http` (`127.0.0.1`) in standalone mode for Claude Desktop and DeepSeek Harness.
- `sidecars/reader/store-worker.mjs` manages a Python process and matches replies to requests. `server/pdf_store.py` dispatches registered operations to `pdf_rpc_library.py`, `pdf_rpc_tasks.py`, `pdf_rpc_knowledge.py` and `pdf_preferences.py`. A broken pipe can follow a successful write. Never automatically replay that write.
- The optional standalone Orca route uses `sidecars/reader/orca-ask.mjs` for one turn and `orca-cli.mjs` for the workspace, catalog and receipts. The pane and settings share the model chooser in `modules/reader-orca.js`. Read the local choice through `modules/reader-defaults.js` and `server/pdf_orca_defaults.py`. Keep catalog revisions separate from saved versions. A stale choice must never redirect a draft.
- With a disposable workspace and synthetic CLI, run `node --test tests/reader_orca.test.mjs`, `python -m unittest discover -s tests -p test_orca_defaults.py` and `node tests/reader_orca_browser.mjs`. Check that editing a preference cannot submit a question. Verify the chosen account, model and effort at the receiving end. Never require a live account or send real questions in CI.
- `server/mcp_server.py` — `FastMCP` server (`pdf_reader_mcp`) exposing 19 tools for reading, search, rendering, OCR, navigation, annotations, export, knowledge maps, and per-PDF book-project memory. `pdf_current` reads live selections or frozen tasks and chat handoffs. `pdf_chat_reply` stages a scoped answer via `server/pdf_chat.py`; run `node tests/reader_chat_browser.mjs` for the browser-to-MCP round trip.
- `server/chatgpt_mcp.py` — The private ChatGPT adapter exposes exactly `pdf_current`, `pdf_add_note` and `pdf_graph_batch` by default. Only the explicit startup flag `--enable-chat-reply` may add `pdf_chat_reply`. This fourth tool accepts one answer per live reader-issued token. It cannot read documents, retrieve selections or write notes. Keep both tool inventories covered by stdio tests and run `node tests/reader_chat_browser.mjs --chatgpt` for the opt-in path.
- `server/pdf_project.py` — Pure-stdlib per-book workspace (`~/Documents/PDF Notes/Books/<book>/`: deterministic `AGENTS.md`, auto-refreshed read-only `STATUS.md`, `BOOK_BRIEF.md`, `STUDY_LOG.md`, and `sessions/`).
- `bin/mcp-launcher.mjs` — Cross-platform Node stdio launcher that discovers Python 3 (`mcp` + `pymupdf` / `pypdf`, or `uv`) and starts `mcp_server.py`.
- `skills/pdf-reader/SKILL.md` & `rules/AGENTS.md` — Agent skill instructions and `<PDF_READER_REQUEST>` handling rules.

> **Important Invariant**: The reader and MCP server share storage through `server/pdf_store.py` and `server/pdf_db.py`. The storage layer owns SQLite transactions, file locking, document fingerprints and Markdown drafts. Existing Markdown originals require manual merging. New IDs use the first 24 hex digits of the full-file SHA-256 fingerprint, while existing IDs are preserved.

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

- **Code owner approval**: The standard merge path requires one approval including code-owner review (`@Aludel`). New commits dismiss stale approvals.
- **Required CI checks**: Both the `test` and `validate-pr-title` status checks must pass, and all review conversations must be resolved before merging.
- **Maintainer self-PR note**: Authors cannot approve their own PRs. The ruleset lists administrator and deploy-key bypass actors. Maintainers should wait for CI, address all discussions and document any exceptional merge. Automated review comments do not count as approval.

## Local Development Setup

For a change-specific test guide, point your coding agent at [the PDF Reader development skill](dev/skills/pdf-reader-development/SKILL.md). It maps reader actions to their owning modules and tests. It stays outside the skills distributed to PDF readers.

Use Node 24 and Python 3.12 to match CI. A clean checkout needs no runtime npm install. In a POSIX shell, create an isolated environment outside the checkout and run the reader with disposable data.

~~~bash
git clone https://github.com/Aludel/antigravity-pdf-reader
cd antigravity-pdf-reader
work=$(mktemp -d)
python3 -m venv "$work/venv"
. "$work/venv/bin/activate"
python -m pip install -r requirements.txt
export PDF_READER_PYTHON="$(command -v python)"
export PDF_READER_NOTES_DIR="$work/notes"
export PDF_READER_RUN_DIR="$work/run"
node sidecars/reader/main.mjs --standalone
~~~

The runtime directory defaults to `$PDF_READER_NOTES_DIR/.pdfnotes/run`. Only share an explicit `PDF_READER_RUN_DIR` between reader and MCP processes for the **same** notes library. If you move a notes library and encounter a runtime ownership error, close all its readers and move only the old runtime directory aside, or set a new `PDF_READER_RUN_DIR`. Do not move or delete the library database or saved notes. Older checkouts' unscoped runtime files are not imported.

Stop the server with Ctrl+C before continuing. For host testing, use the specific installation target in the README. Installing into all hosts is optional.

## Pre-PR Verification Checklist

Run from the repository root with the environment above active.

~~~bash
python -m compileall -q server tests
for f in bin/*.mjs integrations/deepseek-harness/index.mjs sidecars/reader/*.mjs sidecars/reader/*.js sidecars/reader/modules/*.js tests/*.mjs; do
  node --check "$f" || exit 1
done
for f in bin/*.sh; do bash -n "$f" || exit 1; done
python -c "import json; [json.load(open(f)) for f in ['plugin.json','manifest.json','package.json','.claude-plugin/plugin.json','mcp_config.json','sidecars/reader/sidecar.json','server.json']]"
CI=true npm test
node tests/check_npm_pack.mjs
~~~

The test command includes the standalone HTTP self-test, Python unittest discovery and a gateway-to-MCP round trip. For Markdown changes, verify the original, proposed draft and confirmed export with a fixed example in the integration tests. Include external edits, stale versions and recovery after an interrupted save.

For reader changes, run the browser suite against temporary PDFs and a simulated host chat. The loopback provider fixture must receive **no** requests.

~~~bash
npm install --prefix "$work/browser" --no-save --no-audit --no-fund playwright@1.65.1
"$work/browser/node_modules/.bin/playwright" install chromium --only-shell
NODE_PATH="$work/browser/node_modules" node tests/reader_browser.mjs
~~~

Use the regular PR workflow for cloud verification. Record the tested commit and report which real hosts were tested separately. Do not open a second PR that adds a temporary verification workflow.

## Submitting Changes

1. Fork the repository and create a topic branch from `main`.
2. Follow the [Pull Request Standards](#pull-request-standards): keep every PR strictly focused on one single goal and title it as `<type>: <description>`.
3. Do not commit runtime state (`run/`), `__pycache__/`, `.DS_Store`, or personal PDFs/notes.
4. Update both `README.md` and `README.zh-CN.md` if user-facing tools, shortcuts, or installation steps change.

## Release preflight

Before creating the next stable tag, choose an unused version (check GitHub
tags and PyPI). Update `pyproject.toml`, `package.json`, `plugin.json`,
`.claude-plugin/plugin.json`, `manifest.json`, and both version fields and
the versioned MCPB URL in `server.json`. Review both READMEs and release notes
for any version or download references. Then run (the dependency install is
only needed with Python 3.10):

~~~bash
python3 -m pip install -r scripts/release-requirements.txt
python3 scripts/check-release.py --version 3.0.3  # substitute the intended version
~~~

**Release preflight** runs on PRs and can also be dispatched on a branch
with the intended version. It does not publish. It builds a wheel, source
distribution, Claude Desktop `.mcpb` and Antigravity `.zip` from the
checked-out commit, then installs or extracts them into disposable directories.
The smoke test starts each artifact over MCP stdio and reads a synthetic PDF;
it is not a test of either desktop host UI.

Download the preflight artifacts for the final commit and attach the tested
`.mcpb` and `.zip` to the GitHub release (the auto-generated source archives are
not installers). You can attach these files to a draft before publishing.
The tag must point to the checked commit. Before updating the MCP registry,
record the SHA-256 of the actual uploaded MCPB in `server.json` and verify the
download matches `SHA256SUMS`. Do not rebuild or move the tag for the registry
checksum update.

Publishing a stable release on GitHub triggers PyPI publication only after
the same preflight builds the exact event commit and normal CI passes. Publication
also checks that the remote tag still points to that commit immediately before
upload. If an upload fails partway through, rerun only the failed publish job
to reuse the tested artifacts. It checks existing PyPI filenames and SHA-256
digests, uploads only missing files, and refuses to proceed on a mismatch.
Do not rerun successful build jobs to recover a partial upload: rebuilt files
may differ. If the tag, version, or published artifacts were wrong, correct
the source and use a new version; don't move the existing public tag.
