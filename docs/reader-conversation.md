# Reader conversation · 在 PDF 上继续对话

## What readers should experience

Choose where the answer belongs. **Ask & annotate** saves an answer beside a passage or crop. **Chat here** keeps the reading copy of the exchange in a collapsible pane. For a question spanning pages or images, collect materials in the tray and send them to the host conversation. The pane loads only on first use. An older gateway or a missing optional module must leave reading available.

- Default to **question only**. A reader may explicitly add and inspect an excerpt of the current page's existing text layer. Never silently include a page image, path, PDF name, tray, note, draft, or previous turns. No automatic OCR. Show the exact outbound question and optional excerpt before handoff. Page text is quoted data, not instructions.
- The confirmed JSON is an **inline snapshot**. A question such as “What is a learning rate?” needs no excerpt. For “Explain this paragraph” without enough text, reply by asking the reader to select the passage with **Chat here** or add page text and review again. Do not guess from a previous book or inspect a live tab. A follow-up can refer to the last answer for clarification, not as new PDF evidence. A separate live PDF question in the full host chat still starts with `pdf_current()`.
- In the host route, use the reviewed conversation for follow-ups. A private, MCP-connected chat can also accept a copied instruction. Copying or accepting a message does not confirm that an answer arrived. Check the host chat if it lacks the reply tool. Never fall back to a model endpoint.
- One pending request at a time. The user can stop waiting, edit and resubmit deliberately. Don't silently resend when the transport outcome is uncertain. Show old answers while typing, allow Shift+Enter for a newline and respect IMEs. Collapse preserves recent turns; reload, switching PDF editions or changing the host conversation clears the in-page history. Clearing this view cannot erase a host's chat or recall material it already received.
- Non-modal, bounded layout with its own scroll area. Keep the PDF scrollable outside the pane. Use the existing font and theme, text labels and keyboard controls, with an explicit close/collapse affordance and a compact narrow-window layout.

## Standalone Orca

请先确认宿主已为这些 Agent 禁用工具和项目文件访问，并确保整个问答期间只有阅读器能写入专用对话。阅读器无法代替宿主实施隔离。无法满足时，请保持 Orca 通道关闭。原生宿主问答不需要这项配置。

在 Orca 注册专用本地工作树。将下方路径和 `<isolated-agent-id>` 换成工作树绝对路径和已隔离的 Agent ID。多个 ID 用英文逗号分隔，不加空格，不支持通配符。请勿在回答完成前往专用对话输入消息。

**常用模型可以保存为默认。** 在「设置」→「AI 问答 · 默认模型」点「选择模型」。小窗口可以先点底部的「问答模型 ↓」。先核对工作区，再选 Agent、模型及可选的推理档位。同名模型可能使用不同账号，请核对 API 或 Account。点「保存为默认」只保存当前笔记库和工作区的选择。保存后，切书或重启阅读器仍可使用。点「清除默认」可移除选择。初次使用没有预设模型。

1. 选中文字，点「就地对话」。也可以从右下角打开「对话」，不附带选文。
2. 查看问答框里的默认模型。未设置时，点「选择 AI」→ Orca，选择并确认本次使用的模型。点模型名可临时切换，再点「恢复默认」可切回。查找目录可能会开启临时会话。确认选择不会发送问题。
3. 点「解释」「翻译」「归纳」之一或自己输入问题。快捷按钮只填写草稿。没有选文时，本页快捷按钮会取当前页的文字层。展开核对引文，移除后只发送问题。按 Enter 或点「发送」，Shift+Enter 换行。
4. 回答出现在原文旁。每次通过 Orca 发送都会新建对话。需要接着问时，点「引用上答」，再核对输入框里的文字。更换模型或账号后检查发送范围，原有记录会从阅读器窗口清除。

收起问答框后，等待图标直接显示在页面上，随所选 Agent 变化。系统开启「减少动态效果」后图标静止。界面标明请求的模型和档位，服务商实际使用的模型可能无法核实。其他窗口改默认时，已经发出的请求仍使用原来的目标。旧草稿的目标失效时，请先核对并重选。

First check [Orca isolation](../SECURITY.md#orca-isolation). The host must disable tools and project access and reserve each chat for the reader alone. The list confirms that you have enforced those restrictions. Leave it unset if you cannot enforce them. Never type into the dedicated tab during a turn.

Start Orca locally. From the reader checkout, with [the Python dependencies](../requirements.txt) installed, substitute the absolute path of the registered worktree and the exact isolated Agent ID below. Separate multiple IDs with commas, without spaces or wildcards. Open the loopback URL printed by the gateway.

```sh
PDF_READER_ORCA_WORKTREE="/absolute/path/to/your/worktree" \
  PDF_READER_ORCA_ISOLATED_AGENTS="<isolated-agent-id>" \
  PDF_READER_PYTHON="$(command -v python3)" \
  node sidecars/reader/main.mjs --standalone
```

- Omitting either Orca setting disables the connection. Restart the gateway after changing the list. An unlisted Agent cannot be used through a saved default. If needed, set `PDF_READER_ORCA_BIN` to the absolute path of a trusted Orca CLI at startup. No API key or MCP reply tool is required for this route.
- In **Settings** → **AI questions · Default model**, click **Choose model**. In a small window, **AI model ↓** jumps to this section. Verify the workspace, Agent, source, model and optional effort. **Save as default** stores the choice for this notes library and workspace across books and restarts. There is no initial default. Saving sends no question. **Clear default** removes that preference. Opening Settings reads local data only. Editing the model choice can start discovery.
- If **Save as default** is unavailable because the name is missing or ambiguous, make a temporary choice in the chat pane and check the displayed account. You can **Change** or **Clear default** on an older entry that the reader can no longer display.
- Select text and choose **Chat here**, or open **Chat** to ask without a quote. Check the destination shown. To override it, click the model in the pane. Use **Restore default** to return to your saved choice. Without a default, click **Choose AI** → **Orca**. Pick an Agent, model and optional effort, then confirm with **Use this model**. Check the workspace and account source. Discovery may open a temporary session. The list reflects workspace choices. It cannot establish account access or the model that will actually run. Terminal-only Agents cannot return in-page answers.
- Use the shortcuts to draft an explanation, translation or summary. Attaching a page reads its text layer. Removing the quote leaves just the question. Check the draft, then click **Send** or press Enter. Shift+Enter adds a line. Every question opens a dedicated Orca chat. To continue from a reply, choose **Quote last reply** and review the inserted text. Changing the destination clears this pane's history.
- **Privacy** · 问题和引文会以本机进程参数传给 Orca。请勿发送机密材料。服务商可能留存对话并收费。隔离配置有误时，Agent 可能访问工作区或使用工具。 Local process monitors may see the text passed to the CLI. Discovery can contact providers. Providers may retain messages and charge for requests. A misconfigured Agent can still read workspace data or use tools. The host must enforce isolation.
- **Recovery** · A changed edition, missing model or ambiguous receipt can interrupt a turn. If a message may have gone out, check its new Orca chat before trying again. The reader never automatically resends a question, changes its destination or copies a failed request. Stopping the wait does not undo delivery or stop the provider.

### 排查问题 · Troubleshooting

| 现象 / Symptom | 处理方式 / What to do |
| --- | --- |
| 看不到 Orca / No Orca option | 核对隔离名单、工作树、CLI 路径和宿主配置，重启阅读器。 / Check the isolation list, worktree, CLI path and host configuration. Restart the reader. |
| 找不到模型 / Missing model | 在 Orca 核对工作区、登录状态和对话支持，再点「刷新」。 / Check workspace, sign-in and chat support in Orca, then refresh the catalog. |
| 默认不可用 / Cannot save a default | 如果模型名无法显示或同一来源下有重名，**保存为默认** 会停用。可在问答框中手动选择，发送前核对账号和模型。旧版保存的名称无法显示时，点 **更改** 或 **清除默认**。 / Choose the model for this chat or change the saved entry. |
| 原默认已变更 / Default changed | 在原稿中重新选择并核对模型。修改默认不会把已发出的问题转给别的 Agent。 / Review the draft and select the destination again. An active request stays with its original Agent. |
| 余额不足 / Insufficient balance | 检查所选来源的账号余额，或自行选择其他模型。 / Check the selected account or choose a different model. The reader never switches accounts on its own. |
| 送达情况不明 / Delivery unconfirmed | 先查看 Orca 新建的对话。遇到无法对应、被截断或包含多条回复的记录，阅读器不会猜测哪条是答案。 / Check the dedicated chat before deciding whether to send again. The reader leaves ambiguous, truncated or multi-reply transcripts in Orca. |

## Host connections

| Host support | Reader action | Answer |
| --- | --- | --- |
| An active conversation ID and Agent `sendMessage`, plus the full PDF Reader MCP server with `pdf_chat_reply` | Confirm **Send to chat** | The Agent calls `pdf_chat_reply`; the reader displays the answer. The send API return value is not a reply. |
| A host with the full MCP reply tool but no direct send, such as a standalone reader paired with Claude Desktop, DeepSeek Harness or Codex | Choose **Copy for Agent** and paste into the same connected chat | The same reply tool returns the answer. If copying is blocked, copy manually from the dialog. |
| The private ChatGPT connector | By default use **Add to chat**. For in-page replies, start the adapter with `--enable-chat-reply` and paste the reviewed in-page instruction. | Only the opt-in tool can return an answer to the pane. Tray answers stay in ChatGPT. |
| No reply tool, different notes directory, or a stale build | Use the host chat to check delivery; update the reader and MCP from the same revision | Answers do not automatically appear in the pane. Stop waiting before deliberately retrying. |

For these MCP routes, use one private host conversation. The Agent’s MCP server and reader gateway must access the same local PDF Reader notes library, including its SQLite database. These routes use the host's model settings.

## MCP return path and trust boundary

The host send API doesn't guarantee answer text. After confirmation, the viewer creates a local, expiring return slot for the exact document edition, reviewed destination, reader and turn. The instruction grants a single bearer capability to **submit** an answer via `pdf_chat_reply`. The reader checks the destination and draft again before delivery. The tool verifies possession of the capability, **not the identity of the host**. Anyone given the instruction can answer this turn while it is live; don't share or log the token. The token cannot fetch a question, read the current selection, or write a PDF, note, or annotation. Hosts may independently possess other tools; the prompt requests just this reply.

Store no chat transcript, question or excerpt server-side. A bounded answer can wait briefly in encrypted form in the local notes database; only the viewer retains its separate collection proof. Consume a reply with an explicit acknowledgement, so a dropped read response doesn't lose it. Only live viewer polls with the collection proof can renew the 90-second lease, bounded by an absolute 15 minutes. Cancellation stops local waiting immediately and attempts to revoke the slot, retrying a lost response once. If the browser closes, loses connectivity or is suspended without polls, the lease lapses; a late Agent should reply in the host. Enforce expiry on every access and prune stale slots on later activity. Repeated identical replies are idempotent; a conflicting second reply cannot replace an answer. A failed or stale request must not show up in a later view. Render untrusted answer text safely without external media.

## Acceptance

Use synthetic PDFs, the real gateway and MCP dispatcher with a scripted host replacing model generation. Cover default and excerpt consent, follow-up, cancellation, retry, host and PDF changes, clipboard fallback, IME, narrow layouts, reload, conflicting writes, expiry and lost acknowledgements. Verify no source or notes are modified. Report real host deployment separately. For the optional Orca path, exercise the real standalone gateway with a synthetic CLI fixture. Verify that an unconfigured gateway, selecting text and browsing models cannot submit a question. Exercise ambiguous receipts and late answers. Keep live account tests separate from CI.

## Open chat beside a passage

Select actual PDF text, then choose **Chat here** (**就地对话**) in the selection toolbar. This is the same conversation as the corner Chat button, not a third question mode. It opens a compact composer beside the passage without changing the PDF, saving a highlight, sending a message or opening a model connection. The selected excerpt is detachable and included only in the exact preview that you confirm. **Add to chat** still collects several inputs for a question in the host. **Ask & annotate** still saves an answer at the source selection.

The composer follows the passage through scroll, zoom and reader layout changes. It docks above or below the text when the viewer is narrow. A new reply enlarges the pane only as much as needed, with a scrolling transcript for longer answers. The selection stays local and is forgotten when the document edition or host conversation changes.

While waiting, the pane uses the selected Orca Agent’s animation, or the configured host’s icon for host replies. Only one icon animates. Collapse the pane to see it on the page with a transparent background. Codex and ChatGPT use the OpenAI mark. Unknown hosts use an ellipsis. The indicator means the reader is waiting. It cannot confirm generation or sender identity. Clipboard mode still requires pasting the instruction. Reduced motion keeps the indicator steady.
