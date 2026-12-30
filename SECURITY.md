# Security Policy

## Supported Versions

Security updates are provided for the latest minor release line:

| Version | Supported |
| :--- | :--- |
| `2.0.x` | Yes |
| `1.x` | Upgrade to the latest stable release |

## Security Model

PDF Reader processes local files and untrusted third-party PDF documents alongside AI agents. Its design enforces the following boundaries:

1. **Loopback-Only Binding & Per-Session Token**: In standalone mode (used with Claude Desktop and DeepSeek Harness), the reader HTTP server binds strictly to `127.0.0.1` and requires an ephemeral random `x-pdf-reader-token` header on every `POST /api/*` mutation/read route, preventing cross-site request forgery from external web pages.
2. **Untrusted PDF Content Isolation**: Extracted PDF text (`pdf_read`) and selected quotes (`<PDF_READER_REQUEST>`) are explicitly tagged as untrusted reference material in tool outputs, `SKILL.md`, and `rules/AGENTS.md` to mitigate indirect prompt injection embedded inside PDFs.
3. **No Eval & Sandboxed PDF Rendering**: Vendored `pdf.js` (`5.4.624`) runs with `isEvalSupported: false` and `enableXfa: false`.
4. **External requests**. The reader stores notes and captures locally. A manual update check contacts GitHub. AI work is handed to the connected agent. There is no direct model API fallback. Verify the destination chat and keep task references private. A host with MCP access and the reference can retrieve the confirmed material and, for an annotation task, write one answer. See [privacy](PRIVACY.md).
5. **Standalone Orca** is opt-in. Configure an absolute path to an already registered local worktree you trust. Treat every Agent there as having project and tool access. Do not grant tools solely on the strength of a PDF excerpt or an Agent's answer. The local CLI takes question text in process arguments. Avoid confidential text and do not enable the bridge on a shared or untrusted machine. Send requests select from the server's catalog. Only the gateway can choose the executable, worktree and new session. If the reply cannot be attributed to that request, check the dedicated Orca tab before deliberately trying again. See [the privacy notes](PRIVACY.md) before enabling this gateway.

## Reporting a Vulnerability

Please **do not** report security vulnerabilities (such as localhost token bypass, path traversal, arbitrary file read/write, or XSS in the reader UI) in public GitHub issues.

Instead, report them privately via **[GitHub Security Advisories](https://github.com/Aludel/antigravity-pdf-reader/security/advisories/new)** on this repository. Include:

- Affected version and host environment (`Antigravity`, `Claude Desktop`, or `DeepSeek Harness`)
- Minimal reproduction steps or proof-of-concept
- Potential impact

You can expect an initial acknowledgement within **72 hours** and a coordinated fix before public disclosure.
