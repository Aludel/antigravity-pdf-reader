/*
 * Offline KaTeX + XSS-safe Markdown renderer & click-to-edit dual-mode editor.
 *
 * Pipeline:
 *  1. Protect fenced code blocks (```...```) and inline code (`...`) first.
 *  2. Render explicit \[...\] and \(...\) outside code before dollar delimiters.
 *  3. Extract display math ($$...$$) and inline math ($...$), rendering via
 *     globalThis.katex.renderToString when vendored, or a clean styled math fallback.
 *  4. Escape all remaining HTML, render Markdown blocks/inline formatting safely,
 *     and restore placeholders.
 */

const PLACEHOLDER_PREFIX = '\u0000M1PH';

function escapeHtml(raw) {
  return String(raw ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function safeUrl(raw) {
  const s = String(raw || '').trim();
  if (/^(https?:\/\/|mailto:|#)/i.test(s)) return s;
  return '';
}

function renderLatex(tex, displayMode) {
  const trimmed = String(tex || '').trim();
  if (!trimmed) return '';
  const katex = globalThis.katex;
  if (katex && typeof katex.renderToString === 'function') {
    try {
      const html = katex.renderToString(trimmed, {
        displayMode: Boolean(displayMode),
        throwOnError: false,
        strict: 'ignore',
        trust: false,
      });
      return displayMode
        ? `<div class="m1-math-block">${html}</div>`
        : `<span class="m1-math-inline">${html}</span>`;
    } catch {}
  }
  const escaped = escapeHtml(trimmed);
  return displayMode
    ? `<div class="m1-math-fallback m1-math-block"><code>${escaped}</code></div>`
    : `<span class="m1-math-fallback m1-math-inline"><code>${escaped}</code></span>`;
}

function renderInlineMarkdown(escapedLine, restorePlaceholders) {
  let s = escapedLine;
  const inlineSlots = [];
  const stashInline = (html) => {
    const idx = inlineSlots.length;
    inlineSlots.push(html);
    return `\u0001M1IL${idx}\u0001`;
  };
  const formatEmphasis = (text) => text
    // Highlight ==text==
    .replace(/==([^=\n]+)==/g, '<mark>$1</mark>')
    // Bold **text** and __text__ (word-boundary safe for underscores)
    .replace(/\*\*([^\n]+?)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^\w])__([^\n]+?)__(?=[^\w]|$)/g, '$1<strong>$2</strong>')
    // Italic *text* and _text_ (word-boundary safe so snake_case is preserved)
    .replace(/(^|[^*])\*([^*\n]+)\*(?!\*)/g, '$1<em>$2</em>')
    .replace(/(^|[^\w])_([^_\n]+)_(?=[^\w]|$)/g, '$1<em>$2</em>')
    // Strikethrough ~~text~~
    .replace(/~~([^~\n]+)~~/g, '<del>$1</del>');
  // Links [label](url): stash finished <a> tags before emphasis so underscores in href URLs stay intact
  s = s.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_, label, url) => {
    const href = safeUrl(url.replace(/&amp;/g, '&'));
    const renderedLabel = formatEmphasis(label);
    if (!href) return renderedLabel;
    return stashInline(`<a href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer">${renderedLabel}</a>`);
  });
  s = formatEmphasis(s);
  s = s.replace(/\u0001M1IL(\d+)\u0001/g, (_, n) => inlineSlots[Number(n)] ?? '');
  return restorePlaceholders(s);
}

const TABLE_SEP_RE = /^\s*\|?\s*:?-{1,}:?(?:\s*\|\s*:?-{1,}:?)*\s*\|?\s*$/;

function isTableSeparator(line) {
  const t = line.trim();
  return t.includes('|') && TABLE_SEP_RE.test(t);
}

// Note: inline code (`...`) and math ($...$, \(...\), $$...$$, \[...\]) have already been
// extracted into pipe-free placeholders before splitTableRow runs, so pipes inside math/code
// (e.g. $|q|$, $a | b$, `x|y`) never split table cells while currency ($50 | $60) stays split.
function splitTableRow(line) {
  let s = line.trim();
  if (s.startsWith('|')) s = s.slice(1);
  if (s.endsWith('|') && !s.endsWith('\\|')) s = s.slice(0, -1);
  const cells = [];
  let cur = '';
  for (let i = 0; i < s.length; i += 1) {
    if (s[i] === '\\' && s[i + 1] === '|') {
      cur += '|';
      i += 1;
    } else if (s[i] === '|') {
      cells.push(cur.trim());
      cur = '';
    } else {
      cur += s[i];
    }
  }
  cells.push(cur.trim());
  return cells;
}

function parseTableAlignments(sepLine) {
  return splitTableRow(sepLine).map((cell) => {
    const left = cell.startsWith(':');
    const right = cell.endsWith(':');
    if (left && right) return 'center';
    if (right) return 'right';
    return 'left';
  });
}

function isTableRow(line) {
  const t = line.trim();
  return t.includes('|') && !/^&gt;/.test(t);
}

function formatTaskItem(text) {
  const checked = /^\[[xX]\]\s+([\s\S]+)$/.exec(text);
  if (checked) return `<span class="md-check checked" aria-hidden="true">✓</span> ${checked[1]}`;
  const unchecked = /^\[\s\]\s+([\s\S]+)$/.exec(text);
  if (unchecked) return `<span class="md-check" aria-hidden="true">○</span> ${unchecked[1]}`;
  return text;
}

export function renderMdMath(src) {
  const raw = String(src ?? '').replace(/\r\n?/g, '\n');
  if (!raw.trim()) return '';

  const slots = [];
  const stash = (html) => {
    const idx = slots.length;
    slots.push(html);
    return `${PLACEHOLDER_PREFIX}${idx}\u0000`;
  };
  const restore = (text) => text.replace(/\u0000M1PH(\d+)\u0000/g, (_, n) => slots[Number(n)] ?? '');

  // 1. Protect fenced code blocks (``` or ~~~, any language tag, empty blocks, or unclosed streaming fence)
  let work = raw.replace(/(^|\n)[ \t]*(```|~~~)([^\n]*)(?:\n([\s\S]*?))?(?:\n[ \t]*\2[ \t]*(?=\n|$)|$)/g, (_, lead, _fence, rawLang, code = '') => {
    const lang = rawLang.trim().split(/\s+/)[0] || '';
    const safeLang = lang.replace(/[^a-zA-Z0-9_+-]/g, '');
    const cls = safeLang ? ` class="lang-${escapeHtml(safeLang)}"` : '';
    return `${lead}\n${stash(`<pre><code${cls}>${escapeHtml(code.replace(/\n$/, ''))}</code></pre>`)}\n`;
  });

  // 2. Protect inline code (double-backtick spans first, then single-backtick spans)
  work = work.replace(/``([^\n]+?)``/g, (_, code) => stash(`<code>${escapeHtml(code.trim())}</code>`));
  work = work.replace(/`([^`\n]+)`/g, (_, code) => stash(`<code>${escapeHtml(code)}</code>`));

  // 3. Protect escaped literal dollar signs (\$ -> $) outside code
  work = work.replace(/\\\$/g, () => stash('$'));

  // 4. Explicit LaTeX delimiters \[...\] and \(...\) outside code
  work = work.replace(/\\\[([\s\S]+?)\\\]/g, (_, expr) => `\n${stash(renderLatex(expr, true))}\n`);
  work = work.replace(/\\\(([\s\S]+?)\\\)/g, (m, expr) => {
    if (/\n\s*\n/.test(expr)) return m;
    return stash(renderLatex(expr, false));
  });

  // 5. Display math $$...$$ (wrapped with newlines so block renders cleanly even when inline with text)
  work = work.replace(/\$\$([\s\S]+?)\$\$/g, (_, expr) => `\n${stash(renderLatex(expr, true))}\n`);

  // 6. Inline math $...$ (avoid currency like $10 or spaces right after $)
  work = work.replace(/(^|[^\\$])\$(?!\s)([^$\n]+?)(?<!\s)\$(?!\$)/g, (m, pre, expr) => {
    if (/^\d+(?:[.,]\d+)?$/.test(expr.trim())) return m;
    return `${pre}${stash(renderLatex(expr, false))}`;
  });

  // 7. Block-level Markdown rendering on escaped text
  const lines = escapeHtml(work).split('\n');
  const out = [];
  const listStack = []; // [{ type: 'ul'|'ol', indent: number, liOpen: boolean }]
  let inQuote = false;
  let para = [];

  const flushPara = () => {
    if (!para.length) return;
    const joined = para.map((l) => renderInlineMarkdown(l, restore)).join('<br>');
    out.push(`<p>${joined}</p>`);
    para = [];
  };
  const closeListsTo = (minDepth = 0) => {
    while (listStack.length > minDepth) {
      const top = listStack.pop();
      if (top.liOpen) out.push('</li>');
      out.push(`</${top.type}>`);
    }
  };
  const closeQuote = () => {
    if (inQuote) { out.push('</blockquote>'); inQuote = false; }
  };

  for (let i = 0; i < lines.length; i += 1) {
    const rawLine = lines[i];
    const trimmed = rawLine.trim();
    if (!trimmed) {
      flushPara();
      closeListsTo(0);
      closeQuote();
      continue;
    }
    // Standalone placeholder block (fenced code or display math)
    if (/^\u0000M1PH\d+\u0000$/.test(trimmed)) {
      flushPara();
      closeListsTo(0);
      closeQuote();
      out.push(restore(trimmed));
      continue;
    }
    // Horizontal rule
    if (/^(?:-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      flushPara();
      closeListsTo(0);
      closeQuote();
      out.push('<hr>');
      continue;
    }
    // Headings h1-h6
    const hm = /^(#{1,6})\s+(.+)$/.exec(trimmed);
    if (hm) {
      flushPara();
      closeListsTo(0);
      closeQuote();
      const lvl = hm[1].length;
      out.push(`<h${lvl}>${renderInlineMarkdown(hm[2], restore)}</h${lvl}>`);
      continue;
    }
    // Blockquote (escaped > is &gt;)
    const qm = /^&gt;\s?(.*)$/.exec(trimmed);
    if (qm) {
      flushPara();
      closeListsTo(0);
      if (!inQuote) { out.push('<blockquote>'); inQuote = true; }
      const qBody = qm[1].trim();
      if (qBody) out.push(`<p>${renderInlineMarkdown(qBody, restore)}</p>`);
      continue;
    }
    closeQuote();

    // GFM Pipe Table (header + separator row + 0..N body rows)
    if (isTableRow(rawLine) && i + 1 < lines.length && isTableSeparator(lines[i + 1])) {
      const headers = splitTableRow(rawLine);
      const aligns = parseTableAlignments(lines[i + 1]);
      if (headers.length >= 1 && aligns.length >= 1) {
        flushPara();
        closeListsTo(0);
        const colCount = Math.max(headers.length, aligns.length);
        const ths = Array.from({ length: colCount }, (_, idx) => {
          const al = aligns[idx] || 'left';
          const cls = al !== 'left' ? ` class="md-align-${al}"` : '';
          return `<th${cls}>${renderInlineMarkdown(headers[idx] || '', restore)}</th>`;
        }).join('');
        const bodyRows = [];
        i += 2;
        while (i < lines.length && lines[i].trim() && isTableRow(lines[i])) {
          const cols = splitTableRow(lines[i]);
          const tds = Array.from({ length: colCount }, (_, idx) => {
            const al = aligns[idx] || 'left';
            const cls = al !== 'left' ? ` class="md-align-${al}"` : '';
            return `<td${cls}>${renderInlineMarkdown(cols[idx] || '', restore)}</td>`;
          }).join('');
          bodyRows.push(`<tr>${tds}</tr>`);
          i += 1;
        }
        i -= 1;
        out.push(`<table><thead><tr>${ths}</tr></thead><tbody>${bodyRows.join('')}</tbody></table>`);
        continue;
      }
    }

    // Nested unordered / ordered / task lists (child lists nest inside parent <li>)
    const lm = /^([ \t]*)(?:([-*+])|(\d+[.)]))\s+(.+)$/.exec(rawLine);
    if (lm) {
      flushPara();
      const indent = lm[1].replace(/\t/g, '  ').length;
      const type = lm[2] ? 'ul' : 'ol';
      const itemContent = formatTaskItem(lm[4].trim());
      while (listStack.length && indent < listStack[listStack.length - 1].indent) {
        closeListsTo(listStack.length - 1);
      }
      if (!listStack.length) {
        out.push(`<${type}>`);
        listStack.push({ type, indent, liOpen: false });
      } else if (indent > listStack[listStack.length - 1].indent) {
        if (!listStack[listStack.length - 1].liOpen) {
          out.push('<li>');
          listStack[listStack.length - 1].liOpen = true;
        }
        out.push(`<${type}>`);
        listStack.push({ type, indent, liOpen: false });
      } else if (listStack[listStack.length - 1].type !== type) {
        closeListsTo(listStack.length - 1);
        out.push(`<${type}>`);
        listStack.push({ type, indent, liOpen: false });
      } else if (listStack[listStack.length - 1].liOpen) {
        out.push('</li>');
        listStack[listStack.length - 1].liOpen = false;
      }
      out.push(`<li>${renderInlineMarkdown(itemContent, restore)}`);
      listStack[listStack.length - 1].liOpen = true;
      continue;
    }

    closeListsTo(0);
    para.push(trimmed);
  }
  flushPara();
  closeListsTo(0);
  closeQuote();

  return out.join('\n');
}

const BLOCKED_TAGS = new Set(['SCRIPT', 'IFRAME', 'OBJECT', 'EMBED', 'STYLE', 'LINK', 'META', 'BASE', 'FORM']);

function sanitizeDomTree(node, doc) {
  if (node.nodeType === 3) {
    return doc.createTextNode(node.nodeValue || '');
  }
  if (node.nodeType !== 1) return null;
  const tag = node.tagName.toUpperCase();
  if (BLOCKED_TAGS.has(tag)) return null;
  const clone = node.namespaceURI === 'http://www.w3.org/2000/svg' || node.namespaceURI === 'http://www.w3.org/1998/Math/MathML'
    ? doc.createElementNS(node.namespaceURI, node.localName)
    : doc.createElement(node.localName);
  for (const attr of Array.from(node.attributes || [])) {
    const name = attr.name.toLowerCase();
    const val = attr.value || '';
    if (name.startsWith('on') || name === 'srcdoc') continue;
    if ((name === 'href' || name === 'src' || name === 'xlink:href') && !safeUrl(val)) continue;
    clone.setAttribute(attr.name, val);
  }
  for (const child of Array.from(node.childNodes || [])) {
    const cleanChild = sanitizeDomTree(child, doc);
    if (cleanChild) clone.appendChild(cleanChild);
  }
  return clone;
}

/**
 * Safely render Markdown + LaTeX into `container` via DOMParser + node sanitization
 * and `replaceChildren()` (zero innerHTML / outerHTML / document.write).
 */
export function renderMdMathInto(container, src) {
  if (!container) return;
  const html = renderMdMath(src);
  if (!html) {
    container.replaceChildren();
    return;
  }
  const ownerDoc = container.ownerDocument || document;
  const parsed = new DOMParser().parseFromString(html, 'text/html');
  const frag = ownerDoc.createDocumentFragment();
  for (const child of Array.from(parsed.body.childNodes)) {
    const clean = sanitizeDomTree(child, ownerDoc);
    if (clean) frag.appendChild(clean);
  }
  container.replaceChildren(frag);
}

/**
 * Mount a click-to-edit dual-mode Markdown+KaTeX editor inside `container`.
 * - Default: rendered HTML preview (click or Edit button switches to source mode).
 * - Edit mode: textarea + live rendered preview strip; ⌘Enter/Ctrl+Enter saves, Esc cancels.
 */
export function mountDualModeEditor(container, {
  value = '',
  placeholder = 'Add a comment…',
  onSave,
  onCancel,
  onInput,
  draft,
  zh = false,
  autoEdit = false,
} = {}) {
  let current = String(value ?? '');
  let editing = Boolean(autoEdit || draft !== undefined);
  let source = draft ?? current;
  let saving = null;

  const renderView = () => {
    container.replaceChildren();
    container.classList.add('m1-dual-editor');
    if (!editing) {
      const preview = document.createElement('div');
      preview.className = 'm1-md-preview md';
      if (current.trim()) {
        renderMdMathInto(preview, current);
      } else {
        preview.classList.add('placeholder');
        preview.textContent = placeholder;
      }
      const edit = document.createElement('button');
      edit.type = 'button';
      edit.className = 'tbtn m1-edit';
      edit.textContent = zh ? '编辑' : 'Edit';
      const startEdit = () => {
        editing = true;
        renderView();
      };
      preview.addEventListener(current.trim() ? 'dblclick' : 'click', startEdit);
      edit.addEventListener('click', startEdit);
      container.append(preview, edit);
      return;
    }

    const wrap = document.createElement('div');
    wrap.className = 'm1-dual-edit-wrap';

    const ta = document.createElement('textarea');
    ta.className = 'pop-comment m1-dual-textarea';
    ta.rows = Math.max(3, Math.min(10, current.split('\n').length + 1));
    ta.value = source;
    ta.placeholder = placeholder;

    const live = document.createElement('div');
    live.className = 'm1-dual-live md';
    const updateLive = () => {
      const txt = ta.value;
      if (txt.trim()) {
        live.classList.remove('hidden');
        renderMdMathInto(live, txt);
      } else {
        live.classList.add('hidden');
        live.replaceChildren();
      }
    };
    ta.addEventListener('input', () => {
      source = ta.value;
      onInput?.(source);
      updateLive();
    });

    const actions = document.createElement('div');
    actions.className = 'm1-dual-actions';
    const btnCancel = document.createElement('button');
    btnCancel.type = 'button';
    btnCancel.className = 'ghost-btn small';
    btnCancel.textContent = zh ? '取消' : 'Cancel';
    const btnSave = document.createElement('button');
    btnSave.type = 'button';
    btnSave.className = 'primary-btn small';
    btnSave.textContent = zh ? '保存' : 'Save';

    const finishSave = () => {
      if (saving) return saving;
      ta.readOnly = btnSave.disabled = btnCancel.disabled = true;
      saving = Promise.resolve().then(() => onSave?.(source)).then(ok => {
        if (ok === false) return false;
        current = source;
        editing = false;
        renderView();
        return true;
      }).finally(() => {
        saving = null;
        ta.readOnly = btnSave.disabled = btnCancel.disabled = false;
      });
      return saving;
    };
    const finishCancel = () => {
      if (saving) return;
      source = current;
      editing = false;
      renderView();
      onCancel?.();
    };

    btnSave.addEventListener('click', finishSave);
    btnCancel.addEventListener('click', finishCancel);
    ta.addEventListener('keydown', (e) => {
      if (e.isComposing || e.keyCode === 229) return;
      if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
        e.stopPropagation();
        e.preventDefault();
        finishSave();
      } else if (e.key === 'Escape') {
        e.stopPropagation();
        e.preventDefault();
        finishCancel();
      }
    });

    actions.appendChild(btnCancel);
    actions.appendChild(btnSave);
    wrap.appendChild(ta);
    wrap.appendChild(live);
    wrap.appendChild(actions);
    container.appendChild(wrap);
    updateLive();
    if (container.isConnected) ta.focus();
  };

  renderView();
  return {
    getValue: () => source,
    setValue: (v) => { source = current = String(v ?? ''); renderView(); },
    startEdit: () => { editing = true; renderView(); },
  };
}
