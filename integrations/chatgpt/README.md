# PDF Reader for ChatGPT

这是给个人电脑使用的私有 MCP 连接器。阅读器留在本机，ChatGPT 通过 OpenAI Secure MCP Tunnel 默认调用三个受限工具。需要有权添加自定义 MCP 服务器的 ChatGPT 工作区、关联的 Platform 隧道和运行密钥。请只将隧道关联到自己信任的工作区。隧道提供传输，持有有效指令且能调用工具的人可以访问对应内容。不要让多人共用此配置。

## 1. 启动本地阅读器

已有当前版本的阅读器可直接使用。也可以在仓库根目录使用 Python 3.10+ 和 Node.js 18+ 启动独立阅读器。将示例路径换成自己的 PDF。

```sh
python3 -m venv .venv
.venv/bin/python -m pip install -r requirements.txt
PDF_READER_HOST=standalone PDF_READER_HOST_AGENT=openai .venv/bin/python server/mcp_server.py --call pdf_open --args '{"path":"/absolute/path/book.pdf"}'
```

## 2. 连接 ChatGPT

按 [OpenAI 隧道说明](https://developers.openai.com/api/docs/guides/secure-mcp-tunnels) 安装官方 tunnel-client，创建隧道并关联目标 ChatGPT 工作区。在本机安全设置环境变量 CONTROL_PLANE_API_KEY 和 TUNNEL_ID。不要把密钥写进聊天、仓库或启动参数。以下命令在无空格的仓库路径下运行，使用与阅读器相同的系统账户和 PDF_READER_NOTES_DIR。

```sh
tunnel-client init --sample sample_mcp_stdio_local --profile pdf-reader \
  --tunnel-id "$TUNNEL_ID" --mcp-command "$PWD/.venv/bin/python $PWD/server/chatgpt_mcp.py"
tunnel-client doctor --profile pdf-reader --explain
tunnel-client run --profile pdf-reader
```

已安装此分支的 Python 包时也可把 MCP 命令设为 `pdf-reader-chatgpt` 的绝对路径。仅使用专用入口，避免把通用服务器或阅读器 HTTP 端口对外开放。

按 [ChatGPT 接入指南](https://developers.openai.com/apps-sdk/deploy/connect-chatgpt/) 进入 Plugins → Add custom MCP server → Tunnel，选择上面的隧道。专用入口无独立 OAuth，使用阅读器签发的任务凭据。核对工具仅有 `pdf_current`、`pdf_add_note`、`pdf_graph_batch` 三项，再创建插件并在新对话中启用。没有 Tunnel 选项时先检查工作区权限和隧道关联。

## 3. 从阅读器发起

默认配置下，请用「＋ 加入对话」分享选文或截图，在 ChatGPT 中查看回答。

**可选的页内回传**。使用本仓库新版连接器时，将上面 `--mcp-command` 的值改为 `"$PWD/.venv/bin/python $PWD/server/chatgpt_mcp.py --enable-chat-reply"`，或在新版 `pdf-reader-chatgpt` 命令后加同一参数。重启连接器，确认工具列表仅新增 `pdf_chat_reply`。阅读器和连接器需使用同一笔记库。

在 PDF 中点击「就地对话」或「对话」，核对后复制指令并粘贴到已连接的私有对话。拥有指令和工具权限的人可在 15 分钟内提交一次回答，无法核验回答者身份。保持阅读器在线，连续 90 秒未查询会使授权失效。回传不创建笔记。「＋ 加入对话」仍只在 ChatGPT 中回答。

| 目标 | 本机操作 | ChatGPT 工具 |
| --- | --- | --- |
| 比较截图、解释选文 | 选文或框图后点“＋ 加入对话”，勾选材料，填写问题，点击“复制提问指令”，粘贴到已连接的对话 | pdf_current 读取冻结的勾选内容，最多 8 张 PNG。只在聊天回答 |
| 保存答案 | 选文或框图后点“提问并批注”，核对预览，点击“复制批注指令”并粘贴到对话 | pdf_current 读取任务，pdf_add_note 按原锚点回写一次。在阅读器导出带批注副本 |
| 按范围建图 | 先索引所需页面，按需 OCR，选择“Agent 生成知识图谱”并复制 Agent 指令 | pdf_graph_batch 分批读取正文和缓存 OCR，提交候选。在阅读器刷新进度、审核、保存 |
| 连线建议或自测 | 「Agent → 让 Agent 推荐连线」或卡片「更多 → Agent 自测」，核对后复制指令 | pdf_graph_batch 仅获取本次单卡任务，暂存建议。自测令牌仅在授权有效时可读取作答内容，须在阅读器确认进度 |

材料经工具返回给 ChatGPT，输入框不会预先显示图片缩略图。截图过大时可让 ChatGPT 先用 include_capture=false 读取清单，再按 image_index 从 1 开始逐张读取。单张超限需重新框选。扫描页可直接截图提问，建图需要可读文本。

单卡指令有效期最多 15 分钟，建图等指令默认有效 24 小时，请勿转发。清空托盘不会撤销已生成的快照。批注可取消，建图可丢弃或续做换令牌。停止 tunnel-client 可断开连接，已进入聊天的内容仍受 ChatGPT 数据设置管理。无需在阅读器中配置直连模型密钥。

## English quick guide

Use a private single-user workspace and the same local notes directory as the reader. Follow the commands above to run the local reader and the dedicated stdio adapter through [Secure MCP Tunnel](https://developers.openai.com/api/docs/guides/secure-mcp-tunnels). Set CONTROL_PLANE_API_KEY and TUNNEL_ID locally. In ChatGPT Plugins add a custom MCP server via Tunnel and verify that only `pdf_current`, `pdf_add_note` and `pdf_graph_batch` are listed. Use **Add to chat** for selections and crops. For optional in-page replies, append `--enable-chat-reply` to the adapter command inside `--mcp-command`, restart it and verify that only `pdf_chat_reply` was added. Paste the reviewed in-page instruction in a private chat. Anyone with that instruction and tool access can reply once within 15 minutes. Keep the viewer online as 90 seconds without polling closes the turn. **Add to chat** answers stay in ChatGPT. Paste a reader-generated question, annotation or graph instruction in a connected chat. Selected captures arrive as MCP images, without native composer previews. Graph access includes indexed book text and cached OCR. Review proposals locally. Single-card link or self-check instructions grant access to the reviewed packet for up to 15 minutes. Self-check instructions contain only the token; the answer is available to the host through the authorized tool call until revocation or expiry. Keep instructions private; book tokens last up to 24 hours. Stop the tunnel client to disconnect.
