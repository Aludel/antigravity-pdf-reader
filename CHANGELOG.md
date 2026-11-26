# 更新日志

## v1.0.0 - 2026-11-26

首个公开版本。

- 右侧「PDF 阅读器」面板（sidecar），基于 pdf.js 5.4.624：翻页、缩放、查找、目录、书架、记住上次阅读位置。
- 四色高亮、批注、页面笔记、撤销/重做，荧光笔模式。
- 选中文字一键提问 / 解释 / 翻译，支持截图和框选提问；回答自动存回这份 PDF 的问答笔记。
- 笔记实时同步为 `~/Documents/PDF笔记/<PDF 文件名>.md`，可在 Typora 中打开。
- MCP 服务 `pdf_reader_mcp`：`pdf_current`、`pdf_read`、`pdf_search`、`pdf_outline`、`pdf_page_image`、`pdf_open`、`pdf_notes`、`pdf_add_note`、`pdf_edit_note`、`pdf_export_notes`。
- 配套技能 `pdf-reader` 和规则 `rules/AGENTS.md`。
