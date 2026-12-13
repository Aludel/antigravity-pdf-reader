# Privacy Policy

**Effective Date:** December 2, 2026

`antigravity-pdf-reader` (`@aludel/pdf-reader` / `pdf_reader_mcp`) is a **100% local-first** PDF reader plugin and Model Context Protocol (MCP) server for Google Antigravity, Claude Desktop, and DeepSeek Harness (`dsh`).

## 1. Data Collection & External Transmission

- **Zero Telemetry or Analytics:** The plugin and MCP server do **not** collect, log, or transmit any usage telemetry, crash reports, analytics, or personal identifiers.
- **Zero Automatic External Network Requests:** By default, the plugin and `pdf_reader_mcp` are **100% offline** with no background or automatic outbound internet requests. In standalone mode (Claude Desktop / DeepSeek Harness), the embedded `pdf.js` reader binds exclusively to loopback (`127.0.0.1`) on your own machine. When you explicitly click **Check for Updates** at the bottom of the `More` menu does the reader make a single read-only request to the GitHub Releases API (`https://api.github.com/repos/Aludel/antigravity-pdf-reader/releases/latest`) to compare version numbers — no telemetry, personal data, or document information is sent.

- **Optional ChatGPT connector.** Running the [private tunnel adapter](integrations/chatgpt/README.md) connects to OpenAI via tunnel-client. Anyone with tool access and a valid copied instruction can retrieve the corresponding question, selected excerpts and PNGs, complete a requested annotation, or process indexed book text and cached OCR for graph proposals, depending on the instruction. Default validity is 24 hours. Clearing the tray does not revoke snapshots. Use a private workspace and stop the tunnel client to disconnect. Data already shared remains subject to ChatGPT settings.

- **Optional direct AI annotations.** Configuring an API key enables a separate direct-send button. The MCP button and keyboard shortcut still queue work for your host. Clicking direct send or retrying a direct task sends the document name or identifier, request, selected excerpts, page numbers and up to eight selected PNG crops to the displayed recipient. This can be Google Gemini, Anthropic, OpenAI, DeepSeek or the OpenAI-compatible server configured with `OPENAI_BASE_URL`. The gateway reads credentials locally and authenticates to that service. Its data handling policy applies.

## 2. How Your Files & Notes Are Stored

All files read or created by the plugin remain strictly on your local filesystem under your user account:

- **Source PDFs:** Opened in-place from the local file paths you specify; original PDF files are never modified.
- **Exported PDF copies:** The selected saved content travels with the copy. Book notes include your saved draft when available, both as visible pages and as a Markdown attachment. The optional summary prints the selected annotations. The independent knowledge section includes saved quotes, relationship notes and supplements for this edition. Existing annotations, attachments and text in the source PDF remain even if all export options are off. Review the copy before sharing.
- **Reading Notes & Metadata:** Highlights, comments, page notes, and archived Q&A items are saved locally in `~/Documents/PDF Notes/` (or the custom directory configured via `PDF_READER_NOTES_DIR`) as Markdown files alongside the SQLite database `.pdfnotes/knowledge.db`, captures and working drafts. The database also stores tray selections, task snapshots, results and per-edition knowledge cards, evidence, links and study progress. Initializing a book stores extracted page text, progress and review choices in the local database. Removing a book from the library clears its text index and job, retaining saved notes, cards, evidence and review choices. Indexing stays local. OCR runs on demand.
- **Runtime State:** Ephemeral viewer state (`state.json`, `open_request.json`, `standalone.json`) is stored locally under the plugin's `run/` directory (or `PDF_READER_RUN_DIR`).
- **AI connection save receipts:** An accepted AI connection batch records a request and selection digest, graph IDs and an undo proof in local SQLite. These are usable for up to 15 minutes, subject to the original request scope and graph revision; expiration does not imply immediate deletion. Retrying an unacknowledged save uses the same selection and does not contact the AI provider again.

## 3. Interaction with Your AI Host

**Add to chat** collects materials locally. After confirmation, **Send to chat** shares a question and read-only snapshot reference with the reviewed conversation. **Copy question** prepares clipboard text instead. **Ask & annotate** creates a separate, one-selection task, with server-side limits on where that task can write. When sending isn't supported, the reader lets you copy that annotation instruction. A configured direct provider receives the document name, question, and single selection only after you choose and confirm it. The reader does not modify the source PDF.

A connected host can request the confirmed material using its reference for up to 24 hours. Unsubmitted tray materials and new annotation task IDs are not included in live MCP context. Removing a collected item does not revoke an already submitted chat snapshot. Expiration limits access and does not guarantee immediate deletion.

When you invoke an MCP tool (such as `pdf_read`, `pdf_search`, `pdf_outline`, `pdf_page_image`, or `pdf_notes`) or submit a question from the PDF Reader UI, the requested text snippet, metadata, or rendered page image is returned over local `stdio` to the MCP client you are actively using (e.g., Antigravity, Claude Desktop, or DeepSeek Harness). From that point onward, handling of conversation context is governed by the privacy policy of your chosen AI host and model provider.

## 4. Data Deletion

You have full control over all locally stored data at all times:

- Delete individual highlights, notes, or Q&A entries via the reader UI or `pdf_edit_note(..., delete=True)`.
- Remove all stored reading notes and metadata at any time by deleting `~/Documents/PDF Notes/` (or your configured `PDF_READER_NOTES_DIR`).

## 5. Contact

For privacy or security questions, please open an issue at <https://github.com/Aludel/antigravity-pdf-reader/issues> or see [SECURITY.md](SECURITY.md).

**Optional AI graph generation.** Confirming the displayed provider and model sends text from the listed indexed pages, cached OCR for those pages and recent generated concept names in batches to the configured direct provider. After a partial index, check the latest range or explicitly choose all indexed pages. Resuming keeps the original page selection. This may incur charges. No request is made by indexing alone. Closing the panel stops subsequent direct requests. A host agent can continue while the reader is closed. Anyone with the 24-hour graph token and local MCP access can read remaining batches and stage suggestions. Reissuing the token, discarding the task or saving the selection revokes it. SQLite retains progress and proposals until saved or discarded. Only the token digest is stored in the graph task table.

**Optional single-card AI workflows.** Self-check and link suggestions are independently disabled by default. A confirmed self-check submits the answer you choose and limited locally verified evidence; a confirmed single-card link request uses the chosen card and a limited set of existing cards and excerpts from this edition. These local reader workflows show the configured direct destination before submitting. They do not send a whole book, old notes, or a book from a different edition. Opening a book or switching settings alone sends nothing. An external model request may consume provider usage, even if its outcome is unknown.
