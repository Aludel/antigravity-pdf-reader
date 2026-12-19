# Reader conversation · 在 PDF 上继续对话

## What readers should experience

There are still two intents: **ask & annotate** a selected passage or crop, and **chat** without writing a note. Opening Chat over the PDF is a place for the second intent, not another model, a new annotation mode, or a replacement for collecting materials across pages. The existing tray continues to send selected items to the host conversation. Only gateways advertising reader-chat support display the launcher. The optional module loads on first use; a missing or older gateway route cannot prevent reading. The small pane allows a question and a follow-up without covering or shrinking the document. Collapse it while reading; reopen it for a reply.

- Default to **question only**. A reader may explicitly add and inspect an excerpt of the current page's existing text layer. Never silently include a page image, path, PDF name, tray, note, draft, or previous turns. No automatic OCR. Show the exact outbound question and optional excerpt before handoff. Page text is quoted data, not instructions.
- The confirmed JSON is an **inline snapshot**. A question such as “What is a learning rate?” needs no excerpt. For “Explain this paragraph” without enough text, reply by asking the reader to select the passage with **Chat here** or add page text and review again. Do not guess from a previous book or inspect a live tab. A follow-up can refer to the last answer for clarification, not as new PDF evidence. A separate live PDF question in the full host chat still starts with `pdf_current()`.
- Reuse the reviewed host conversation for continuity. If native sending isn't available, provide an explicit copy action for a connected host; the reader chooses the recipient and should use the same conversation for follow-ups. Neither copying nor an accepted send is an answer. If the host lacks the reply tool, the user can still read its answer in the host chat. Never fall back to a model endpoint.
- One pending request at a time. The user can stop waiting, edit and resubmit deliberately. Don't silently resend when the transport outcome is uncertain. Show old answers while typing, allow Shift+Enter for a newline and respect IMEs. Collapse preserves recent turns; reload, switching PDF editions or changing the host conversation clears the in-page history. Clearing this view cannot erase a host's chat or recall material it already received.
- Non-modal, bounded layout with its own scroll area. Keep the PDF scrollable outside the pane. Use the existing font and theme, text labels and keyboard controls, with an explicit close/collapse affordance and a compact narrow-window layout.

## Host capabilities, not a brand check

| Host support | Reader action | Answer |
| --- | --- | --- |
| An active conversation ID and Agent `sendMessage`, plus the full PDF Reader MCP server with `pdf_chat_reply` | Confirm **Send to chat** | The Agent calls `pdf_chat_reply`; the reader displays the answer. The send API return value is not a reply. |
| A host with the full MCP reply tool but no direct send, such as a standalone reader paired with Claude Desktop, DeepSeek Harness or Codex | Choose **Copy for Agent** and paste into the same connected chat | The same reply tool returns the answer. If copying is blocked, copy manually from the dialog. |
| The private ChatGPT connector | By default use **Add to chat**. For in-page replies, start the adapter with `--enable-chat-reply` and paste the reviewed in-page instruction. | Only the opt-in tool can return an answer to the pane. Tray answers stay in ChatGPT. |
| No reply tool, different notes directory, or a stale build | Use the host chat to check delivery; update the reader and MCP from the same revision | Answers do not automatically appear in the pane. Stop waiting before deliberately retrying. |

These are capability requirements, not claims of live deployment testing. Use one private host conversation. The Agent’s MCP server and the running reader gateway must access the same local PDF Reader notes library (including its SQLite database). The viewer does not start an Agent or require a specific provider.

## Return path and trust boundary

The host send API doesn't guarantee answer text. After confirmation, the viewer creates a local, expiring return slot for the exact document edition, reviewed destination, reader and turn. The instruction grants a single bearer capability to **submit** an answer via `pdf_chat_reply`. The reader checks the destination and draft again before delivery. The tool verifies possession of the capability, **not the identity of the host**. Anyone given the instruction can answer this turn while it is live; don't share or log the token. The token cannot fetch a question, read the current selection, or write a PDF, note, or annotation. Hosts may independently possess other tools; the prompt requests just this reply.

Store no chat transcript, question or excerpt server-side. A bounded answer can wait briefly in encrypted form in the local notes database; only the viewer retains its separate collection proof. Consume a reply with an explicit acknowledgement, so a dropped read response doesn't lose it. Only live viewer polls with the collection proof can renew the 90-second lease, bounded by an absolute 15 minutes. Cancellation stops local waiting immediately and attempts to revoke the slot, retrying a lost response once. If the browser closes, loses connectivity or is suspended without polls, the lease lapses; a late Agent should reply in the host. Enforce expiry on every access and prune stale slots on later activity. Repeated identical replies are idempotent; a conflicting second reply cannot replace an answer. A failed or stale request must not show up in a later view. Render untrusted answer text safely without external media.

## Acceptance

Use synthetic PDFs, the real gateway and MCP dispatcher with a scripted host replacing model generation. Cover default and excerpt consent, follow-up, cancellation, retry, host and PDF changes, clipboard fallback, IME, narrow layouts, reload, conflicting writes, expiry and lost acknowledgements. Verify no source or notes are modified. Report real host deployment separately.

## Open chat beside a passage

Select actual PDF text, then choose **Chat here** (**就地对话**) in the selection toolbar. This is the same conversation as the corner Chat button, not a third question mode. It opens a compact composer beside the passage without changing the PDF, saving a highlight, sending a message or opening a model connection. The selected excerpt is detachable and included only in the exact preview that you confirm. **Add to chat** still collects several inputs for a question in the host. **Ask & annotate** still saves an answer at the source selection.

The composer follows the passage through scroll, zoom and reader layout changes. It docks above or below the text when the viewer is narrow. A new reply enlarges the pane only as much as needed, with a scrolling transcript for longer answers. The selection stays local and is forgotten when the document edition or host conversation changes. The configured host logo pulses while a reply window is open, including when collapsed. Codex and ChatGPT use the same OpenAI mark. Unknown hosts use an ellipsis. This indicates waiting, not confirmed generation or sender identity. Clipboard mode also prompts the reader to paste the instruction. Reduced motion keeps the indicator steady.
