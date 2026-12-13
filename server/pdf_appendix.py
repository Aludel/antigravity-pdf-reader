"""Printable, offline sections for a single PDF export. Only internal links are created."""

from __future__ import annotations

from collections import defaultdict
from itertools import islice

from pdf_store import format_book_page, one_line

INK = (0.10, 0.18, 0.27)
TEAL = (0.07, 0.40, 0.38)
RULE = (0.77, 0.83, 0.86)
KINDS = {"highlight": "荧光笔", "comment": "文字批注", "area": "区域批注",
         "ai_note": "AI 批注", "qa": "问答", "note": "逐页笔记"}
ORIGINS = {"concept": "概念", "author": "作者观点", "method": "方法", "supplement": "书外补充"}
RELATIONS = {"requires": "{a} 是 {b} 的先修", "applies": "{b} 使用 {a}",
             "related": "{a} 与 {b} 相关", "contrasts": "{a} 与 {b} 对比"}


def _annotation_entries(selected):
    # Input is the same filtered list used to create native annotations.
    for item, ai in selected:
        kind = item["kind"]
        label = KINDS[kind]
        if ai and kind not in ("ai_note", "qa"):
            label = "AI · " + label
        parts = []
        quote = one_line(item.get("quote"))
        if quote:
            parts.append(f"“{quote}”")
        if kind == "qa":
            parts.append("问   " + one_line(item.get("question")))
            if item.get("answer"):
                parts.append("答   " + item["answer"])
        elif item.get("comment"):
            parts.append(item["comment"])
        yield label, int(item.get("page") or 1), "\n".join(parts) or "标记位置见原页。"


def _knowledge_entries(nodes, edges):
    names = {node["id"]: node["name"] for node in nodes}
    connections = defaultdict(list)
    for edge in edges:
        source, target = edge.get("source"), edge.get("target")
        relation = edge.get("relation")
        if source not in names or target not in names or relation not in RELATIONS:
            continue
        reason = f"  ·  {edge['reason']}" if edge.get("reason") else ""
        sentence = RELATIONS[relation].format(a=names[source], b=names[target]) + reason
        connections[source].append(sentence)
        connections[target].append(sentence)
    for node in sorted(nodes, key=lambda n: (not n["page"], n["page"], n["name"])):
        parts = [node["name"]]
        if node["aliases"]:
            parts.append("别名   " + node["aliases"])
        if node["summary"]:
            parts.append(node["summary"])
        if node["quote"]:
            parts.append(f"“{node['quote']}”")
        parts.extend(connections[node["id"]])
        yield ORIGINS.get(node.get("origin"), "概念"), node["page"], "\n".join(parts)
        for source in node.get("evidence", []):
            yield "补充依据", source["page"], node["name"] + "\n" + source["quote"]


def _lines(text: str, font, width: float, size: float):
    """Wrap literal text, keeping ASCII words intact when possible while still breaking CJK and long tokens."""
    widths = {}

    def ch_width(ch: str) -> float:
        w = widths.get(ch)
        if w is None:
            w = font.text_length(ch, fontsize=size)
            widths[ch] = w
        return w

    for line in text.expandtabs(4).splitlines():
        if not line:
            yield ""
            continue
        start = 0
        used = 0.0
        last_space = -1
        i = 0
        n = len(line)
        while i < n:
            char = line[i]
            cw = ch_width(char)
            if used + cw > width and i > start:
                # Prefer breaking at an earlier space when mid-ASCII-word.
                if last_space > start and char.isascii() and not char.isspace():
                    yield line[start:last_space].rstrip()
                    start = last_space + 1
                    while start < n and line[start] == " ":
                        start += 1
                    i = start
                    used = 0.0
                    last_space = -1
                    continue
                yield line[start:i]
                start = i
                used = 0.0
                last_space = -1
            if char == " ":
                last_space = i
            used += cw
            i += 1
        if start < n:
            yield line[start:]


def _entry_pages(entries, font):
    """Lay out each heading with its text. Repeat the source link on continuation pages."""
    blocks = []
    y = 115
    for label, pno, text in entries:
        lines = list(_lines(text, font, 487, 12)) or [""]
        start = 0
        while start < len(lines):
            # Keep short entries intact and leave at least two lines with a heading.
            room = (765 - y - 26) // 19 + 1
            remaining = len(lines) - start
            if blocks and (room < 2 or room < remaining <= 33):
                yield blocks
                blocks = []
                y = 115
                continue
            chunk = lines[start:start + room]
            blocks.append((y, label + ("   /   续" if start else ""), pno, chunk))
            start += len(chunk)
            y += 54 + len(chunk) * 19
    if blocks:
        yield blocks


def _attach_markdown(pdf, text: str) -> str:
    name = "My Notes.md"
    names = set(pdf.embfile_names())
    n = 1
    while name in names:
        n += 1
        name = f"My Notes ({n}).md"
    pdf.embfile_add(name, text.encode("utf-8"), filename=name, ufilename=name)
    return name


def append_sections(pdf, fz, doc, text, selected, graph) -> dict:
    nodes, edges = graph
    result = {"attachment": "", "appendix_pages": 0, "book_pages": 0,
              "summary_pages": 0, "knowledge_pages": 0, "knowledge_cards": len(nodes)}
    if not text.strip() and not selected and not nodes:
        return result
    original_pages = len(pdf)
    links = []
    # Subset fonts in the appendix alone. Preserve the source's bookmarks, links and fonts.
    with fz.open() as appendix:
        font = fz.Font("china-s")

        def new_page(title, section):
            page = appendix.new_page(width=595, height=842)
            page.draw_line((54, 84), (541, 84), color=RULE)
            page.insert_text((54, 802), f"PDF Reader    /    {section}    /    {len(appendix)}",
                             fontsize=10, color=(0.3, 0.4, 0.5))
            header = fz.TextWriter(page.rect)
            header.append((54, 62), title + "   /   " + section, font=font, fontsize=19)
            header.write_text(page, color=INK)
            return page

        if text.strip():
            result["attachment"] = _attach_markdown(pdf, text)
            lines = _lines(text, font, 487, 12)
            while batch := list(islice(lines, 35)):
                page = new_page("整书笔记", "My Notes")
                writer = fz.TextWriter(page.rect)
                for row, line in enumerate(batch):
                    if line:
                        writer.append((54, 116 + row * 19), line, font=font, fontsize=12)
                if any(batch):
                    writer.write_text(page, color=INK)
                result["book_pages"] += 1

        for key, title, section, entries in (
            ("summary_pages", "批注汇总", "Annotations", _annotation_entries(selected)),
            ("knowledge_pages", "知识卡片", "Knowledge", _knowledge_entries(nodes, edges)),
        ):
            for blocks in _entry_pages(entries, font):
                page = new_page(title, section)
                headings = fz.TextWriter(page.rect)
                body = fz.TextWriter(page.rect)
                for y, label, pno, lines in blocks:
                    if y > 115:
                        page.draw_line((54, y - 23), (541, y - 23), color=RULE, width=0.5)
                    headings.append((54, y), label, font=font, fontsize=13)
                    if 1 <= pno <= original_pages:
                        printed = one_line(format_book_page(pno, doc))
                        ref = f"PDF p. {pno}"
                        if printed != str(pno):
                            ref += "   /   书页 " + printed[:14]
                        x = 541 - font.text_length(ref, fontsize=11)
                        headings.append((x, y), ref, font=font, fontsize=11)
                        page.draw_line((x, y + 4), (541, y + 4), color=TEAL, width=0.5)
                        links.append((page.number, fz.Rect(x - 4, y - 15, 545, y + 6), pno - 1))
                    for row, line in enumerate(lines):
                        if line:
                            body.append((54, y + 26 + row * 19), line, font=font, fontsize=12)
                headings.write_text(page, color=TEAL)
                if any(any(lines) for _, _, _, lines in blocks):
                    body.write_text(page, color=INK)
                result[key] += 1
        appendix.subset_fonts()
        pdf.insert_pdf(appendix)
        result["appendix_pages"] = len(appendix)

    # Link after insertion so the target indices point into the original document.
    for idx, rect, target in links:
        pdf[original_pages + idx].insert_link(
            {"kind": fz.LINK_GOTO, "from": rect, "page": target, "to": fz.Point(0, 0)}
        )
    return result
