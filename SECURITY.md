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
5. **Standalone Orca** is opt-in. Use a dedicated local worktree and follow [Orca isolation](#orca-isolation). The local CLI receives text in process arguments. Avoid confidential text. Check the dedicated Orca tab before attempting another send if the result is unclear. See [privacy](PRIVACY.md).

## Orca isolation

Keep the optional connection off unless the host enforces both of these conditions for every allowed Agent and model.

- The Agent has no tools or access to project files, secrets or other workspace data. A PDF can contain instructions that the Agent might follow.
- Only the reader can write to each dedicated chat for the entire turn. Keep people, automations and other clients out of those chats.

Set `PDF_READER_ORCA_WORKTREE` to the absolute path of the registered worktree. Set `PDF_READER_ORCA_ISOLATED_AGENTS` to the exact Agent IDs cleared for that worktree, separated by commas. Omit spaces and wildcards. Missing or invalid configuration leaves the route disabled. Restart the reader after changing the list or host policy. New Agents and stored preferences cannot grant access.

The list records the operator's confirmation. The reader enforces membership. The Orca CLI cannot attest to the sandbox, disable tools or lock a chat. It can only report a snapshot of the chat. The reader checks for an empty history again after verifying the book and rejects ambiguous answers. A message sent after that check cannot be recalled. If you cannot enforce isolation at the host, leave the list unset.

## Reporting a Vulnerability

Please **do not** report security vulnerabilities (such as localhost token bypass, path traversal, arbitrary file read/write, or XSS in the reader UI) in public GitHub issues.

Instead, report them privately via **[GitHub Security Advisories](https://github.com/Aludel/antigravity-pdf-reader/security/advisories/new)** on this repository. Include:

- Affected version and host environment (`Antigravity`, `Claude Desktop`, or `DeepSeek Harness`)
- Minimal reproduction steps or proof-of-concept
- Potential impact

You can expect an initial acknowledgement within **72 hours** and a coordinated fix before public disclosure.
