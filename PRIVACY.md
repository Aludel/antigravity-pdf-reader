# Privacy Policy

**Effective Date:** December 2, 2026

`antigravity-pdf-reader` (`@aludel/pdf-reader` / `pdf_reader_mcp`) is a **100% local-first** PDF reader plugin and Model Context Protocol (MCP) server for Google Antigravity, Claude Desktop, and DeepSeek Harness (`dsh`).

## 1. Data Collection & External Transmission

- **Zero Telemetry or Analytics:** The plugin and MCP server do **not** collect, log, or transmit any usage telemetry, crash reports, analytics, or personal identifiers.
- **Zero Automatic External Network Requests:** By default, the plugin and `pdf_reader_mcp` are **100% offline** with no background or automatic outbound internet requests. In standalone mode (Claude Desktop / DeepSeek Harness), the embedded `pdf.js` reader binds exclusively to loopback (`127.0.0.1`) on your own machine. When you explicitly click **Check for Updates** at the bottom of the `More` menu does the reader make a single read-only request to the GitHub Releases API (`https://api.github.com/repos/Aludel/antigravity-pdf-reader/releases/latest`) to compare version numbers — no telemetry, personal data, or document information is sent.

- **Optional ChatGPT connector.** Running the [private tunnel adapter](integrations/chatgpt/README.md) connects to OpenAI via tunnel-client. Anyone with tool access and a valid copied instruction can retrieve the corresponding question, selected excerpts and PNGs, complete a requested annotation, or process indexed book text and cached OCR for graph proposals, depending on the instruction. Default validity is 24 hours. With `--enable-chat-reply`, anyone with tool access and a copied in-page instruction can submit one answer within 15 minutes. The reply tool cannot fetch PDF content or write notes. Clearing the tray does not revoke snapshots. Use a private workspace and stop the tunnel client to disconnect. Data already shared remains subject to ChatGPT settings.

- **In-page chat (current source).** After confirmation the viewer sends the typed question, any explicitly reviewed page excerpt, and a one-turn reply token to the chosen host or to your clipboard. Keep the instruction private. Anyone with it and MCP access can submit an answer for up to 15 minutes. The token does not authenticate the sender or permit document reads. Recent turns (up to 20) stay in viewer memory; reloading or switching books, editions or connected conversations clears that view. The local database temporarily stages encrypted answers, not the chat transcript. Acknowledgement discards the encrypted body; cancellation attempts to revoke the turn. Without live viewer checks, new reply authority expires within 90 seconds. Expired records are pruned on subsequent reader activity. Neither action recalls a message or clears the host's chat or system clipboard.

- **Agent-only AI.** The reader does not use model API keys or contact a model endpoint, even if a provider was configured for an older version. A connected agent can retrieve materials through MCP. Your host may send these to its model provider; the host’s data handling and usage policies apply. Local macOS Vision OCR remains separate.

## 2. How Your Files & Notes Are Stored

All files read or created by the plugin remain strictly on your local filesystem under your user account:

- **Source PDFs:** Opened in-place from the local file paths you specify; original PDF files are never modified.
- **Exported PDF copies:** The selected saved content travels with the copy. Book notes include your saved draft when available, both as visible pages and as a Markdown attachment. The optional summary prints the selected annotations. The independent knowledge section includes saved quotes, relationship notes and supplements for this edition. Existing annotations, attachments and text in the source PDF remain even if all export options are off. Review the copy before sharing.
- **Reading Notes & Metadata:** Highlights, comments, page notes, and archived Q&A items are saved locally in `~/Documents/PDF Notes/` (or the custom directory configured via `PDF_READER_NOTES_DIR`) as Markdown files alongside the SQLite database `.pdfnotes/knowledge.db`, captures and working drafts. The database also stores tray selections, task snapshots, results and per-edition knowledge cards, evidence, links and study progress. Initializing a book stores extracted page text, progress and review choices in the local database. Removing a book from the library clears its text index and job, retaining saved notes, cards, evidence and review choices. Indexing stays local. OCR runs on demand.
- **Capture retention:** Published PNG captures linked from notes are not automatically deleted at startup. An external Markdown editor can add a reference even after a library scan. Explicitly expiring a handoff still ends tool access at expiration; it does not erase local files already linked or saved.
- **Runtime State:** The live page, selection, temporary capture, viewer commands and gateway address are stored locally in `.pdfnotes/run/` inside the configured notes library. An explicit `PDF_READER_RUN_DIR` may relocate these files, but it can only belong to one notes library. The reader ignores old, unscoped runtime files. Upgrading does not change saved notes or the library database; update the gateway and MCP together and reopen the PDF.
- **AI connection save receipts:** An accepted AI connection batch records a request and selection digest, graph IDs and an undo proof in local SQLite. These are usable for up to 15 minutes, subject to the original request scope and graph revision; expiration does not imply immediate deletion. Retrying an unacknowledged save uses the same selection and does not request new suggestions.

## 3. Interaction with Your AI Host

**Add to chat** collects materials locally. After confirmation, **Send to chat** shares a question and read-only snapshot reference with the reviewed conversation. **Copy question** prepares clipboard text instead. **Ask & annotate** creates a separate, one-selection task, with server-side limits on where that task can write. When sending isn’t supported, the reader lets you copy that annotation instruction. Copying creates a private reference but does not submit it to any agent. The reader does not modify the source PDF.

A connected host can request the confirmed material using its reference for up to 24 hours. Unsubmitted tray materials and new annotation task IDs are not included in live MCP context. Removing a collected item does not revoke an already submitted chat snapshot. Expiration limits access and does not guarantee immediate deletion.

When you invoke an MCP tool (such as `pdf_read`, `pdf_search`, `pdf_outline`, `pdf_page_image`, or `pdf_notes`) or submit a question from the PDF Reader UI, the requested text snippet, metadata, or rendered page image is returned over local `stdio` to the MCP client you are actively using (e.g., Antigravity, Claude Desktop, or DeepSeek Harness). From that point onward, handling of conversation context is governed by the privacy policy of your chosen AI host and model provider.

## 4. Data Deletion

You have full control over all locally stored data at all times:

- Delete individual highlights, notes, or Q&A entries via the reader UI or `pdf_edit_note(..., delete=True)`.
- Remove all stored reading notes and metadata at any time by deleting `~/Documents/PDF Notes/` (or your configured `PDF_READER_NOTES_DIR`).

## 5. Contact

For privacy or security questions, please open an issue at <https://github.com/Aludel/antigravity-pdf-reader/issues> or see [SECURITY.md](SECURITY.md).

**Optional Agent map generation.** Indexing alone does not contact an Agent. Check the listed pages before sending or copying a handoff. A host Agent with local MCP access and the 24-hour book token can read the selected indexed text, cached OCR and recent generated concept names in batches, and stage proposals. It can continue while the reader is closed. Resuming keeps the original range and replaces the token. Discarding the task or saving the selection also revokes access. SQLite retains progress and proposals until saved or discarded; it stores the token digest, not the token.

**Optional single-card Agent requests.** Drawing a link, creating a card, and enabling self-checks send nothing. Review each handoff. Link suggestions grant access to the selected card name/type, up to eight candidate cards (IDs, names and types) and up to eight excerpts from the chosen range of at most 20 pages. A self-check message or clipboard instruction contains only a token, not your answer. The selected host can retrieve the answer, question and up to two verified excerpts only through a currently authorized tool call. A card token lasts up to 15 minutes and stops returning these materials once a proposal is staged. Closing the link dialog requests revocation. Self-checks can be cancelled in the reader. A pending answer is encrypted with its random token, which is never written to SQLite. The encrypted copy is removed on completion, cancellation, opt-out, removal from the library, or the first expiry sweep while the reader is next active. Expiry immediately blocks tool access; it does not erase backups or handoff history. SQLite retains digests, outcomes and staged suggestions, not plaintext answers. Both card features share a local allowance of five authorizations per UTC day, including copies and uncertain delivery. Only the reader can save selected links or confirm progress. Keep the instruction private: sending or pasting shares it with the chosen host, whose own usage, retention and billing policies apply. Revocation cannot recall an answer that the host already retrieved.
