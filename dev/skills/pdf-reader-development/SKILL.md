---
name: pdf-reader-development
description: Refactor or test this repository’s PDF.js reader, Node gateway, Python storage worker, MCP tools and packaged assets. For development in antigravity-pdf-reader. Use the separate pdf-reader skill to read a document.
---

# PDF Reader development

Start in the checkout you intend to change. Follow [the local setup](../../../CONTRIBUTING.md#local-development-setup) with a disposable notes library and runtime directory per worktree. A reader and its MCP process must agree on both directories. Use a synthetic PDF with several pages, a bookmark and a long filename for interaction tests. If a proxy intercepts the gateway's health check, include `127.0.0.1,localhost` in the test shell's `no_proxy` list.

## Trace one reader action

Pick a visible outcome and its failure case before moving code. For a book switch, delay the first response, open another book and check the visible title, page, notes and saved position after the response arrives. A URL or a document ID alone cannot distinguish editions of the same file.

| Change | Where to trace it | Smallest useful check |
| --- | --- | --- |
| Library, menus and focus | `sidecars/reader/index.html`, `styles.css`, `modules/menus.js`, caller in `app.js` | `node tests/reader_review_browser.mjs` |
| Translations, text matching or selection coordinates | `modules/i18n.js`, `modules/quotes.js`, `modules/geometry.js` | `node --test tests/reader_modules.test.mjs`, then `node tests/reader_rotation_browser.mjs` for coordinates |
| Notes, tabs and split width | `modules/notes-split.js`, the drawer and shortcut handlers in `app.js` | `node --test tests/notes_split.test.mjs`, then `node tests/reader_review_browser.mjs` |
| Restoring a book, switching editions, unsaved work | Reader open lifecycle, bridge and document state | `node tests/reader_lifecycle_browser.mjs` |
| Delayed navigation, switched books, stale state | `reader-poll.mjs` for incoming commands, `reader-state.mjs` for saved context | `node --test --test-name-pattern='^reader ' tests/mcp_tools.test.mjs` |
| Reader preferences | `modules/prefs.js` → `/api/preferences` → `server/pdf_preferences.py` | `python -m unittest discover -s tests -p test_reader_preferences.py`, then `node tests/settings_persistence_browser.mjs` |
| Gateway process lifecycle | `store-worker.mjs` → JSON Lines → `pdf_store.py --stdio-worker` | `python -m unittest discover -s tests -p test_store_worker.py` |
| Embedded module routes and hot restart | `main.mjs`, `sidecar.json` and the active server files | `node --test --test-name-pattern='^sidecar gateway' tests/mcp_tools.test.mjs` |
| A write races a PDF replacement | Storage operation and SQLite transaction in `server/` | `python -m unittest discover -s tests -p test_annotation_commit.py` |
| In-page chat delivery | `modules/reader-chat.js`, gateway, `pdf_chat.py` and the selected MCP adapter | `node tests/reader_chat_browser.mjs` and the same command with `--chatgpt` |
| Standalone model selection and defaults | `modules/reader-defaults.js`, `modules/reader-orca.js`, `orca-ask.mjs`, `orca-cli.mjs`, `server/pdf_orca_defaults.py` | `node --test tests/reader_orca.test.mjs`, `python -m unittest discover -s tests -p test_orca_defaults.py`, then `node tests/reader_orca_browser.mjs` |

Add a focused failing example for a reproducible bug. For structural changes, exercise the existing contract before and after. Place each decision with the code that can enforce it. A gateway can report a broken pipe, but cannot tell whether a write committed. It must leave retry decisions to a caller that knows the operation.

When choosing [where to split a module](https://github.com/mattpocock/skills/blob/main/docs/engineering/improve-codebase-architecture.md), trace the last few changes to the same behavior. Extract the part that owns a rule and can test it through a small interface. For instance, keep preference validation, revision comparison and the locked update together. Avoid a second layer of one-line wrappers around the same storage calls.

## Review the affected boundary

- **Reading surface.** Give the [visual design](https://github.com/anthropics/skills/blob/main/skills/frontend-design/SKILL.md) a clear purpose. Keep the document prominent, use the host's theme tokens and keep PDF coloration independent of the window theme. Compare the same page at desktop and side-pane widths, in Chinese and English. Exercise a long page label with both history directions available. Check actual clickable rectangles, [menu focus](https://www.w3.org/WAI/ARIA/apg/patterns/menu-button/) after Enter and Escape, and a short viewport. Checking the outer width alone misses overlapping buttons.
- **Module loading.** The embedded host fetches authenticated files and rewrites imports to blob URLs. Import `./modules/name.js` from `app.js` and `./name.js` from sibling modules. Check the gateway's `MODULE_FILES`, the dependency order in `loader.js` and the consuming import. Keep chat and the knowledge map lazy. For a new gateway module, check `SERVER_FILES` and restart behavior.
- **Data ownership.** Check the document fingerprint when work completes, including late async results. A command can be replaced or removed on disk while a single pane awaits storage. Check both that case and two panes completing out of order. Preserve the source PDF and external Markdown edits. Exercise a stale draft/version as well as a successful save. Selection and collection alone must not send content to an agent.
- **Standalone questions.** Use the [local CLI fixture](../../../tests/fixtures/reader-orca-cli.mjs) and disposable workspaces. Opening a selection, reading or saving a default and cancelling a draft should send nothing. Try two windows, including a switch between accounts with the same model name. Check the exact target of one synthetic request, interrupt its response and verify that the UI keeps the delivery warning without resending. Check the model controls and Save button with the keyboard. Collapse a waiting question over white and night pages. Confirm the icon stays transparent on hover and focus, and stops moving with reduced motion. Keep live calls out of tests and label any separately authorized live result or offline replay.
- **Distribution.** Keep the storage worker's startup imports lightweight. Account for both script and imported module entry points. List new Python modules in `pyproject.toml`. Check the installed wheel as well as the source tree when moving files. The host skills in `skills/` and `.agents/skills/` ship to readers.

For a change to settings persistence, try an older pane while the current one is open. `tests/settings_persistence_browser.mjs` uses a simulated legacy writer by default. If the full project history is available, run the same test with the last pre-Settings UI. Extract just its static files into the disposable setup directory.

```sh
legacy=$(mktemp -d "$work/legacy.XXXXXX")
git archive d660e0f2f3dd0b588e346da89f5f18fab77d72f4 -- sidecars/reader | tar -xf - -C "$legacy"
NODE_PATH="$work/browser/node_modules" PDF_READER_LEGACY_DIR="$legacy/sidecars/reader" node tests/settings_persistence_browser.mjs
```

## Finish with the relevant integration checks

Use the environment and Playwright setup from [the verification checklist](../../../CONTRIBUTING.md#pre-pr-verification-checklist). On a memory-constrained machine run one suite at a time. This serial Node command runs the current package test files and includes Python discovery.

```sh
export NODE_PATH="$work/browser/node_modules"
CI=true node --test --test-concurrency=1 tests/*.test.mjs
node tests/check_npm_pack.mjs
node tests/reader_browser.mjs
```

For page-note edits also run `node tests/page_notes_browser.mjs`. Follow [Playwright’s guidance on user-visible behavior](https://playwright.dev/docs/best-practices) and check the reopened note as well as the save response. Report the tested revision and distinguish standalone browser results, simulated host delivery and actual host checks. Keep local captures and test data out of release bundles.
