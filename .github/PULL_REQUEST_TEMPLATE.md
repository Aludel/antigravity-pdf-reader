## Summary

<!-- Briefly describe what this PR changes and why. -->

## Affected Areas

- [ ] Reader UI / Sidecar (`sidecars/reader/`)
- [ ] MCP Server (`server/mcp_server.py`)
- [ ] Host Packaging / Installer (`plugin.json`, `manifest.json`, `package.json`, `bin/`)
- [ ] Documentation (`README.md`, `README.zh-CN.md`, `SKILL.md`)

## Verification Checklist

- [ ] Syntax checks pass (`python3 -m py_compile server/mcp_server.py`, `node --check`, `bash -n`)
- [ ] If Markdown rendering or note item schema changed: verified byte-for-byte parity between `store.mjs` and `mcp_server.py --render-json`
- [ ] Tested on target host(s): `Antigravity` / `Claude Desktop` / `DeepSeek Harness`
- [ ] No runtime files (`run/`, `__pycache__/`, `.DS_Store`) or personal data included
