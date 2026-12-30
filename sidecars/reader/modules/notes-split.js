/*
 * Half-screen Typora-like notes split panel & bidirectional My Notes sync.
 *
 * Tabs:
 *   - `page`: Current page's structured `kind: "note"` (SQLite `annotations` -> `## Page X`).
 *   - `book`: Book-level freeform notes mapped 1:1 to `<!-- My Notes:start --> ... <!-- My Notes:end -->`.
 *
 * Modes:
 *   - `edit`: Markdown + LaTeX source editor.
 *   - `split`: Live side-by-side Markdown + offline KaTeX preview.
 *   - `overview`: Read-only full `<book>.md` preview.
 *
 * Security: Never uses `.innerHTML` / `.outerHTML` / `document.write`. All rendered
 * Markdown/KaTeX passes through `renderMdMathInto()`.
 */

import { emit, on } from './bus.js';
import { M1State, setLang, tr } from './state.js';
import { notesMyApi, fetchCaptureObjectUrl } from './api.js';
import { renderMdMathInto } from './md-math.js';

const overviewThumbCache = new Map();

function releaseOverviewThumb(rel, entry) {
  overviewThumbCache.delete(rel);
  if (entry.url) URL.revokeObjectURL(entry.url);
}

function clearOverviewThumbs() {
  for (const [rel, entry] of overviewThumbCache) releaseOverviewThumb(rel, entry);
  $('ns-overview')?.replaceChildren();
}

function overviewThumb(rel) {
  const cached = overviewThumbCache.get(rel);
  if (cached) return cached;
  const entry = { url: null, loading: null };
  overviewThumbCache.set(rel, entry);
  entry.loading = fetchCaptureObjectUrl(rel).then(url => {
    if (overviewThumbCache.get(rel) !== entry) {
      URL.revokeObjectURL(url);
      return null;
    }
    entry.url = url;
    return url;
  }).catch(() => {
    if (overviewThumbCache.get(rel) === entry) overviewThumbCache.delete(rel);
    return null;
  });
  return entry;
}

const SPLIT_WIDTH_KEY = 'pdf_reader_notes_split_width_pct';
const DEFAULT_WIDTH_PCT = 44;
const MIN_WIDTH_PCT = 30;
const MAX_WIDTH_PCT = 65;
const AUTOSAVE_DEBOUNCE_MS = 800;
// Match Python's Unicode code point limit, not UTF-16 code units.
const MAX_PAGE_NOTE_CHARS = 20_000;

const NS = {
  open: false,
  tab: 'page', // 'page' | 'book'
  mode: 'split', // 'edit' | 'split' | 'overview'
  docId: '',
  page: 1,

  // Tab 1: Current Page Note
  pageNoteId: null,
  pageText: '',
  pageDirty: false,
  saving: null,
  selectionSeq: 0,

  // Tab 2: Book Notes (My Notes)
  bookText: '',
  bookFullMd: '',
  bookDirty: false,
  diskText: '',
  diskVersion: '',
  bookLoaded: false,
  bookVersion: '',
  draftVersion: 0,
  hasDraft: false,
  externalConflict: null,

  // UI / timers
  syncStatus: 'idle', // 'idle' | 'saving' | 'draft' | 'synced' | 'external' | 'conflict' | 'error'
  saveTimer: null,
  leaveWarning: false,
  resizing: false,
  loadSeq: 0,
  widthPct: DEFAULT_WIDTH_PCT,
};

function $(id) {
  return document.getElementById(id);
}

function bridge() {
  return window.__pdfReaderBridge || null;
}

function toast(msg) {
  bridge()?.toast?.(msg);
}

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

function loadSavedWidthPct() {
  try {
    const raw = window.localStorage?.getItem(SPLIT_WIDTH_KEY);
    if (raw) {
      const n = Number(raw);
      if (Number.isFinite(n)) return clamp(n, MIN_WIDTH_PCT, MAX_WIDTH_PCT);
    }
  } catch {}
  return DEFAULT_WIDTH_PCT;
}

function saveWidthPct(pct) {
  try {
    window.localStorage?.setItem(SPLIT_WIDTH_KEY, String(Math.round(pct * 10) / 10));
  } catch {}
}

function applyWidthPct(pct) {
  NS.widthPct = clamp(pct, MIN_WIDTH_PCT, MAX_WIDTH_PCT);
  const stage = $('stage');
  if (stage) stage.style.setProperty('--notes-split-width', `${NS.widthPct}%`);
  const value = String(Math.round(NS.widthPct * 10) / 10);
  const resizer = $('split-resizer');
  resizer?.setAttribute('aria-valuenow', value);
  resizer?.setAttribute('aria-valuetext', `${value}%`);
}

function clearSaveTimer() {
  if (NS.saveTimer) {
    clearTimeout(NS.saveTimer);
    NS.saveTimer = null;
  }
}

function formatPageLabel(page) {
  const b = bridge();
  const bp = b && typeof b.bookPageFor === 'function' ? b.bookPageFor(page) : null;
  if (bp && bp !== String(page)) {
    return tr(`Page ${page} (Book ${bp})`, `第 ${page} 页 (书 ${bp})`);
  }
  return tr(`Page ${page}`, `第 ${page} 页`);
}

function pageNotes() {
  return (bridge()?.items || []).filter(it => it.kind === 'note' && Number(it.page) === NS.page);
}

function renderPagePicker() {
  const picker = $('ns-page-note');
  if (!picker) return;
  const items = pageNotes();
  picker.classList.toggle('hidden', NS.tab !== 'page' || NS.mode === 'overview' || items.length < 2);
  picker.setAttribute('aria-label', tr('Page note', '本页笔记'));
  picker.replaceChildren(...items.map((it, i) => {
    const option = document.createElement('option');
    option.value = it.id;
    option.textContent = (i + 1) + '. ' + String(it.comment || '').slice(0, 48);
    return option;
  }));
  picker.value = NS.pageNoteId || '';
}

function bookSaveStatus() {
  if (NS.hasDraft) return 'draft';
  return bridge()?.markdownPending ? 'pending' : 'synced';
}

function setSyncStatus(status) {
  NS.syncStatus = status;
  renderStatusBar();
}

function pageNoteTooLong(text) {
  if (text.length <= MAX_PAGE_NOTE_CHARS) return false;
  let count = 0;
  for (const _ of text) {
    if (++count > MAX_PAGE_NOTE_CHARS) return true;
  }
  return false;
}

function pageNoteLengthMessage() {
  return tr('Not saved · page notes are limited to 20,000 characters',
    '未保存 · 单页笔记最多 20,000 字符');
}

function warnUnsavedNotes(event) {
  // This only warns; unload events cannot reliably finish an autosave.
  if (!(NS.pageDirty || NS.bookDirty || NS.saving)) return;
  event.preventDefault();
  event.returnValue = '';
}

function renderStatusBar() {
  const shouldWarn = Boolean(NS.pageDirty || NS.bookDirty || NS.saving);
  if (shouldWarn !== NS.leaveWarning) {
    if (shouldWarn) window.addEventListener?.('beforeunload', warnUnsavedNotes);
    else window.removeEventListener?.('beforeunload', warnUnsavedNotes);
    NS.leaveWarning = shouldWarn;
  }
  const badge = $('ns-status-badge');
  const confirmBtn = $('ns-confirm-btn');
  const hint = $('ns-shortcut-hint');
  if (badge) {
    badge.className = 'ns-status';
    let text = '';
    if (NS.tab === 'page' && NS.pageDirty && pageNoteTooLong(NS.pageText)) {
      text = pageNoteLengthMessage();
      badge.classList.add('is-conflict');
    } else if (NS.syncStatus === 'pending') {
      text = tr('Saved locally · Markdown pending', '已保存到本地 · Markdown 待同步');
      badge.classList.add('is-draft');
    } else if (NS.syncStatus === 'dirty') {
      text = tr('Unsaved', '未保存');
    } else if (NS.syncStatus === 'saving') {
      text = tr('Saving…', '保存中…');
      badge.classList.add('is-saving');
    } else if (NS.syncStatus === 'draft') {
      text = tr('Draft saved', '草稿已保存');
      badge.classList.add('is-draft');
    } else if (NS.syncStatus === 'synced') {
      text = tr('File synced', '文件已同步');
      badge.classList.add('is-synced');
    } else if (NS.syncStatus === 'external') {
      text = tr('External update detected', '检测到外部更新');
      badge.classList.add('is-external');
    } else if (NS.syncStatus === 'conflict') {
      text = tr('Sync conflict', '同步冲突');
      badge.classList.add('is-conflict');
    } else if (NS.syncStatus === 'error') {
      text = tr('Save failed', '保存失败');
      badge.classList.add('is-conflict');
    } else {
      text = tr('Ready', '就绪');
    }
    badge.textContent = text;
    badge.title = text;
  }

  if (confirmBtn) {
    const showConfirm = NS.hasDraft || bridge()?.markdownPending;
    confirmBtn.classList.toggle('hidden', !showConfirm);
    confirmBtn.disabled = NS.syncStatus === 'saving' || Boolean(NS.externalConflict);
    confirmBtn.textContent = tr('Review merge', '查看合并稿');
  }
  if (hint) {
    hint.textContent = tr('⌘B Bold · ⌘I Italic · ⌘M Math · ⌘S Save', '⌘B 加粗 · ⌘I 斜体 · ⌘M 公式 · ⌘S 保存');
  }
}

function renderConflictBanner() {
  const banner = $('ns-conflict-banner');
  const msg = $('ns-conflict-msg');
  const reloadBtn = $('ns-conflict-reload');
  const overwriteBtn = $('ns-conflict-overwrite');
  if (!banner) return;

  const show = NS.tab === 'book' && Boolean(NS.externalConflict);
  banner.classList.toggle('hidden', !show);
  if (!show) return;

  const comparison = $('ns-conflict-comparison');
  const reason = NS.externalConflict.reason || 'external_modified';
  const newerDraft = reason === 'stale_draft_version' && NS.externalConflict.draft_text != null;
  if (comparison) {
    comparison.textContent = newerDraft ? NS.externalConflict.draft_text : NS.externalConflict.external_my_notes ?? NS.diskText;
  }
  if (msg) {
    if (newerDraft) {
      msg.textContent = tr(
        'Another window updated the draft. Load that draft or replace it with your editor text.',
        '另一窗口更新了草稿。可载入下方草稿，或用当前编辑内容替换它。',
      );
    } else if (reason === 'missing_markers') {
      msg.textContent = tr(
        'Restore the My Notes markers in the external file, then reload or retry.',
        '请在外部文件中恢复 My Notes 起止标记，再重载或重试。',
      );
    } else {
      msg.textContent = tr(
        'The Markdown file was modified externally (e.g. in Typora). Reload external changes or keep your text in a draft.',
        'Markdown 文件已在外部（如 Typora）修改。请选择重载外部内容，或将当前编辑内容保存为草稿。',
      );
    }
  }
  if (reloadBtn) reloadBtn.textContent = newerDraft ? tr('Load latest draft', '载入最新草稿') : tr('Reload External', '重载外部版本');
  if (overwriteBtn) {
    overwriteBtn.textContent = reason === 'missing_markers' ? tr('Retry', '重试') : tr('Use editor text', '使用编辑内容');
  }
}

function renderLivePreview() {
  const preview = $('ns-preview');
  if (!preview || NS.mode !== 'split') return;
  const src = NS.tab === 'page' ? NS.pageText : NS.bookText;
  if (!src.trim()) {
    const empty = document.createElement('div');
    empty.className = 'ns-preview-empty';
    empty.textContent = tr('Live Markdown + KaTeX preview…', 'Markdown + KaTeX 实时预览…');
    preview.replaceChildren(empty);
    return;
  }
  renderMdMathInto(preview, src);
}

function renderOverview() {
  const overview = $('ns-overview');
  if (!overview || !NS.open || NS.mode !== 'overview') return;
  if (!NS.bookFullMd.trim()) {
    clearOverviewThumbs();
    const empty = document.createElement('div');
    empty.className = 'ns-preview-empty';
    empty.textContent = tr('No notes in this book yet.', '本书暂无笔记内容。');
    overview.replaceChildren(empty);
    return;
  }
  renderMdMathInto(overview, NS.bookFullMd);
  if (typeof overview.querySelectorAll !== 'function') return;
  const docId = NS.docId;
  const references = [...overview.querySelectorAll('.md-img-ref[data-capture]')].flatMap(ref => {
    const file = ref.getAttribute('data-capture');
    return file ? [[ref, '.pdfnotes/captures/' + file]] : [];
  });
  const visible = new Set(references.map(([, rel]) => rel));
  for (const [rel, entry] of overviewThumbCache) {
    if (!visible.has(rel)) releaseOverviewThumb(rel, entry);
  }
  for (const [ref, rel] of references) {
    const mountImg = url => {
      if (!url || !ref.isConnected || NS.docId !== docId || !NS.open || NS.mode !== 'overview') return;
      const img = document.createElement('img');
      img.className = 'ns-overview-img';
      img.alt = ref.textContent || tr('Area capture', '区域截图');
      img.src = url;
      ref.replaceWith(img);
    };
    const thumbnail = overviewThumb(rel);
    if (thumbnail.url) mountImg(thumbnail.url);
    else thumbnail.loading.then(mountImg);
  }
}

function syncTabsAndModesUi() {
  const tabPage = $('ns-tab-page');
  const tabBook = $('ns-tab-book');
  const modeEdit = $('ns-mode-edit');
  const modeSplit = $('ns-mode-split');
  const modeOverview = $('ns-mode-overview');
  const typoraBtn = $('ns-typora');
  const closeBtn = $('ns-close');
  const body = $('ns-body');
  const editorWrap = $('ns-editor-wrap');
  const previewWrap = $('ns-preview-wrap');
  const overviewWrap = $('ns-overview-wrap');
  const ta = $('ns-textarea');

  $('notes-split')?.setAttribute('aria-label', tr('Notes panel', '笔记面板'));
  $('ns-tabs')?.setAttribute('aria-label', tr('Note scope', '笔记范围'));
  $('ns-modes')?.setAttribute('aria-label', tr('View mode', '视图模式'));
  $('split-resizer')?.setAttribute('aria-label', tr('Notes panel width', '笔记面板宽度'));
  const selected = NS.tab === 'page' ? tabPage : tabBook;
  // A refresh must not move the tab stop away from a pending keyboard choice.
  const focused = document.activeElement;
  const tabStop = focused === tabPage || focused === tabBook ? focused : selected;
  if (tabPage) {
    tabPage.textContent = formatPageLabel(NS.page);
    tabPage.tabIndex = tabStop === tabPage ? 0 : -1;
    tabPage.classList.toggle('active', NS.tab === 'page');
    tabPage.setAttribute('aria-selected', String(NS.tab === 'page'));
  }
  if (tabBook) {
    tabBook.textContent = tr('Book Notes', '全书笔记');
    tabBook.tabIndex = tabStop === tabBook ? 0 : -1;
    tabBook.classList.toggle('active', NS.tab === 'book');
    tabBook.setAttribute('aria-selected', String(NS.tab === 'book'));
  }
  if (modeEdit) {
    modeEdit.textContent = tr('Edit', '编辑');
    modeEdit.classList.toggle('active', NS.mode === 'edit');
  }
  if (modeSplit) {
    modeSplit.textContent = tr('Split', '双栏');
    modeSplit.classList.toggle('active', NS.mode === 'split');
  }
  if (modeOverview) {
    modeOverview.textContent = tr('Overview', '总览');
    modeOverview.classList.toggle('active', NS.mode === 'overview');
  }
  if (typoraBtn) {
    const pending = NS.hasDraft || Boolean(bridge()?.markdownPending);
    typoraBtn.classList.toggle('has-pending', pending);
    typoraBtn.title = pending
      ? tr('Open Notes file (unmerged draft pending)', '打开笔记原文件（尚有待合并草稿）')
      : bridge()?.typora
        ? tr('Open Notes in Typora', '在 Typora 中打开笔记')
        : tr('Open Notes Markdown', '打开笔记 Markdown');
    typoraBtn.textContent = bridge()?.typora ? 'Typora' : 'MD';
  }
  if (closeBtn) {
    closeBtn.title = tr('Close notes panel (Esc)', '关闭笔记面板 (Esc)');
    closeBtn.setAttribute('aria-label', closeBtn.title);
  }

  if (body) {
    body.setAttribute('aria-labelledby', selected.id);
    body.classList.toggle('mode-edit', NS.mode === 'edit');
    body.classList.toggle('mode-split', NS.mode === 'split');
    body.classList.toggle('mode-overview', NS.mode === 'overview');
  }
  if (editorWrap) editorWrap.classList.toggle('hidden', NS.mode === 'overview');
  if (previewWrap) previewWrap.classList.toggle('hidden', NS.mode !== 'split');
  if (overviewWrap) overviewWrap.classList.toggle('hidden', NS.mode !== 'overview');

  if (ta) {
    ta.disabled = NS.tab === 'book' ? !NS.bookLoaded : bridge()?.itemsReady === false;
    ta.placeholder = NS.tab === 'page'
      ? tr(
        'Write takeaways, formulas ($...$ or $$...$$), or questions for this page…',
        '记录本页要点、公式（$...$ 或 $$...$$）或疑问…',
      )
      : tr(
        'Write book notes here. Review the draft before merging into an existing Markdown file…',
        '撰写全书笔记。已有 Markdown 文件时，请核对草稿后手动合并…',
      );
  }

  renderPagePicker();
  renderStatusBar();
  renderConflictBanner();
  if (NS.mode === 'split') renderLivePreview();
  if (NS.mode === 'overview') renderOverview();
}

function loadPageNoteIntoEditor() {
  if (NS.pageDirty || NS.tab !== 'page') return;
  NS.page = M1State.page;
  const items = pageNotes();
  const item = items.find(it => it.id === NS.pageNoteId) || items[0];
  NS.pageNoteId = item?.id ?? null;
  NS.pageEditVersion = item?.edit_version;
  NS.pageText = String(item?.comment || '');
  const ta = $('ns-textarea');
  if (ta && ta.value !== NS.pageText) ta.value = NS.pageText;
  NS.syncStatus = bridge()?.markdownPending ? 'pending' : item ? 'synced' : 'idle';
  syncTabsAndModesUi();
}

async function loadBookNotes(docId, { external = false, discard = false } = {}) {
  if (!docId || (!discard && (NS.bookDirty || NS.externalConflict))) return false;
  const seq = ++NS.loadSeq;
  const current = () => seq === NS.loadSeq && docId === NS.docId;
  try {
    const res = await notesMyApi.read(docId);
    if (!current()) return false;
    const changed = NS.bookLoaded && NS.diskVersion !== res.my_notes_version;
    NS.bookFullMd = String(res.proposed_md || res.full_md || '');
    NS.bookVersion = String(res.my_notes_version || '');
    NS.draftVersion = Number(res.draft_version || 0);
    NS.diskVersion = NS.bookVersion;
    NS.diskText = String(res.my_notes || '');
    NS.hasDraft = Boolean(res.draft_path && typeof res.draft_text === 'string');
    if (bridge()) bridge().markdownPending = NS.hasDraft || Boolean(res.markdown_pending);
    const recoverDraft = NS.hasDraft && (!discard || NS.externalConflict?.reason === 'stale_draft_version');
    NS.bookText = recoverDraft ? res.draft_text : NS.diskText;
    // A recovered draft must still compare against its original disk version.
    if (recoverDraft && res.base_my_notes_version) {
      NS.bookVersion = res.base_my_notes_version;
    }
    NS.bookDirty = false;
    NS.bookLoaded = true;
    NS.externalConflict = null;
    if (res.md_sig) M1State.mdSig = res.md_sig;
    if (NS.tab === 'book') {
      const ta = $('ns-textarea');
      if (ta && ta.value !== NS.bookText) ta.value = NS.bookText;
      NS.syncStatus = external && changed ? 'external' : bookSaveStatus();
    }
    syncTabsAndModesUi();
    return true;
  } catch (err) {
    if (current()) {
      toast(err?.message || String(err));
      if (NS.tab === 'book') setSyncStatus('error');
    }
    return false;
  }
}

async function writePageSnapshot() {
  const b = bridge();
  const { page, pageNoteId: id, pageText: text } = NS;
  if (pageNoteTooLong(text)) return false;
  if (text.trim()) {
    const payload = { kind: 'note', page, comment: text };
    if (id) {
      payload.id = id;
      if (NS.pageEditVersion) payload.edit_version = NS.pageEditVersion;
    }
    const saved = await b.saveItem(payload);
    if (!saved?.id) return false;
    NS.pageNoteId = saved.id;
    NS.pageEditVersion = saved.edit_version;
    b.afterItemsChanged?.();
    if (saved.comment !== text) {
      // A stale bridge may still truncate. Keep the full editor text dirty
      // and use the returned ID/version for a later corrected write.
      throw new Error(tr('The saved note differs from your text. Your draft is still open.',
        '保存结果与输入不同，完整草稿仍保留在编辑器中。'));
    }
  } else if (id) {
    if (!await b.deleteItems([id], NS.pageEditVersion)) return false;
    NS.pageNoteId = null;
  }
  NS.bookLoaded = false;
  NS.pageDirty = NS.pageText !== text;
  return true;
}

async function writeBookSnapshot(force) {
  const { docId, bookText: text } = NS;
  let version = NS.bookVersion;
  let draft = NS.draftVersion;
  if (force) {
    // Bind the decision to the version shown in the banner. Another edit
    // between preview and click must trigger a new conflict.
    version = NS.externalConflict.my_notes_version ?? NS.diskVersion;
    draft = NS.externalConflict.draft_version ?? NS.draftVersion;
  }
  const res = await notesMyApi.write(docId, text, version, draft);
  if (res.conflict && !res.markdown_pending) {
    NS.externalConflict = res;
    return false;
  }
  if (res.conflict && NS.diskVersion !== res.my_notes_version) {
    toast(tr('External changes detected. Draft saved for review.', '外部文件已修改，草稿已保存，请查看合并稿。'));
  }
  NS.draftVersion = res.draft_version;
  NS.hasDraft = Boolean(res.draft_path);
  // Another annotation can be pending even when the book text reached disk.
  NS.bookVersion = NS.hasDraft ? version : res.my_notes_version;
  if (bridge()) bridge().markdownPending = NS.hasDraft || Boolean(res.markdown_pending);
  NS.diskText = NS.hasDraft ? res.external_my_notes : text;
  NS.diskVersion = res.my_notes_version;
  if (res.md_sig) M1State.mdSig = res.md_sig;
  NS.bookDirty = NS.bookText !== text;
  NS.externalConflict = null;
  return true;
}

// All navigation and export paths join the same write. Keep the old page
// bound until its last edit succeeds, including edits made during the POST.
async function drainNotes({ force = false } = {}) {
  setSyncStatus('saving');
  try {
    while (NS.pageDirty || NS.bookDirty || force) {
      if (NS.pageDirty) {
        if (!await writePageSnapshot()) return false;
      } else {
        if (!await writeBookSnapshot(force)) return false;
        force = false;
      }
    }
    return true;
  } catch (err) {
    toast(err?.message || String(err));
    return false;
  }
}

function saveNotes(options = {}) {
  clearSaveTimer();
  if (NS.saving) return NS.saving;
  if (NS.externalConflict && !options.force) return Promise.resolve(false);
  if (!NS.pageDirty && !NS.bookDirty && !options.force) return Promise.resolve(true);
  ++NS.loadSeq;
  NS.saving = drainNotes(options).then(ok => {
    clearSaveTimer();
    NS.saving = null;
    if (ok && NS.tab === 'page' && !NS.pageDirty) {
      loadPageNoteIntoEditor();
    } else {
      NS.syncStatus = NS.externalConflict ? 'conflict' : !ok ? 'error' : bookSaveStatus();
      syncTabsAndModesUi();
    }
    return ok;
  });
  return NS.saving;
}

export async function flushNotes() {
  const ok = await saveNotes();
  if (!ok && !NS.open) openNotesSplit(NS.tab);
  return ok;
}

function scheduleAutosave() {
  clearSaveTimer();
  NS.saveTimer = setTimeout(() => saveNotes(), AUTOSAVE_DEBOUNCE_MS);
}

function wrapSelection(textarea, prefix, suffix, placeholder) {
  const start = textarea.selectionStart ?? 0;
  const end = textarea.selectionEnd ?? start;
  const val = textarea.value;
  const selected = val.slice(start, end) || placeholder;
  const next = val.slice(0, start) + prefix + selected + suffix + val.slice(end);
  textarea.value = next;
  const selStart = start + prefix.length;
  const selEnd = selStart + selected.length;
  textarea.setSelectionRange(selStart, selEnd);
  textarea.focus();
  onTextareaInput();
}

function onTextareaInput() {
  const ta = $('ns-textarea');
  if (!ta || ta.disabled) return;
  ++NS.loadSeq;
  if (NS.tab === 'page') {
    NS.pageText = ta.value;
    NS.pageDirty = true;
  } else {
    NS.bookText = ta.value;
    NS.bookDirty = true;
  }
  renderLivePreview();
  if (!NS.externalConflict && !NS.saving) setSyncStatus('dirty');
  if (NS.tab === 'page' && pageNoteTooLong(NS.pageText)) clearSaveTimer();
  else scheduleAutosave();
}

function onTextareaKeydown(e) {
  if (e.isComposing || e.keyCode === 229) return;
  const mod = e.metaKey || e.ctrlKey;
  if (e.key === 'Escape') {
    e.preventDefault();
    e.stopPropagation();
    closeNotesSplit();
    return;
  }
  if (!mod) return;
  const k = e.key.toLowerCase();
  const ta = $('ns-textarea');
  if (!ta || ta.disabled) return;
  if (k === 'b') {
    e.preventDefault();
    wrapSelection(ta, '**', '**', tr('bold', '加粗'));
  } else if (k === 'i') {
    e.preventDefault();
    wrapSelection(ta, '*', '*', tr('italic', '斜体'));
  } else if (k === 'm') {
    e.preventDefault();
    wrapSelection(ta, '\n$$\n', '\n$$\n', 'E = mc^2');
  } else if (k === 's') {
    e.preventDefault();
    flushNotes();
  }
}

async function switchTab(target, noteId = null, focusEditor = true) {
  const seq = ++NS.selectionSeq;
  if (target !== NS.tab || noteId) {
    if (!await flushNotes() || seq !== NS.selectionSeq) return;
    NS.tab = target;
    if (noteId) NS.pageNoteId = noteId;
  }
  if (NS.mode === 'overview') {
    clearOverviewThumbs();
    NS.mode = 'split';
  }
  const ta = $('ns-textarea');
  if (NS.tab === 'page') {
    if (!NS.pageDirty) loadPageNoteIntoEditor();
    else syncTabsAndModesUi();
  } else {
    if (ta) ta.value = NS.bookText;
    if (!NS.bookDirty && !NS.externalConflict && !NS.saving) {
      NS.syncStatus = !NS.bookLoaded ? 'idle' : bookSaveStatus();
    }
    syncTabsAndModesUi();
    if (!NS.bookLoaded) await loadBookNotes(NS.docId);
  }
  if (focusEditor) requestAnimationFrame(() => {
    if (NS.open && seq === NS.selectionSeq) ta?.focus({ preventScroll: true });
  });
}

async function switchMode(target) {
  const seq = ++NS.selectionSeq;
  if (target === 'overview') {
    if (!await flushNotes() || seq !== NS.selectionSeq) return;
    if (!await loadBookNotes(NS.docId) || seq !== NS.selectionSeq) return;
  }
  if (NS.mode === 'overview' && target !== 'overview') clearOverviewThumbs();
  NS.mode = target;
  syncTabsAndModesUi();
  if (target !== 'overview') $('ns-textarea')?.focus();
}

function bindResizer() {
  const resizer = $('split-resizer');
  const stage = $('stage');
  if (!resizer || !stage) return;
  resizer.setAttribute('aria-valuemin', String(MIN_WIDTH_PCT));
  resizer.setAttribute('aria-valuemax', String(MAX_WIDTH_PCT));

  resizer.addEventListener('pointerdown', (e) => {
    if (stage.classList.contains('split-vertical')) return;
    e.preventDefault();
    NS.resizing = true;
    document.body.classList.add('ns-resizing');
    try {
      resizer.setPointerCapture(e.pointerId);
    } catch {}
  });

  resizer.addEventListener('pointermove', (e) => {
    if (!NS.resizing || stage.classList.contains('split-vertical')) return;
    const rect = stage.getBoundingClientRect();
    if (rect.width <= 0) return;
    const pct = ((rect.right - e.clientX) / rect.width) * 100;
    applyWidthPct(pct);
  });

  const endResize = (e) => {
    if (!NS.resizing) return;
    NS.resizing = false;
    document.body.classList.remove('ns-resizing');
    try {
      if (e && e.pointerId !== undefined) resizer.releasePointerCapture(e.pointerId);
    } catch {}
    saveWidthPct(NS.widthPct);
  };
  resizer.addEventListener('pointerup', endResize);
  resizer.addEventListener('pointercancel', endResize);

  resizer.addEventListener('keydown', (e) => {
    if (e.isComposing || e.keyCode === 229 || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
    if (stage.classList.contains('split-vertical')) return;
    if (e.key === 'ArrowLeft') {
      e.preventDefault();
      applyWidthPct(NS.widthPct + 2);
      saveWidthPct(NS.widthPct);
    } else if (e.key === 'ArrowRight') {
      e.preventDefault();
      applyWidthPct(NS.widthPct - 2);
      saveWidthPct(NS.widthPct);
    } else if (e.key === 'Home') {
      e.preventDefault();
      applyWidthPct(DEFAULT_WIDTH_PCT);
      saveWidthPct(NS.widthPct);
    }
  });
}

export function isNotesSplitOpen() {
  return NS.open;
}

let returnToNotesButton = false;
export function openNotesSplit(tab = 'page') {
  if (!M1State.doc) return;
  const panel = $('notes-split');
  const resizer = $('split-resizer');
  const stage = $('stage');
  if (!panel || !resizer || !stage) return;

  const lang = bridge()?.lang;
  if (lang && lang !== M1State.lang) setLang(lang);
  bridge()?.closeDrawer?.();
  bridge()?.showBar?.();
  if ((stage.clientWidth || 0) < 980 && window.__pdfReaderM1?.isKnowledgeOpen?.()) {
    window.__pdfReaderM1.closeKnowledge();
  }

  if (!NS.open) returnToNotesButton = Boolean($('btn-page-note')?.matches(':focus-visible'));
  NS.open = true;
  if (!NS.pageDirty) NS.page = M1State.page;
  panel.classList.remove('hidden');
  resizer.classList.remove('hidden');
  stage.classList.add('notes-split-open');
  document.getElementById('btn-page-note')?.classList.add('active');
  applyWidthPct(NS.widthPct);
  emit('layout:sidebars');

  switchTab(tab === 'book' ? 'book' : 'page');
}

export function closeNotesSplit() {
  if (!NS.open) return;
  const restore = document.activeElement?.closest('#notes-split, #split-resizer');
  ++NS.selectionSeq;
  saveNotes();
  NS.open = false;
  clearOverviewThumbs();
  $('notes-split')?.classList.add('hidden');
  $('split-resizer')?.classList.add('hidden');
  $('stage')?.classList.remove('notes-split-open');
  document.getElementById('btn-page-note')?.classList.remove('active');
  emit('layout:sidebars');
  if (restore) $(returnToNotesButton ? 'btn-page-note' : 'viewer-container')?.focus({ preventScroll: true });
}

export function onItemsChanged() {
  if (!NS.open) return;
  if (NS.tab === 'page' && !NS.saving) loadPageNoteIntoEditor();
  if (NS.tab === 'page') NS.bookLoaded = false;
  if (NS.mode === 'overview') loadBookNotes(NS.docId);
}

export async function onMdSigChanged(sig) {
  const docId = NS.docId;
  if (NS.saving) await NS.saving;
  if (!docId || docId !== NS.docId || sig !== M1State.mdSig) return;
  // Dirty edits use the original version in the conditional write. Never
  // replace them on a poll, including polls for unrelated annotations.
  if (NS.bookDirty || NS.externalConflict || NS.saving) return;
  if (!NS.open || (NS.tab !== 'book' && NS.mode !== 'overview')) {
    NS.bookLoaded = false;
    if (NS.open && !NS.pageDirty) loadPageNoteIntoEditor();
    return;
  }
  await loadBookNotes(docId, { external: true });
}

function bindMergeDialog() {
  const dialog = $('ns-merge');
  if (!dialog) return;
  const status = $('ns-merge-status');
  const copy = $('ns-merge-copy');
  const confirm = $('ns-merge-confirm');
  const proposal = $('ns-proposal');
  let review = null;
  const isCurrent = snapshot => snapshot === review && snapshot.docId === NS.docId && dialog.open;

  function summarizeLineDelta(originalText, proposalText, missing) {
    if (missing) return '';
    const original = String(originalText ?? '').replace(/\r\n?/g, '\n');
    const proposed = String(proposalText ?? '').replace(/\r\n?/g, '\n');
    if (original === proposed) return tr('No line differences', '与原文件无行差异');
    const origLines = original ? original.split('\n') : [];
    const propLines = proposed ? proposed.split('\n') : [];
    let first = 0;
    let origEnd = origLines.length;
    let propEnd = propLines.length;
    while (first < origEnd && first < propEnd && origLines[first] === propLines[first]) first++;
    while (origEnd > first && propEnd > first && origLines[origEnd - 1] === propLines[propEnd - 1]) {
      origEnd--;
      propEnd--;
    }
    const origCount = origEnd - first;
    const propCount = propEnd - first;
    // A longest common subsequence preserves line order and handles duplicate
    // lines. Compare only the changed range and cap work in this live preview.
    if (origCount * propCount > 100_000) {
      return tr('Proposal differs · compare both versions', '合并稿有差异 · 请对照两版');
    }
    let shared = 0;
    if (origCount && propCount) {
      const row = new Uint32Array(propCount + 1);
      for (let i = first; i < origEnd; i++) {
        let diagonal = 0;
        for (let j = 1; j <= propCount; j++) {
          const previous = row[j];
          row[j] = origLines[i] === propLines[first + j - 1] ? diagonal + 1 : Math.max(previous, row[j - 1]);
          diagonal = previous;
        }
      }
      shared = row[propCount];
    }
    const added = propCount - shared;
    const removed = origCount - shared;
    return tr('+' + added + ' / -' + removed + ' lines vs original', '较原文件 +' + added + ' / -' + removed + ' 行');
  }

  function renderMergeSteps(missing) {
    const steps = $('ns-merge-steps');
    if (!steps) return;
    const delta = summarizeLineDelta($('ns-original').value, proposal.value, missing);
    const guide = missing
      ? tr('1. Copy proposal  →  2. Save at path below  →  3. Verify saved file',
        '① 复制合并稿  →  ② 保存到下方路径  →  ③ 点「核对并确认」')
      : tr('1. Copy proposal  →  2. Paste & save in original file  →  3. Verify saved file',
        '① 复制合并稿  →  ② 粘贴并保存到原文件  →  ③ 点「核对并确认」');
    steps.textContent = delta ? `${guide} · ${delta}` : guide;
  }

  function showOriginal(res) {
    const missing = res.original_exists === false;
    $('ns-merge-path').textContent = res.path;
    $('ns-merge-open').disabled = missing;
    $('ns-original').value = missing ? '' : res.full_md;
    $('ns-original-label').textContent = missing
      ? tr('No original file', '原文件不存在')
      : tr('Original file · read only', '原文件 · 只读');
    $('ns-merge-help').textContent = missing
      ? tr('Save the proposal at the path below in your editor, then verify the saved file.',
        '请用外部编辑器将合并稿保存到下方路径，再核对并确认。')
      : tr('Compare both versions. Edit the proposal, copy it into the original file and save externally. Verify the saved file to clear the draft.',
        '对照原文件修改合并稿，复制到外部编辑器并保存到原文件。确认时会重新读取原文件，内容一致才清除草稿。');
    renderMergeSteps(missing);
  }

  // Check the content even if an editor preserved file length and mtime.
  async function checkReview(snapshot) {
    const latest = await notesMyApi.read(snapshot.docId);
    if (!isCurrent(snapshot)) return false;
    if (latest.draft_version !== snapshot.version || !latest.draft_path) {
      status.textContent = tr('Draft changed. Keep your edits and reopen to review the new draft.',
        '草稿已变化，请先保留临时修改，再重新打开核对最新草稿。');
      return false;
    }
    const hash = latest.original_exists === false ? null : latest.merged_md_hash;
    if (hash !== snapshot.hash || latest.path !== snapshot.path) {
      showOriginal(latest);
      snapshot.hash = hash;
      snapshot.path = latest.path;
      snapshot.missing = latest.original_exists === false;
      status.textContent = tr('Original changed. Review the updated file before copying. Your edits are preserved.',
        '原文件已变化，请核对更新后的原文再复制。合并稿中的修改已保留。');
      return false;
    }
    return true;
  }

  function busy(value) {
    copy.disabled = confirm.disabled = proposal.readOnly = value;
  }

  async function openReview() {
    const docId = NS.docId;
    if (dialog.open || !await flushNotes() || docId !== NS.docId) return;
    try {
      const current = () => docId === NS.docId && NS.open && !NS.pageDirty && !NS.bookDirty && !dialog.open;
      let res = await notesMyApi.read(docId);
      if (!current()) return;
      if (res.markdown_unpublished || (!res.draft_path && res.markdown_pending)) {
        // Retry a failed publication only when the user requests review.
        await notesMyApi.prepare(docId);
        if (!current()) return;
        res = await notesMyApi.read(docId);
        if (!current()) return;
      }
      if (!res.draft_path || !res.proposed_md) {
        await loadBookNotes(docId);
        toast(tr('No working draft to merge.', '当前没有待合并的草稿。'));
        return;
      }
      review = { docId, version: res.draft_version, path: res.path, missing: res.original_exists === false,
        hash: res.original_exists === false ? null : res.merged_md_hash };
      busy(false);
      $('ns-merge-title').textContent = tr('Review Markdown merge', '核对 Markdown 合并稿');
      $('ns-proposal-label').textContent = tr('Merge proposal · temporary edits', '合并稿 · 此处修改为临时内容');
      proposal.value = res.proposed_md;
      showOriginal(res);
      $('ns-merge-close').textContent = tr('Close', '关闭');
      $('ns-merge-open').textContent = tr('Open original', '打开原文件');
      copy.textContent = tr('Copy proposal', '复制合并稿');
      confirm.textContent = tr('Verify saved file', '核对并确认');
      status.textContent = '';
      dialog.showModal();
    } catch (err) { toast(err.message); }
  }
  proposal.addEventListener('input', () => {
    if (review && isCurrent(review)) renderMergeSteps(review.missing);
  });
  $('ns-confirm-btn').addEventListener('click', openReview);
  on('notes:review', openReview);
  $('ns-merge-close').addEventListener('click', () => dialog.close());
  $('ns-merge-open').addEventListener('click', () => bridge()?.exportNotes?.());
  copy.addEventListener('click', async () => {
    const snapshot = review;
    if (!snapshot || !isCurrent(snapshot) || copy.disabled) return;
    busy(true);
    try {
      if (!await checkReview(snapshot) || !isCurrent(snapshot)) return;
      try {
        await navigator.clipboard.writeText(proposal.value);
        if (isCurrent(snapshot)) status.textContent = tr('Proposal copied', '合并稿已复制');
      } catch {
        if (!isCurrent(snapshot)) return;
        proposal.select();
        status.textContent = tr('Use Ctrl/Cmd+C to copy the selected text.', '请按 Ctrl/Cmd+C 复制选中内容。');
      }
    } catch (err) {
      if (isCurrent(snapshot)) status.textContent = err.message;
    } finally {
      if (snapshot === review) busy(false);
    }
  });
  confirm.addEventListener('click', async () => {
    const snapshot = review;
    if (!snapshot || !isCurrent(snapshot) || confirm.disabled) return;
    busy(true);
    try {
      const res = await notesMyApi.confirm(snapshot.docId, snapshot.version, proposal.value);
      if (!isCurrent(snapshot)) return;
      if (res.conflict) {
        if (res.reason === 'md_hash_mismatch' && !await checkReview(snapshot)) return;
        if (!isCurrent(snapshot)) return;
        status.textContent = res.reason === 'stale_draft_version'
          ? tr('Draft changed. Reopen to compare the latest versions.', '草稿已变化，请重新打开核对最新版本。')
          : tr('File differs from proposal. Draft retained.', '原文件与合并稿不一致，草稿已保留。');
        return;
      }
      dialog.close();
      NS.bookLoaded = false;
      await loadBookNotes(snapshot.docId);
      if (snapshot.docId === NS.docId && NS.tab === 'page') loadPageNoteIntoEditor();
    } catch (err) {
      if (isCurrent(snapshot)) status.textContent = err.message;
    } finally {
      if (snapshot === review) busy(false);
    }
  });
}

export function initNotesSplit() {
  applyWidthPct(loadSavedWidthPct());
  bindResizer();

  $('ns-tab-page')?.addEventListener('click', e => switchTab('page', null, e.detail !== 0));
  $('ns-tab-book')?.addEventListener('click', e => switchTab('book', null, e.detail !== 0));
  $('ns-mode-edit')?.addEventListener('click', () => switchMode('edit'));
  $('ns-mode-split')?.addEventListener('click', () => switchMode('split'));
  $('ns-mode-overview')?.addEventListener('click', () => switchMode('overview'));
  $('ns-close')?.addEventListener('click', () => closeNotesSplit());
  $('ns-page-note')?.addEventListener('change', e => {
    const id = e.target.value;
    e.target.value = NS.pageNoteId;
    switchTab('page', id);
  });
  $('ns-typora')?.addEventListener('click', async () => {
    const docId = NS.docId;
    if (await flushNotes() && docId === NS.docId) bridge()?.exportNotes?.();
  });
  bindMergeDialog();
  $('ns-conflict-reload')?.addEventListener('click', () => {
    if (!NS.saving) loadBookNotes(NS.docId, { discard: true });
  });
  $('ns-conflict-overwrite')?.addEventListener('click', () => {
    if (NS.externalConflict) saveNotes({ force: true });
  });

  const ta = $('ns-textarea');
  if (ta) {
    ta.addEventListener('input', onTextareaInput);
    ta.addEventListener('keydown', onTextareaKeydown);
  }

  on('state:doc', ({ doc, changed }) => {
    if (!changed) return;
    clearOverviewThumbs();
    clearSaveTimer();
    ++NS.selectionSeq;
    ++NS.loadSeq;
    NS.docId = doc ? doc.id : '';
    NS.diskText = '';
    NS.diskVersion = '';
    NS.syncStatus = 'idle';
    NS.pageNoteId = null;
    NS.pageText = '';
    NS.pageDirty = false;
    NS.bookText = '';
    NS.bookFullMd = '';
    NS.bookDirty = false;
    NS.bookLoaded = false;
    NS.bookVersion = '';
    NS.draftVersion = 0;
    if ($('ns-merge')?.open) $('ns-merge').close();
    NS.hasDraft = false;
    NS.externalConflict = null;
    if (!doc) {
      closeNotesSplit();
      return;
    }
    if (NS.open) {
      NS.page = M1State.page || 1;
      switchTab(NS.tab);
    }
  });

  on('state:page', ({ page, changed }) => {
    if (!changed) return;
    if (NS.pageDirty) {
      saveNotes();
      return;
    }
    NS.page = page;
    if (!NS.open) return;
    if (NS.tab === 'page') loadPageNoteIntoEditor();
    else syncTabsAndModesUi();
  });

  on('state:lang', () => {
    syncTabsAndModesUi();
  });

  on('doc:meta', () => {
    if (NS.open) syncTabsAndModesUi();
  });

  syncTabsAndModesUi();
}
