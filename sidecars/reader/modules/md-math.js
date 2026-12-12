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
  // Links [label](url)
  s = s.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_, label, url) => {
    const href = safeUrl(url);
    if (!href) return label;
    return `<a href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer">${label}</a>`;
  });
  // Highlight ==text==
  s = s.replace(/==([^=\n]+)==/g, '<mark>$1</mark>');
  // Bold **text**
  s = s.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>');
  // Italic *text*
  s = s.replace(/(^|[^*])\*([^*\n]+)\*(?!\*)/g, '$1<em>$2</em>');
  // Strikethrough ~~text~~
  s = s.replace(/~~([^~\n]+)~~/g, '<del>$1</del>');
  return restorePlaceholders(s);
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

  // 1. Protect fenced code blocks
  let work = raw.replace(/```([a-zA-Z0-9_-]*)\n([\s\S]*?)```/g, (_, lang, code) => {
    const cls = lang ? ` class="lang-${escapeHtml(lang)}"` : '';
    return stash(`<pre><code${cls}>${escapeHtml(code.replace(/\n$/, ''))}</code></pre>`);
  });

  // 2. Protect inline code
  work = work.replace(/`([^`\n]+)`/g, (_, code) => stash(`<code>${escapeHtml(code)}</code>`));

  // Explicit delimiters are unambiguous, even for numeric expressions.
  work = work.replace(/\\\[([\s\S]+?)\\\]/g, (_, expr) => '\n' + stash(renderLatex(expr, true)) + '\n');
  work = work.replace(/\\\((.+?)\\\)/g, (_, expr) => stash(renderLatex(expr, false)));

  // 4. Extract display math $$...$$
  work = work.replace(/\$\$([\s\S]+?)\$\$/g, (_, expr) => stash(renderLatex(expr, true)));

  // 5. Extract inline math $...$ (avoid currency like $10 or spaces right after $)
  work = work.replace(/(^|[^\\$])\$(?!\s)([^$\n]+?)(?<!\s)\$(?!\$)/g, (m, pre, expr) => {
    if (/^\d+(?:[.,]\d+)?$/.test(expr.trim())) return m;
    return `${pre}${stash(renderLatex(expr, false))}`;
  });

  // 6. Block-level Markdown rendering on escaped text
  const lines = escapeHtml(work).split('\n');
  const out = [];
  let inUl = false;
  let inOl = false;
  let inQuote = false;
  let para = [];

  const flushPara = () => {
    if (!para.length) return;
    const joined = para.map((l) => renderInlineMarkdown(l, restore)).join('<br>');
    out.push(`<p>${joined}</p>`);
    para = [];
  };
  const closeLists = () => {
    if (inUl) { out.push('</ul>'); inUl = false; }
    if (inOl) { out.push('</ol>'); inOl = false; }
  };
  const closeQuote = () => {
    if (inQuote) { out.push('</blockquote>'); inQuote = false; }
  };

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) {
      flushPara();
      closeLists();
      closeQuote();
      continue;
    }
    // Standalone placeholder block (fenced code or display math)
    if (/^\u0000M1PH\d+\u0000$/.test(trimmed)) {
      flushPara();
      closeLists();
      closeQuote();
      out.push(restore(trimmed));
      continue;
    }
    // Headings
    const hm = /^(#{1,4})\s+(.+)$/.exec(trimmed);
    if (hm) {
      flushPara();
      closeLists();
      closeQuote();
      const lvl = hm[1].length;
      out.push(`<h${lvl}>${renderInlineMarkdown(hm[2], restore)}</h${lvl}>`);
      continue;
    }
    // Blockquote (escaped > is &gt;)
    const qm = /^&gt;\s?(.*)$/.exec(trimmed);
    if (qm) {
      flushPara();
      closeLists();
      if (!inQuote) { out.push('<blockquote>'); inQuote = true; }
      out.push(`<p>${renderInlineMarkdown(qm[1], restore)}</p>`);
      continue;
    }
    closeQuote();
    // Unordered list
    const ulm = /^[-*+]\s+(.+)$/.exec(trimmed);
    if (ulm) {
      flushPara();
      if (inOl) { out.push('</ol>'); inOl = false; }
      if (!inUl) { out.push('<ul>'); inUl = true; }
      out.push(`<li>${renderInlineMarkdown(ulm[1], restore)}</li>`);
      continue;
    }
    // Ordered list
    const olm = /^\d+\.\s+(.+)$/.exec(trimmed);
    if (olm) {
      flushPara();
      if (inUl) { out.push('</ul>'); inUl = false; }
      if (!inOl) { out.push('<ol>'); inOl = true; }
      out.push(`<li>${renderInlineMarkdown(olm[1], restore)}</li>`);
      continue;
    }
    closeLists();
    para.push(trimmed);
  }
  flushPara();
  closeLists();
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
