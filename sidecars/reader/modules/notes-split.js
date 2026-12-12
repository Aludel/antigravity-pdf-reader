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

import { on } from './bus.js';
import { M1State, tr } from './state.js';
import { notesMyApi } from './api.js';
import { renderMdMathInto } from './md-math.js';

const SPLIT_WIDTH_KEY = 'pdf_reader_notes_split_width_pct';
const DEFAULT_WIDTH_PCT = 50;
const MIN_WIDTH_PCT = 35;
const MAX_WIDTH_PCT = 65;
const AUTOSAVE_DEBOUNCE_MS = 800;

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
  pageSaving: false,

  // Tab 2: Book Notes (My Notes)
  bookText: '',
  bookFullMd: '',
  bookDirty: false,
  bookSaving: false,
  bookLoaded: false,
  bookVersion: '',
  draftVersion: 0,
  mergedMdHash: '',
  hasDraft: false,
  markersMissing: false,
  externalConflict: null,

  // UI / timers
  syncStatus: 'idle', // 'idle' | 'saving' | 'draft' | 'synced' | 'external' | 'conflict' | 'error'
  saveTimer: null,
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

function findCurrentPageNoteItem(page) {
  const items = bridge()?.items;
  if (!Array.isArray(items)) return null;
  const p = Number(page) || 1;
  if (NS.pageNoteId) {
    const exact = items.find((it) => it && it.id === NS.pageNoteId && it.kind === 'note' && Number(it.page) === p);
    if (exact) return exact;
  }
  return items.find((it) => it && it.kind === 'note' && Number(it.page) === p) || null;
}

function setSyncStatus(status) {
  NS.syncStatus = status;
  renderStatusBar();
}

function renderStatusBar() {
  const badge = $('ns-status-badge');
  const confirmBtn = $('ns-confirm-btn');
  const hint = $('ns-shortcut-hint');
  if (badge) {
    badge.className = 'ns-status';
    let text = '';
    if (NS.syncStatus === 'saving') {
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
  }

  if (confirmBtn) {
    const showConfirm = NS.tab === 'book' && NS.hasDraft && !NS.externalConflict && NS.mode !== 'overview';
    confirmBtn.classList.toggle('hidden', !showConfirm);
    confirmBtn.textContent = tr('Confirm & Archive Draft', '确认并归档草稿');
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

  const reason = NS.externalConflict.reason || 'external_modified';
  if (msg) {
    if (reason === 'missing_markers') {
      msg.textContent = tr(
        'My Notes markers were removed externally. Reload external file or overwrite to restore.',
        '外部编辑移除了 My Notes 标记块。请选择重载外部版本或强制覆盖恢复。',
      );
    } else {
      msg.textContent = tr(
        'The Markdown file was modified externally (e.g. in Typora). Reload external changes or overwrite with your editor text.',
        'Markdown 文件已在外部（如 Typora）修改。请选择重载外部内容或用当前编辑内容强制覆盖。',
      );
    }
  }
  if (reloadBtn) reloadBtn.textContent = tr('Reload External', '重载外部版本');
  if (overwriteBtn) overwriteBtn.textContent = tr('Force Overwrite', '强制覆盖');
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
  if (!overview || NS.mode !== 'overview') return;
  if (!NS.bookFullMd.trim()) {
    const empty = document.createElement('div');
    empty.className = 'ns-preview-empty';
    empty.textContent = tr('No notes in this book yet.', '本书暂无笔记内容。');
    overview.replaceChildren(empty);
    return;
  }
  renderMdMathInto(overview, NS.bookFullMd);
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

  if (tabPage) {
    tabPage.textContent = formatPageLabel(NS.page);
    tabPage.classList.toggle('active', NS.tab === 'page');
    tabPage.setAttribute('aria-selected', String(NS.tab === 'page'));
  }
  if (tabBook) {
    tabBook.textContent = tr('Book Notes', '全书笔记');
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
    modeOverview.textContent = tr('Overview', '全书只读');
    modeOverview.classList.toggle('active', NS.mode === 'overview');
  }
  if (typoraBtn) {
    typoraBtn.title = bridge()?.typora
      ? tr('Open Notes in Typora', '在 Typora 中打开笔记')
      : tr('Open Notes Markdown', '打开笔记 Markdown');
    typoraBtn.textContent = bridge()?.typora ? 'Typora' : 'MD';
  }
  if (closeBtn) {
    closeBtn.title = tr('Close notes panel (Esc)', '关闭笔记面板 (Esc)');
  }

  if (body) {
    body.classList.toggle('mode-edit', NS.mode === 'edit');
    body.classList.toggle('mode-split', NS.mode === 'split');
    body.classList.toggle('mode-overview', NS.mode === 'overview');
  }
  if (editorWrap) editorWrap.classList.toggle('hidden', NS.mode === 'overview');
  if (previewWrap) previewWrap.classList.toggle('hidden', NS.mode !== 'split');
  if (overviewWrap) overviewWrap.classList.toggle('hidden', NS.mode !== 'overview');

  if (ta) {
    ta.placeholder = NS.tab === 'page'
      ? tr(
        'Write takeaways, formulas ($...$ or $$...$$), or questions for this page…',
        '记录本页要点、公式（$...$ 或 $$...$$）或疑问…',
      )
      : tr(
        'Write freeform book notes synced 1:1 with the My Notes block in Markdown…',
        '撰写全书自由笔记，与 Markdown 中 My Notes 区块 1:1 双向同步…',
      );
  }

  renderStatusBar();
  renderConflictBanner();
  if (NS.mode === 'split') renderLivePreview();
  if (NS.mode === 'overview') renderOverview();
}

function loadPageNoteIntoEditor() {
  const item = findCurrentPageNoteItem(NS.page);
  NS.pageNoteId = item ? item.id : null;
  NS.pageText = item ? String(item.comment || '') : '';
  NS.pageDirty = false;
  if (NS.tab === 'page') {
    const ta = $('ns-textarea');
    if (ta && ta.value !== NS.pageText) ta.value = NS.pageText;
    setSyncStatus(item ? 'synced' : 'idle');
    renderLivePreview();
  }
}

async function loadBookNotes(docId, { silent = false, markExternal = false } = {}) {
  if (!docId) return;
  const seq = ++NS.loadSeq;
  try {
    const res = await notesMyApi.read(docId);
    if (seq !== NS.loadSeq || M1State.doc?.id !== docId) return;
    NS.bookFullMd = String(res.full_md || '');
    NS.bookVersion = String(res.my_notes_version || '');
    NS.draftVersion = Number(res.draft_version || 0);
    NS.mergedMdHash = String(res.merged_md_hash || '');
    NS.markersMissing = Boolean(res.markers_missing);

    const hasActiveDraft = Boolean(res.draft_path && NS.draftVersion > 0 && typeof res.draft_text === 'string');
    NS.hasDraft = hasActiveDraft;
    const text = hasActiveDraft ? res.draft_text : String(res.my_notes || '');

    NS.bookText = text;
    NS.bookDirty = false;
    NS.bookLoaded = true;
    NS.externalConflict = null;

    if (NS.tab === 'book') {
      const ta = $('ns-textarea');
      if (ta && ta.value !== NS.bookText) ta.value = NS.bookText;
      if (markExternal) {
        setSyncStatus('external');
      } else {
        setSyncStatus(NS.hasDraft ? 'draft' : 'synced');
      }
      renderLivePreview();
    }
    if (NS.mode === 'overview') {
      renderOverview();
    }
    renderConflictBanner();
  } catch (err) {
    if (!silent) toast(err?.message || String(err));
    if (NS.tab === 'book') setSyncStatus('error');
  }
}

async function savePageNoteSnapshot(docId, page, noteId, text) {
  const b = bridge();
  if (!docId || !b || typeof b.saveItem !== 'function') return;
  const trimmed = text.trim();
  const isSameContext = M1State.doc?.id === docId && NS.page === page;
  if (isSameContext) {
    NS.pageSaving = true;
    if (NS.tab === 'page') setSyncStatus('saving');
  }
  try {
    if (!trimmed) {
      if (noteId && typeof b.deleteItems === 'function') {
        await b.deleteItems([noteId]);
        if (isSameContext) {
          NS.pageNoteId = null;
          NS.pageDirty = false;
          if (NS.tab === 'page') setSyncStatus('synced');
        }
      } else if (isSameContext) {
        NS.pageDirty = false;
        if (NS.tab === 'page') setSyncStatus('idle');
      }
      return;
    }

    const payload = { kind: 'note', page, comment: text };
    if (noteId) payload.id = noteId;
    const saved = await b.saveItem(payload);
    b.afterItemsChanged?.();
    if (isSameContext) {
      if (saved && saved.id) NS.pageNoteId = saved.id;
      NS.pageDirty = false;
      if (NS.tab === 'page') setSyncStatus('synced');
    }
  } catch (err) {
    toast(err?.message || String(err));
    if (isSameContext && NS.tab === 'page') setSyncStatus('error');
  } finally {
    if (isSameContext) NS.pageSaving = false;
  }
}

async function saveBookNotes({ forceOverwrite = false } = {}) {
  const docId = M1State.doc?.id;
  if (!docId) return false;
  if (NS.bookSaving) return false;
  NS.bookSaving = true;
  if (NS.tab === 'book') setSyncStatus('saving');

  try {
    let baseVersion = NS.bookVersion;
    let expectedDraftVersion = NS.draftVersion;
    if (forceOverwrite) {
      const fresh = await notesMyApi.read(docId);
      if (M1State.doc?.id !== docId) return false;
      baseVersion = String(fresh.my_notes_version || '');
      expectedDraftVersion = Number(fresh.draft_version || 0);
    }

    const res = await notesMyApi.write(docId, NS.bookText, baseVersion, expectedDraftVersion);
    if (M1State.doc?.id !== docId) return false;

    if (res && res.conflict) {
      NS.externalConflict = {
        reason: res.reason || 'external_modified',
        externalMyNotes: typeof res.external_my_notes === 'string' ? res.external_my_notes : null,
        externalVersion: String(res.my_notes_version || ''),
        draftVersion: Number(res.draft_version || 0),
        draftText: typeof res.draft_text === 'string' ? res.draft_text : null,
        backupPath: res.backup_path || null,
      };
      if (NS.tab === 'book') setSyncStatus('conflict');
      renderConflictBanner();
      return false;
    }

    NS.bookVersion = String(res.my_notes_version || NS.bookVersion);
    NS.draftVersion = Number(res.draft_version || NS.draftVersion);
    NS.mergedMdHash = String(res.merged_md_hash || NS.mergedMdHash);
    NS.hasDraft = true;
    NS.bookDirty = false;
    NS.externalConflict = null;

    if (NS.tab === 'book') setSyncStatus('draft');
    renderConflictBanner();
    return true;
  } catch (err) {
    toast(err?.message || String(err));
    if (NS.tab === 'book') setSyncStatus('error');
    return false;
  } finally {
    NS.bookSaving = false;
  }
}

async function confirmBookDraft() {
  const docId = M1State.doc?.id;
  if (!docId) return;
  clearSaveTimer();
  if (NS.bookDirty) {
    const ok = await saveBookNotes();
    if (!ok) return;
  }
  if (NS.externalConflict) return;

  try {
    const res = await notesMyApi.confirm(docId, NS.draftVersion, NS.mergedMdHash);
    if (M1State.doc?.id !== docId) return;
    if (res && res.conflict) {
      NS.externalConflict = {
        reason: res.reason || 'external_modified',
        externalMyNotes: null,
        externalVersion: NS.bookVersion,
        draftVersion: Number(res.draft_version || NS.draftVersion),
        draftText: null,
        backupPath: null,
      };
      setSyncStatus('conflict');
      renderConflictBanner();
      return;
    }
    NS.draftVersion = Number(res.draft_version || NS.draftVersion);
    NS.hasDraft = false;
    setSyncStatus('synced');
    toast(tr('Draft confirmed and archived', '草稿已确认并归档'));
  } catch (err) {
    toast(err?.message || String(err));
    setSyncStatus('error');
  }
}

function flushCurrentTabSave() {
  clearSaveTimer();
  if (!M1State.doc) return Promise.resolve();
  if (NS.tab === 'page') {
    if (!NS.pageDirty) return Promise.resolve();
    return savePageNoteSnapshot(M1State.doc.id, NS.page, NS.pageNoteId, NS.pageText);
  }
  if (NS.tab === 'book') {
    if (!NS.bookDirty || NS.externalConflict) return Promise.resolve();
    return saveBookNotes();
  }
  return Promise.resolve();
}

function scheduleAutosave() {
  clearSaveTimer();
  NS.saveTimer = setTimeout(() => {
    NS.saveTimer = null;
    flushCurrentTabSave();
  }, AUTOSAVE_DEBOUNCE_MS);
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
  if (!ta) return;
  if (NS.tab === 'page') {
    NS.pageText = ta.value;
    NS.pageDirty = true;
  } else {
    NS.bookText = ta.value;
    NS.bookDirty = true;
  }
  renderLivePreview();
  scheduleAutosave();
}

function onTextareaKeydown(e) {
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
  if (!ta) return;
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
    flushCurrentTabSave();
  }
}

async function switchTab(nextTab) {
  const target = nextTab === 'book' ? 'book' : 'page';
  if (NS.tab !== target) {
    await flushCurrentTabSave();
    NS.tab = target;
  }
  if (NS.mode === 'overview') {
    NS.mode = 'split';
  }

  const ta = $('ns-textarea');
  if (NS.tab === 'page') {
    loadPageNoteIntoEditor();
    if (ta) ta.value = NS.pageText;
  } else {
    if (!NS.bookLoaded && M1State.doc?.id) {
      await loadBookNotes(M1State.doc.id);
    } else if (ta) {
      ta.value = NS.bookText;
    }
    setSyncStatus(NS.externalConflict ? 'conflict' : (NS.hasDraft ? 'draft' : 'synced'));
  }
  syncTabsAndModesUi();
  if (NS.open && NS.mode !== 'overview') {
    requestAnimationFrame(() => $('ns-textarea')?.focus());
  }
}

async function switchMode(nextMode) {
  const target = nextMode === 'edit' || nextMode === 'overview' ? nextMode : 'split';
  if (target === 'overview') {
    await flushCurrentTabSave();
    NS.mode = 'overview';
    syncTabsAndModesUi();
    if (M1State.doc?.id) {
      await loadBookNotes(M1State.doc.id, { silent: true });
      renderOverview();
    }
    return;
  }
  NS.mode = target;
  syncTabsAndModesUi();
  requestAnimationFrame(() => $('ns-textarea')?.focus());
}

function bindResizer() {
  const resizer = $('split-resizer');
  const stage = $('stage');
  if (!resizer || !stage) return;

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

export function openNotesSplit(tab = 'page') {
  if (!M1State.doc) return;
  const panel = $('notes-split');
  const resizer = $('split-resizer');
  const stage = $('stage');
  if (!panel || !resizer || !stage) return;

  bridge()?.closeDrawer?.();

  NS.open = true;
  NS.docId = M1State.doc.id;
  NS.page = M1State.page || 1;
  panel.classList.remove('hidden');
  resizer.classList.remove('hidden');
  stage.classList.add('notes-split-open');
  applyWidthPct(NS.widthPct);

  switchTab(tab === 'book' ? 'book' : 'page');
}

export function closeNotesSplit() {
  if (!NS.open) return;
  flushCurrentTabSave();
  NS.open = false;
  $('notes-split')?.classList.add('hidden');
  $('split-resizer')?.classList.add('hidden');
  $('stage')?.classList.remove('notes-split-open');
}

export function onItemsChanged() {
  if (!NS.open) return;
  if (NS.tab === 'page' && !NS.pageDirty && !NS.pageSaving) {
    loadPageNoteIntoEditor();
  }
  if (NS.mode === 'overview' && M1State.doc?.id) {
    loadBookNotes(M1State.doc.id, { silent: true });
  }
}

export function onMdSigChanged() {
  const docId = M1State.doc?.id;
  if (!docId) return;
  if (!NS.open) {
    NS.bookLoaded = false;
    return;
  }
  if (NS.tab === 'book' && NS.bookDirty) {
    NS.externalConflict = {
      reason: 'external_modified',
      externalMyNotes: null,
      externalVersion: NS.bookVersion,
      draftVersion: NS.draftVersion,
      draftText: null,
      backupPath: null,
    };
    setSyncStatus('external');
    renderConflictBanner();
    return;
  }
  loadBookNotes(docId, { silent: true, markExternal: NS.tab === 'book' });
}

export function initNotesSplit() {
  applyWidthPct(loadSavedWidthPct());
  bindResizer();

  $('ns-tab-page')?.addEventListener('click', () => switchTab('page'));
  $('ns-tab-book')?.addEventListener('click', () => switchTab('book'));
  $('ns-mode-edit')?.addEventListener('click', () => switchMode('edit'));
  $('ns-mode-split')?.addEventListener('click', () => switchMode('split'));
  $('ns-mode-overview')?.addEventListener('click', () => switchMode('overview'));
  $('ns-close')?.addEventListener('click', () => closeNotesSplit());
  $('ns-typora')?.addEventListener('click', () => {
    flushCurrentTabSave().finally(() => bridge()?.exportNotes?.());
  });
  $('ns-confirm-btn')?.addEventListener('click', () => confirmBookDraft());

  $('ns-conflict-reload')?.addEventListener('click', () => {
    if (M1State.doc?.id) {
      NS.bookDirty = false;
      NS.externalConflict = null;
      loadBookNotes(M1State.doc.id);
    }
  });
  $('ns-conflict-overwrite')?.addEventListener('click', () => {
    saveBookNotes({ forceOverwrite: true });
  });

  const ta = $('ns-textarea');
  if (ta) {
    ta.addEventListener('input', onTextareaInput);
    ta.addEventListener('keydown', onTextareaKeydown);
  }

  on('state:doc', ({ doc, changed }) => {
    if (!changed) return;
    clearSaveTimer();
    NS.docId = doc ? doc.id : '';
    NS.pageNoteId = null;
    NS.pageText = '';
    NS.pageDirty = false;
    NS.bookText = '';
    NS.bookFullMd = '';
    NS.bookDirty = false;
    NS.bookLoaded = false;
    NS.bookVersion = '';
    NS.draftVersion = 0;
    NS.mergedMdHash = '';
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
    const prevPage = NS.page;
    const prevNoteId = NS.pageNoteId;
    const prevText = NS.pageText;
    const shouldFlush = NS.open && NS.tab === 'page' && NS.pageDirty && M1State.doc?.id;
    const flushDocId = M1State.doc?.id;
    clearSaveTimer();
    NS.page = Number(page) || 1;
    if (shouldFlush) {
      NS.pageDirty = false;
      savePageNoteSnapshot(flushDocId, prevPage, prevNoteId, prevText);
    }
    if (NS.open) {
      loadPageNoteIntoEditor();
      syncTabsAndModesUi();
    }
  });

  on('state:lang', () => {
    syncTabsAndModesUi();
  });

  syncTabsAndModesUi();
}
