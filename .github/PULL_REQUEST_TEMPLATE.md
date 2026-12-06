<!--
PR Standards / PR 规范（必须遵守）:
  1. PR Title Format / PR 标题格式（CI 自动校验）:
     <type>: <description>  (or <type>(<scope>): <description>, optional `!`)
     Allowed types: feat | fix | docs | style | refactor | perf | test | build | ci | chore | revert
     Examples: `fix: fix the ...`, `feat: add ...`, `refactor(reader): ...`
     Note: Single space after `:`, non-empty description, no trailing period (`.` / `。`).
  2. One PR, One Purpose / 一个 PR 只做一件事:
     Keep each PR strictly focused on a single cohesive change. Do not mix unrelated features,
     refactors, formatting sweeps, or unrelated docs changes in the same PR.
-->

## Summary

<!-- Briefly describe the single goal of this PR and why it is needed. -->

## Affected Areas

- [ ] Reader UI / Sidecar (`sidecars/reader/`)
- [ ] MCP Server (`server/mcp_server.py`)
- [ ] Host Packaging / Installer (`plugin.json`, `manifest.json`, `package.json`, `bin/`)
- [ ] Documentation (`README.md`, `README.zh-CN.md`, `SKILL.md`)

## Verification Checklist

- [ ] PR title follows `<type>: <description>` (e.g., `fix: fix the ...`)
- [ ] Single-purpose scope: one PR does one thing only (no mixed features or unrelated refactors)
- [ ] Maintainer review requested / approved (`@Aludel` via CODEOWNERS)
- [ ] Syntax checks pass (`python3 -m py_compile server/mcp_server.py`, `node --check`, `bash -n`)
- [ ] If Markdown rendering or note item schema changed: verified byte-for-byte parity between `store.mjs` and `mcp_server.py --render-json`
- [ ] Tested on target host(s): `Antigravity` / `Claude Desktop` / `DeepSeek Harness`
- [ ] No runtime files (`run/`, `__pycache__/`, `.DS_Store`) or personal data included
