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
4. **External requests**. The reader stores notes and captures locally. A manual update check contacts GitHub. Sending a question to a connected chat shares the question and a snapshot reference with that host. Direct annotations require explicit selection and send selected content to the configured provider. Verify the recipient and any custom OpenAI-compatible endpoint before sending. MCP tools return requested material to the host. See [privacy](PRIVACY.md).

## Reporting a Vulnerability

Please **do not** report security vulnerabilities (such as localhost token bypass, path traversal, arbitrary file read/write, or XSS in the reader UI) in public GitHub issues.

Instead, report them privately via **[GitHub Security Advisories](https://github.com/Aludel/antigravity-pdf-reader/security/advisories/new)** on this repository. Include:

- Affected version and host environment (`Antigravity`, `Claude Desktop`, or `DeepSeek Harness`)
- Minimal reproduction steps or proof-of-concept
- Potential impact

You can expect an initial acknowledgement within **72 hours** and a coordinated fix before public disclosure.
