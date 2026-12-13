/**
 * PDF Reader v2 front-end — Pure Context Supply Mode.
 *
 * Features:
 * - Zero built-in chat composer (all questions flow through the host's native Ask input).
 * - Focus-safe automatic selection + explicit pinned context chip (text or high-res area crop).
 * - 1-step Area Marquee (A or Option/Alt + drag) with 2.5x-3x pdf.js crop & `kind:"area"` notes.
 * - Slimmed selection toolbar with 2.5s inline follow-up (Add Note / Undo).
 * - Academic navigation: Back/Forward stack (⌘[/⌘]), 350ms internal link hover peek,
 *   3.5s `navRequest` spotlight, Book Page Offset + PDF Page Labels, 90° rotate.
 * - Responsive docked/overlay drawer, legacy `kind:"qa"` + native PDF annots, OCR overlay, auto i18n.
 *
 * Loaded by loader.js from a blob: URL; loader.js has already put pdf.js on globalThis.
 */
const { pdfjsLib, pdfjsViewer } = globalThis;

const asset = (path) => new URL(path, location.href).href;
pdfjsLib.GlobalWorkerOptions.workerSrc = globalThis.__pdfReaderWorkerUrl;
try {
  pdfjsLib.GlobalWorkerOptions.workerPort = new Worker(globalThis.__pdfReaderWorkerUrl, { type: 'module' });
} catch (err) {
  globalThis.__pdfReaderReport?.('warn', `module worker unavailable: ${err.message}`);
}

const DOC_OPTIONS = {
  cMapUrl: asset('/vendor/pdfjs/cmaps/'),
  cMapPacked: true,
  standardFontDataUrl: asset('/vendor/pdfjs/standard_fonts/'),
  wasmUrl: asset('/vendor/pdfjs/wasm/'),
  iccUrl: asset('/vendor/pdfjs/iccs/'),
  isEvalSupported: false,
  enableXfa: false,
  verbosity: pdfjsLib.VerbosityLevel.ERRORS,
};

const $ = (id) => document.getElementById(id);
const params = new URLSearchParams(location.search);
const COLORS = ['yellow', 'red', 'green', 'blue'];
const SWATCH = { yellow: '#facc15', red: '#fb7185', green: '#34d399', blue: '#60a5fa' };
const PEN_SELECT = {
  yellow: 'rgba(255, 221, 40, 0.5)',
  red: 'rgba(255, 106, 140, 0.4)',
  green: 'rgba(84, 214, 128, 0.42)',
  blue: 'rgba(96, 160, 255, 0.4)',
};

// ---------------------------------------------------------------------------
// i18n (zh-CN / en, auto-detected from navigator.language, toggleable in More)
// ---------------------------------------------------------------------------

const I18N = {
  zh: {
    openPdf: '打开 PDF',
    recentPdfs: '最近打开',
    openLocalPdf: '打开本地 PDF…',
    openNotesFolder: '打开笔记目录',
    noRecent: '暂无最近打开的 PDF',
    emptyTitle: '边读 PDF，边无感同步上下文',
    emptyDesc: '选词高亮，按住 Option 框选公式或图表，在主对话框提问。笔记保存在本地，已有 Markdown 文件默认等待合并。',
    emptyHint: '也可以直接拖拽 PDF 到此处，或在对话中让助手打开本地 PDF。',
    dropLabel: '松开鼠标打开 PDF',
    opening: (n) => `正在打开 ${n}…`,
    importing: (n) => `正在导入 ${n}…`,
    width: '适宽',
    pageFit: '整页',
    toc: '目录',
    notes: '笔记',
    all: '全部',
    yellow: '重点',
    red: '难点',
    green: '概念',
    blue: '疑问',
    areaChip: '框选',
    noteChip: '页笔记',
    qaChip: '历史问答',
    nativeChip: 'PDF 原生',
    addNoteChip: '＋ 页笔记',
    noteBtn: '批注',
    pinBtn: '快捷提问',
    pinTitle: '单条快捷提问：暂存当前内容，直接切到对话框提问',
    areaPinBtn: '快捷提问',
    areaPinTitle: '单条快捷提问：暂存此截图，直接切到对话框提问',
    addTrayBtn: '＋ 多选/批注',
    addTrayTitle: '加入多选收集栏：支持跨页攒多条文字或截图一起提问，或生成 AI 批注写回 PDF',
    copyBtn: '复制',
    copyImgBtn: '复制图片',
    copied: '已复制',
    copyFailed: '无法自动复制，请手动复制。',
    copiedImg: '已复制截图到剪贴板',
    copyImgFail: '复制图片失败，请尝试「快捷提问」',
    highlighted: '✓ 已标注',
    addComment: '写批注',
    undo: '撤销',
    undone: '已撤销',
    redone: '已重做',
    nothingUndo: '没有可撤销的操作',
    nothingRedo: '没有可重做的操作',
    deletedUndo: '已删除（⌘Z 撤销）',
    openFirst: '请先打开一个 PDF',
    penOn: '荧光笔已开启（拖选即高亮，Esc 退出）',
    penOff: '荧光笔已关闭',
    areaOn: '框选模式已开启（拖拽拉框，Esc 退出）',
    areaOff: '框选模式已关闭',
    areaSaved: '已保存区域截图笔记',
    areaOutside: '框选区域不在页面内',
    ctxPinnedSel: (p) => `快捷提问 · ${p} 选区`,
    ctxPinnedArea: (p) => `快捷提问 · ${p} 截图`,
    ctxPinnedToast: '已设为快捷提问，直接去对话框提问即可',
    ctxPinnedStandalone: '已设为快捷提问并复制引用提示，切回对话提问即可',
    ctxCleared: '已清除快捷提问内容',
    ctxPreview: '预览',
    ctxTip: '单条快捷提问：直接在主对话框打字提问，Agent 会自动带入这条内容。',
    darkPages: '深色护眼页面',
    autoHideBar: '自动隐藏顶栏',
    showNativeAnnots: '显示 PDF 原生批注',
    langToggle: '语言: 中文 / EN',
    openTypora: '在 Typora 打开笔记',
    openMd: '打开 Markdown 笔记',
    exportPdf: '导出带批注 PDF',
    exportPdfShort: '导出 PDF',
    showFinder: '在 Finder 显示 PDF',
    openExternal: '用默认应用打开',
    menuTip: 'H 荧光笔 · A/⌥拖拽 框选 · N 页笔记 · ⌘[/] 回退/前进 · ⌘F 搜索',
    findPlaceholder: '在文档中搜索…（Enter 下一个，Shift+Enter 上一个）',
    noResults: '0 结果',
    cropHint: '拖拽框选公式、图表或任意区域（Esc 取消）',
    pageNoteTitle: (p) => `第 ${p} 页笔记`,
    pageNotePlaceholder: '记录本页要点、推导或待查问题…（⌘Enter 保存）',
    commentPlaceholder: '添加批注…（⌘Enter 保存，Esc 取消）',
    cancel: '取消',
    save: '保存',
    apply: '应用',
    resetZero: '重置为 0',
    offsetTitle: '印刷书页码映射',
    offsetPrefix: (p) => `当前物理第 ${p} 页 = 书本第`,
    offsetHintZero: '当前无页码偏移（物理页 = 书本页）',
    offsetHintVal: (off) => `当前偏移 pdf_offset = ${off}（书页 = 物理页 ${off > 0 ? `- ${off}` : `+ ${-off}`}）`,
    offsetSaved: (off) => (off ? `已保存书页偏移（offset = ${off}）` : '已重置书页偏移'),
    backTitle: (p) => (p ? `返回第 ${p} 页 (⌘[)` : '跳转后退 (⌘[)'),
    fwdTitle: (p) => (p ? `前进到第 ${p} 页 (⌘])` : '跳转前进 (⌘])'),
    linkPeekCta: '点击跳转',
    linkPeekPage: (p) => `预览 · ${p}`,
    tocLoading: '正在加载目录…',
    tocEmpty: '此 PDF 无内置目录',
    noDoc: '尚未打开 PDF',
    notesEmpty: '暂无笔记。拖选文字高亮、按 H 用荧光笔，或按 A / Option+拖拽 框选公式图表。',
    notesCatEmpty: '此分类下暂无笔记',
    pageLabel: (p, bp) => (bp && bp !== String(p) ? `书 p.${bp} (PDF p.${p})` : `第 ${p} 页`),
    shortPage: (p, bp) => (bp && bp !== String(p) ? `书 p.${bp}` : `p.${p}`),
    jump: '跳转',
    pinCtx: '快捷提问',
    copy: '复制',
    copyAns: '复制回答',
    del: '删除',
    showMore: '展开',
    showLess: '收起',
    pageNoteBadge: '页笔记',
    aiNoteBadge: 'AI 笔记',
    areaBadge: '区域摘录',
    qaBadge: '历史问答',
    nativeBadge: 'PDF 原生',
    byAgent: '· Agent',
    addCommentHint: '点击添加批注…',
    unanchorable: '⚠️ 无法在页面精准定位原文，已保存在笔记中',
    exportTyporaOk: '已在 Typora 中打开笔记',
    exportDefaultOk: '未检测到 Typora，已用默认应用打开',
    exportPdfOk: (name) => `已导出带批注 PDF: ${name}`,
    fileMoved: '原文件已移动或删除，请重新打开',
    savedNote: (p) => `已保存第 ${p} 页笔记`,
    rotated: (deg) => `已旋转至 ${deg}°`,
    pwPrompt: '此 PDF 已加密，请输入密码',
    pwRetry: '密码错误，请重试',
    ok: '确定',
    close: '关闭',
    justNow: '刚刚',
    mAgo: (n) => `${n}分钟前`,
    hAgo: (n) => `${n}小时前`,
    dAgo: (n) => `${n}天前`,
    checkUpdates: (v) => `v${v} · 检查更新`,
    checkingUpdates: '正在检查更新…',
    upToDate: (v) => `已是最新版本 (v${v})`,
    updateAvailTitle: '发现新版本',
    updateFailTitle: '检查更新失败',
    updateFailHint: (err) => `无法获取最新版本信息（${err}）。你也可以直接打开 GitHub 发布页查看。`,
    copyCmd: '复制命令',
    copiedCmd: '已复制更新命令',
    openRelease: '打开发布页',
    antigravityRefreshNote: '更新后请在宿主 MCP 设置中刷新 MCP 服务使其生效。',
    standaloneMcpbNote: '也可直接从发布页下载最新 .mcpb 安装包。',
  },
  en: {
    openPdf: 'Open PDF',
    recentPdfs: 'Recent PDFs',
    openLocalPdf: 'Open Local PDF…',
    openNotesFolder: 'Open Notes Folder',
    noRecent: 'No recent PDFs yet',
    emptyTitle: 'Read PDFs with Live Context',
    emptyDesc: 'Highlight text, Option+drag to crop equations or figures, and ask naturally in the main chat. Review drafts before updating existing Markdown files.',
    emptyHint: 'Or drag a PDF here, click any .pdf link in chat, or ask to open a PDF path.',
    dropLabel: 'Drop PDF to Open',
    opening: (n) => `Opening ${n}…`,
    importing: (n) => `Importing ${n}…`,
    width: 'Width',
    pageFit: 'Page',
    toc: 'Contents',
    notes: 'Notes',
    all: 'All',
    yellow: 'Key',
    red: 'Hard',
    green: 'Concept',
    blue: 'Question',
    areaChip: 'Area',
    noteChip: 'Notes',
    qaChip: 'Q&A',
    nativeChip: 'PDF Native',
    addNoteChip: '＋ Note',
    noteBtn: 'Note',
    pinBtn: 'Quick Ask',
    pinTitle: 'Single quick ask: pin this selection and ask directly in chat',
    areaPinBtn: 'Quick Ask',
    areaPinTitle: 'Single quick ask: pin this crop and ask directly in chat',
    addTrayBtn: '＋ Multi / AI Note',
    addTrayTitle: 'Add to multi-item collector: combine selections/crops across pages or generate an AI PDF annotation',
    copyBtn: 'Copy',
    copyImgBtn: 'Copy Image',
    copied: 'Copied',
    copyFailed: 'Could not copy automatically. Copy the text manually.',
    copiedImg: 'Image copied to clipboard',
    copyImgFail: 'Could not copy image; use Quick Ask instead',
    highlighted: '✓ Highlighted',
    addComment: 'Add Note',
    undo: 'Undo',
    undone: 'Undone',
    redone: 'Redone',
    nothingUndo: 'Nothing to undo',
    nothingRedo: 'Nothing to redo',
    deletedUndo: 'Deleted (⌘Z to undo)',
    openFirst: 'Open a PDF first',
    penOn: 'Highlighter pen ON (drag to highlight, Esc to exit)',
    penOff: 'Highlighter pen OFF',
    areaOn: 'Area marquee ON (drag to crop, Esc to exit)',
    areaOff: 'Area marquee OFF',
    areaSaved: 'Saved area capture note',
    areaOutside: 'Selected area is outside the page',
    ctxPinnedSel: (p) => `Quick Ask · ${p} selection`,
    ctxPinnedArea: (p) => `Quick Ask · ${p} crop`,
    ctxPinnedToast: 'Pinned for Quick Ask — ask directly in the main chat',
    ctxPinnedStandalone: 'Pinned for Quick Ask & ref copied — ask in your chat',
    ctxCleared: 'Cleared Quick Ask context',
    ctxPreview: 'Preview',
    ctxTip: 'Single Quick Ask: type naturally in the main chat — the agent reads this item automatically.',
    darkPages: 'Dark Pages',
    autoHideBar: 'Auto-hide Top Bar',
    showNativeAnnots: 'Show Native PDF Annotations',
    langToggle: 'Language: EN / 中文',
    openTypora: 'Open Notes in Typora',
    openMd: 'Open Markdown Notes',
    exportPdf: 'Export Annotated PDF',
    exportPdfShort: 'Export PDF',
    showFinder: 'Show PDF in Finder',
    openExternal: 'Open in Default App',
    menuTip: 'H Pen · A/⌥Drag Area · N Note · ⌘[/] Back/Fwd · ⌘F Find',
    findPlaceholder: 'Find in document… (Enter next, Shift+Enter previous)',
    noResults: '0 results',
    cropHint: 'Drag to select an equation, figure, or region (Esc to cancel)',
    pageNoteTitle: (p) => `Page ${p} Note`,
    pageNotePlaceholder: 'Write takeaways, summary, or open questions for this page… (⌘Enter to save)',
    commentPlaceholder: 'Add a comment… (⌘Enter to save, Esc to cancel)',
    cancel: 'Cancel',
    save: 'Save',
    apply: 'Apply',
    resetZero: 'Reset (0)',
    offsetTitle: 'Book Page Numbering',
    offsetPrefix: (p) => `Physical p. ${p} = Book p.`,
    offsetHintZero: 'No offset (physical page = book page)',
    offsetHintVal: (off) => `Current pdf_offset = ${off} (book = physical ${off > 0 ? `- ${off}` : `+ ${-off}`})`,
    offsetSaved: (off) => (off ? `Saved book page offset (${off})` : 'Reset book page offset'),
    backTitle: (p) => (p ? `Back to p. ${p} (⌘[)` : 'Jump back (⌘[)'),
    fwdTitle: (p) => (p ? `Forward to p. ${p} (⌘])` : 'Jump forward (⌘])'),
    linkPeekCta: 'Click to jump',
    linkPeekPage: (p) => `Peek · ${p}`,
    tocLoading: 'Loading table of contents…',
    tocEmpty: 'No built-in table of contents in this PDF',
    noDoc: 'No PDF open yet',
    notesEmpty: 'No notes yet. Select text to highlight, press H for Pen, or A / Option+drag to crop an area.',
    notesCatEmpty: 'No notes in this category',
    pageLabel: (p, bp) => (bp && bp !== String(p) ? `Book p.${bp} (PDF p.${p})` : `Page ${p}`),
    shortPage: (p, bp) => (bp && bp !== String(p) ? `Book p.${bp}` : `p.${p}`),
    jump: 'Jump',
    pinCtx: 'Quick Ask',
    copy: 'Copy',
    copyAns: 'Copy Answer',
    del: 'Delete',
    showMore: 'Show more',
    showLess: 'Show less',
    pageNoteBadge: 'Page Note',
    aiNoteBadge: 'AI Note',
    areaBadge: 'Area',
    qaBadge: 'Q&A',
    nativeBadge: 'PDF',
    byAgent: '· Agent',
    addCommentHint: 'Add comment…',
    unanchorable: '⚠️ Quote could not be anchored on page; saved in notes only',
    exportTyporaOk: 'Opened notes in Typora',
    exportDefaultOk: 'Typora not found; opened in default app',
    exportPdfOk: (name) => `Exported annotated PDF: ${name}`,
    fileMoved: 'Original PDF file was moved or deleted; please reopen it',
    savedNote: (p) => `Saved note to page ${p}`,
    rotated: (deg) => `Rotated to ${deg}°`,
    pwPrompt: 'This PDF is password-protected',
    pwRetry: 'Incorrect password, please try again',
    ok: 'OK',
    close: 'Close',
    justNow: 'just now',
    mAgo: (n) => `${n}m ago`,
    hAgo: (n) => `${n}h ago`,
    dAgo: (n) => `${n}d ago`,
    checkUpdates: (v) => `v${v} · Check for Updates`,
    checkingUpdates: 'Checking for updates…',
    upToDate: (v) => `You're up to date (v${v})`,
    updateAvailTitle: 'Update Available',
    updateFailTitle: 'Update Check Failed',
    updateFailHint: (err) => `Could not check for updates (${err}). You can still open the GitHub Releases page manually.`,
    copyCmd: 'Copy Command',
    copiedCmd: 'Update command copied',
    openRelease: 'Open Release Page',
    antigravityRefreshNote: 'After updating, refresh the MCP server in Antigravity MCP settings to apply.',
    standaloneMcpbNote: 'Or download the latest .mcpb package directly from the release page.',
  },
};

const S = {
  cid: currentConversation(),
  lang: (navigator.language || '').toLowerCase().startsWith('zh') ? 'zh' : 'en',
  version: '2.0.0',
  channel: '',
  doc: null,
  pdf: null,
  loadedFp: null,
  items: [],
  nativeAnnots: [],
  showNativeAnnots: false,
  sig: '',
  libSig: '',
  page: 1,
  pages: 0,
  pageLabels: null,
  defaultZoom: 'page-width',
  zoomMode: 'page-width',
  customScale: 1,
  docZoom: {},
  pen: false,
  areaMode: false,
  color: 'yellow',
  activeContext: null, // { kind:'selection'|'area', doc_id, page, book_page, quote, bbox, dataUrl?, image?, updated_at }
  drawerTab: 'notes',
  filter: 'all',
  activeId: null,
  popId: null,
  openSeq: 0,
  navSeq: 0,
  loadToken: 0,
  initialPage: 1,
  outline: null,
  library: [],
  typora: false,
  unanchorable: new Set(),
  ocrChecked: new Set(),
  night: false,
  autoAnnotate: false,
  annotationMode: '',
  annotationSession: '',
  annotationRevision: '',
  autoHideBar: false, // Fixed top bar by default (opt-in Auto-hide in More menu)
  backStack: [],
  forwardStack: [],
};

const T = () => I18N[S.lang] || I18N.en;
const colorLabel = (c) => T()[c] || T().yellow;

// ---------------------------------------------------------------------------
// utils
// ---------------------------------------------------------------------------

function el(tag, cls = '', text = null) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text !== null && text !== undefined) node.textContent = text;
  return node;
}

const SVG_NS = 'http://www.w3.org/2000/svg';
const ICON_SPECS = {
  ask: [
    ['path', { d: 'M21 11.5a8.5 8.5 0 0 1-12.5 7.5L3 20.5l1.5-5A8.5 8.5 0 1 1 21 11.5Z' }],
    ['path', { class: 'ico-fill', d: 'M12 8.1Q12.6 11.4 15.9 12Q12.6 12.6 12 15.9Q11.4 12.6 8.1 12Q11.4 11.4 12 8.1Z' }],
  ],
  note: [
    ['path', { d: 'M12 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7' }],
    ['path', { d: 'M18.375 2.625a1 1 0 0 1 3 3l-9.013 9.014a2 2 0 0 1-.853.505l-2.873.84a.5.5 0 0 1-.62-.62l.84-2.873a2 2 0 0 1 .506-.852z' }],
  ],
  area: [
    ['path', { d: 'M4 8V6a2 2 0 0 1 2-2h2M4 16v2a2 2 0 0 0 2 2h2M16 4h2a2 2 0 0 1 2 2v2M16 20h2a2 2 0 0 0 2-2v-2' }],
  ],
  ai: [
    ['path', { d: 'M12 3Q13.1 10.9 21 12Q13.1 13.1 12 21Q10.9 13.1 3 12Q10.9 10.9 12 3Z' }],
  ],
  qa: [
    ['circle', { cx: '12', cy: '12', r: '9' }],
    ['path', { d: 'M9.6 9.3a2.6 2.6 0 0 1 4.9.9c0 1.6-2.5 2.1-2.5 3.3' }],
    ['circle', { class: 'ico-fill', cx: '12', cy: '16.8', r: '1' }],
  ],
};

function svgIco(name, cls = 'ico ico-xs') {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('class', cls);
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  for (const [tag, attrs] of ICON_SPECS[name] || []) {
    const node = document.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
    svg.appendChild(node);
  }
  return svg;
}

function setIconLabel(node, iconName, text) {
  if (!node) return;
  const lbl = el('span', 'btn-lbl', text);
  if (iconName) node.replaceChildren(svgIco(iconName), lbl);
  else node.replaceChildren(lbl);
}

function clamp(v, lo, hi) {
  return Math.min(hi, Math.max(lo, v));
}

function debounce(fn, ms) {
  let t;
  return (...args) => {
    clearTimeout(t);
    t = setTimeout(() => fn(...args), ms);
  };
}

function clone(o) {
  return o ? JSON.parse(JSON.stringify(o)) : o;
}

function hm(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const now = new Date();
  const p = (n) => String(n).padStart(2, '0');
  const t = `${p(d.getHours())}:${p(d.getMinutes())}`;
  return d.toDateString() === now.toDateString() ? t : `${d.getMonth() + 1}/${d.getDate()} ${t}`;
}

function relTime(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const s = (Date.now() - d.getTime()) / 1000;
  if (s < 60) return T().justNow;
  if (s < 3600) return T().mAgo(Math.floor(s / 60));
  if (s < 86400) return T().hAgo(Math.floor(s / 3600));
  if (s < 86400 * 30) return T().dAgo(Math.floor(s / 86400));
  return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
}

function bookPageFor(pdfPage) {
  const p = parseInt(pdfPage, 10) || 0;
  if (p <= 0) return '';
  const off = Number(S.doc?.pdf_offset) || 0;
  if (off !== 0) {
    const bp = p - off;
    if (bp > 0) return String(bp);
    const lbl = S.pageLabels?.[p - 1];
    return lbl ? String(lbl) : (S.lang === 'zh' ? `前言${p}` : `front-${p}`);
  }
  const lbl = S.pageLabels?.[p - 1];
  if (lbl && String(lbl).trim()) return String(lbl).trim();
  return String(p);
}

function loadPrefs() {
  try {
    const p = JSON.parse(localStorage.getItem('pdf-reader-prefs') || '{}');
    if (COLORS.includes(p.color)) S.color = p.color;
    if (p.defaultZoom === 'page-width' || p.defaultZoom === 'page-fit') S.defaultZoom = p.defaultZoom;
    else if (p.zoomMode === 'page-width' || p.zoomMode === 'page-fit') S.defaultZoom = p.zoomMode;
    S.zoomMode = S.defaultZoom;
    if (p.docZoom && typeof p.docZoom === 'object') {
      for (const [k, v] of Object.entries(p.docZoom)) {
        if (!v || typeof v !== 'object') continue;
        if (v.mode === 'custom' && Number.isFinite(v.scale) && v.scale >= 0.1 && v.scale <= 10) {
          S.docZoom[k] = { mode: 'custom', scale: v.scale };
        } else if (v.mode === 'page-width' || v.mode === 'page-fit') {
          S.docZoom[k] = { mode: v.mode };
        }
      }
    }
    S.night = Boolean(p.night);
    S.autoHideBar = Boolean(p.autoHideBar);
    S.showNativeAnnots = Boolean(p.showNativeAnnots);
    if (p.lang === 'zh' || p.lang === 'en') S.lang = p.lang;
  } catch {}
}

function savePrefs() {
  try {
    localStorage.setItem('pdf-reader-prefs', JSON.stringify({
      color: S.color,
      defaultZoom: S.defaultZoom,
      docZoom: S.docZoom,
      night: S.night,
      autoHideBar: S.autoHideBar,
      showNativeAnnots: S.showNativeAnnots,
      lang: S.lang,
    }));
  } catch {}
}

function cleanTitle(name) {
  const full = String(name || '').replace(/\.pdf$/i, '').trim();
  let t = full.replace(/\s*[(\uff08][^()\uff08\uff09]*(?:z-?lib|1lib|libgen|anna'?s[ -]archive)[^()\uff08\uff09]*[)\uff09]/gi, '').trim();
  const m = /^(.+?)\s*\(([^()]*[A-Za-z][^()]*)\)\s*$/.exec(t);
  if (m && m[1].trim().length >= 4) t = m[1].trim();
  return t || full;
}

let toastTimer = null;
function toast(msg, ms = 2600) {
  const t = $('toast');
  t.textContent = msg;
  t.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.add('hidden'), ms);
}

async function copyText(text, silent = false) {
  let copied = false;
  try {
    await navigator.clipboard.writeText(text);
    copied = true;
  } catch {
    const ta = el('textarea');
    ta.value = text;
    ta.style.cssText = 'position:fixed;opacity:0';
    document.body.append(ta);
    try {
      ta.select();
      copied = document.execCommand('copy');
    } catch {
      // Embedded hosts can disable both clipboard APIs.
    } finally {
      ta.remove();
    }
  }
  if (!silent) toast(copied ? T().copied : T().copyFailed);
  return copied;
}

async function copyPngDataUrl(dataUrl) {
  try {
    const res = await fetch(dataUrl);
    const blob = await res.blob();
    if (navigator.clipboard?.write && typeof ClipboardItem !== 'undefined') {
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
      toast(T().copiedImg);
      return true;
    }
  } catch {}
  toast(T().copyImgFail);
  return false;
}

function applyI18n() {
  const t = T();
  document.documentElement.lang = S.lang === 'zh' ? 'zh-CN' : 'en';
  $('empty-title').textContent = t.emptyTitle;
  $('empty-desc').textContent = t.emptyDesc;
  $('empty-hint').textContent = t.emptyHint;
  $('btn-empty-open').textContent = t.openLocalPdf;
  $('lib-menu-head').textContent = t.recentPdfs;
  $('btn-pick').textContent = t.openLocalPdf;
  $('btn-open-notes-root').textContent = t.openNotesFolder;
  $('drop-label').textContent = t.dropLabel;
  $('tab-toc-label').textContent = t.toc;
  $('tab-notes-label').textContent = t.notes;
  $('fchip-all').textContent = t.all;
  $('fchip-yellow').textContent = t.yellow;
  $('fchip-red').textContent = t.red;
  $('fchip-green').textContent = t.green;
  $('fchip-blue').textContent = t.blue;
  setIconLabel($('fchip-area'), 'area', t.areaChip);
  setIconLabel($('fchip-note'), 'note', t.noteChip);
  setIconLabel($('fchip-qa'), 'qa', t.qaChip);
  $('fchip-native').textContent = t.nativeChip;
  $('drawer-add-note').textContent = t.addNoteChip;
  $('sel-comment').textContent = t.noteBtn;
  setIconLabel($('sel-pin'), 'ask', t.pinBtn);
  $('sel-pin').title = t.pinTitle;
  if ($('sel-tray')) {
    $('sel-tray').textContent = t.addTrayBtn;
    $('sel-tray').title = t.addTrayTitle;
  }
  $('sel-copy').textContent = t.copyBtn;
  $('sel-followup-label').textContent = t.highlighted;
  $('sel-followup-comment').textContent = t.addComment;
  $('sel-followup-undo').textContent = t.undo;
  setIconLabel($('area-pin'), 'ask', t.areaPinBtn);
  $('area-pin').title = t.areaPinTitle;
  if ($('area-tray')) {
    $('area-tray').textContent = t.addTrayBtn;
    $('area-tray').title = t.addTrayTitle;
  }
  $('area-copy').textContent = t.copyImgBtn;
  setIconLabel($('pop-pin'), 'ask', t.pinCtx);
  $('pop-pin').title = t.pinTitle;
  $('pop-copy').textContent = t.copyBtn;
  $('pn-text').placeholder = t.pageNotePlaceholder;
  $('pn-cancel').textContent = t.cancel;
  $('pn-save').textContent = t.save;
  $('modal-cancel').textContent = t.cancel;
  $('modal-ok').textContent = t.ok;
  $('ctx-preview-btn').textContent = t.ctxPreview;
  $('ctx-preview-tip').textContent = t.ctxTip;
  $('offset-title').textContent = t.offsetTitle;
  $('offset-reset').textContent = t.resetZero;
  $('offset-save').textContent = t.apply;
  $('find-input').placeholder = t.findPlaceholder;
  $('crop-hint').textContent = t.cropHint;
  $('link-peek-cta').textContent = t.linkPeekCta;
  $('mi-initialize').textContent = S.lang === 'zh' ? 'PDF 初始化' : 'Initialize PDF';
  $('mi-knowledge').textContent = S.lang === 'zh' ? '知识导图与星图' : 'Knowledge map';
  if ($('mi-rotate')) $('mi-rotate').textContent = S.lang === 'zh' ? '旋转 90°' : 'Rotate 90°';
  if ($('btn-page-note')) {
    const nLabel = S.lang === 'zh' ? '右侧笔记栏 (N)' : 'Notes Sidebar (N)';
    $('btn-page-note').title = nLabel;
    $('btn-page-note').setAttribute('aria-label', nLabel);
  }
  if ($('btn-drawer')) {
    const dLabel = S.lang === 'zh' ? '右侧目录与笔记' : 'Contents & Notes Sidebar';
    $('btn-drawer').title = dLabel;
    $('btn-drawer').setAttribute('aria-label', dLabel);
  }
  if ($('btn-knowledge')) {
    const kLabel = S.lang === 'zh' ? '知识导图 (K)' : 'Knowledge Map (K)';
    $('btn-knowledge').title = kLabel;
    $('btn-knowledge').setAttribute('aria-label', kLabel);
  }
  $('mi-night').textContent = t.darkPages;
  renderAutoAnnotate();
  $('mi-autohide').textContent = t.autoHideBar;
  $('mi-native').textContent = t.showNativeAnnots;
  $('mi-lang').textContent = t.langToggle;
  $('mi-export').textContent = S.typora ? t.openTypora : t.openMd;
  $('mi-export-pdf').textContent = t.exportPdf;
  if ($('mi-project')) $('mi-project').textContent = S.lang === 'zh' ? '打开书本项目目录' : 'Open Book Project Folder';
  $('mi-reveal').textContent = t.showFinder;
  $('mi-external').textContent = t.openExternal;
  $('mi-tip').textContent = t.menuTip;
  $('mi-update').textContent = t.checkUpdates(S.version || '2.0.0');
  $('upd-copy').textContent = t.copyCmd;
  $('upd-open').textContent = t.openRelease;
  $('upd-close').textContent = t.close;
  $('btn-export').textContent = S.typora ? t.openTypora : t.openMd;
  $('btn-export-pdf').textContent = t.exportPdfShort;
  updateDocUI();
  updateZoomLabel();
  updateNavHistoryUI();
  renderContextChip();
  if (drawerOpen()) renderDrawer();
  window.__pdfReaderM1?.onLangChanged?.(S.lang);
}

// ---------------------------------------------------------------------------
// backend calls (all POST; window.sidecar.fetch adds the pane token)
// ---------------------------------------------------------------------------

function post(path, payload = {}) {
  if (window.sidecar?.fetch) return window.sidecar.fetch(path, { method: 'POST', body: JSON.stringify(payload) });
  return fetch(path, { method: 'POST', body: JSON.stringify(payload), headers: { 'Content-Type': 'application/json' } });
}

async function api(path, payload) {
  const res = await post(path, payload);
  let data = null;
  try {
    data = await res.json();
  } catch {}
  if (!res.ok) throw new Error(data?.error || `HTTP ${res.status}`);
  if (data && data.ok === false && !data.cancelled) throw new Error(data.error || 'Operation failed');
  return data || {};
}

async function apiBytes(path, payload) {
  const res = await post(path, payload);
  const type = res.headers.get('Content-Type') || '';
  if (!res.ok || type.includes('application/json')) {
    let msg = `HTTP ${res.status}`;
    try {
      msg = (await res.json()).error || msg;
    } catch {}
    throw new Error(msg);
  }
  return new Uint8Array(await res.arrayBuffer());
}

// ---------------------------------------------------------------------------
// theme (host pushes CSS variables onto :root)
// ---------------------------------------------------------------------------

function syncTheme() {
  const probe = el('span');
  probe.style.cssText = 'position:absolute;visibility:hidden;color:var(--background, #ffffff)';
  document.documentElement.appendChild(probe);
  const c = getComputedStyle(probe).color;
  probe.remove();
  const nums = (c.match(/[\d.]+/g) || []).map(Number);
  if (nums.length >= 3) {
    const scale = c.startsWith('color(') ? 1 : 255;
    const [r, g, b] = nums.slice(0, 3).map((v) => v / scale);
    document.documentElement.dataset.theme = 0.2126 * r + 0.7152 * g + 0.0722 * b < 0.45 ? 'dark' : 'light';
  }
}
syncTheme();
new MutationObserver(syncTheme).observe(document.documentElement, { attributes: true, attributeFilter: ['style'] });

// ---------------------------------------------------------------------------
// pdf.js viewer
// ---------------------------------------------------------------------------

const stage = $('stage');
const viewerShell = $('viewer-shell');
const container = $('viewer-container');
const eventBus = new pdfjsViewer.EventBus();
const linkService = new pdfjsViewer.PDFLinkService({ eventBus, externalLinkTarget: pdfjsViewer.LinkTarget.BLANK });
const findController = new pdfjsViewer.PDFFindController({ eventBus, linkService });
const pdfViewer = new pdfjsViewer.PDFViewer({
  container,
  viewer: $('viewer'),
  eventBus,
  linkService,
  findController,
  removePageBorders: true,
  textLayerMode: 1,
  annotationMode: pdfjsLib.AnnotationMode.ENABLE,
  l10n: new pdfjsViewer.GenericL10n(),
  imageResourcesPath: '/vendor/pdfjs/web/images/',
});
linkService.setViewer(pdfViewer);

// ---- Academic Navigation: Back / Forward History Stack (max 50) ----

let navSuppressHistory = false;

function currentScrollPos() {
  return {
    page: S.page || 1,
    topRatio: container.scrollHeight > 0 ? container.scrollTop / container.scrollHeight : 0,
  };
}

function pushNavHistory(entry = currentScrollPos()) {
  if (navSuppressHistory || !S.pdf) return;
  const top = S.backStack[S.backStack.length - 1];
  if (top && top.page === entry.page && Math.abs(top.topRatio - entry.topRatio) < 0.002) return;
  S.backStack.push(entry);
  if (S.backStack.length > 50) S.backStack.shift();
  S.forwardStack.length = 0;
  updateNavHistoryUI();
}

function restoreScrollPos(pos) {
  if (!S.pdf || !pos) return;
  navSuppressHistory = true;
  pdfViewer.currentPageNumber = clamp(pos.page || 1, 1, S.pages);
  requestAnimationFrame(() => {
    if (Number.isFinite(pos.topRatio) && container.scrollHeight > 0) {
      container.scrollTop = Math.max(0, Math.round(pos.topRatio * container.scrollHeight));
    }
    setTimeout(() => { navSuppressHistory = false; }, 60);
  });
}

function navBack() {
  if (!S.backStack.length || !S.pdf) return;
  const cur = currentScrollPos();
  const prev = S.backStack.pop();
  S.forwardStack.push(cur);
  if (S.forwardStack.length > 50) S.forwardStack.shift();
  restoreScrollPos(prev);
  updateNavHistoryUI();
}

function navForward() {
  if (!S.forwardStack.length || !S.pdf) return;
  const cur = currentScrollPos();
  const next = S.forwardStack.pop();
  S.backStack.push(cur);
  if (S.backStack.length > 50) S.backStack.shift();
  restoreScrollPos(next);
  updateNavHistoryUI();
}

function updateNavHistoryUI() {
  const bBack = $('btn-back');
  const bFwd = $('btn-forward');
  const lastBack = S.backStack[S.backStack.length - 1];
  const lastFwd = S.forwardStack[S.forwardStack.length - 1];
  bBack.disabled = !S.pdf || !S.backStack.length;
  bFwd.disabled = !S.pdf || !S.forwardStack.length;
  bBack.title = T().backTitle(lastBack?.page || 0);
  bFwd.title = T().fwdTitle(lastFwd?.page || 0);
}

$('btn-back').addEventListener('click', navBack);
$('btn-forward').addEventListener('click', navForward);

// Override goToDestination so internal links & TOC push history cleanly and avoid deferred focus bugs.
async function resolveDestTarget(dest) {
  const pdf = S.pdf;
  if (!pdf || !dest) return null;
  const explicit = typeof dest === 'string' ? await pdf.getDestination(dest) : await dest;
  if (!Array.isArray(explicit) || !explicit.length) return null;
  const [ref] = explicit;
  let pageNumber = 0;
  if (ref && typeof ref === 'object') pageNumber = pdf.cachedPageNumber?.(ref) || (await pdf.getPageIndex(ref)) + 1;
  else if (Number.isInteger(ref)) pageNumber = ref + 1;
  if (pdf !== S.pdf || pageNumber < 1 || pageNumber > S.pages) return null;
  return { pageNumber, explicit };
}

linkService.goToDestination = async (dest) => {
  try {
    const resolved = await resolveDestTarget(dest);
    if (!resolved) return;
    pushNavHistory();
    pdfViewer.scrollPageIntoView({
      pageNumber: resolved.pageNumber,
      destArray: resolved.explicit,
      ignoreDestinationZoom: true,
    });
  } catch (err) {
    console.error('goToDestination failed:', err);
  }
};

function pageView(n) {
  try {
    return pdfViewer.getPageView(n - 1) || null;
  } catch {
    return null;
  }
}

function visiblePages() {
  try {
    return [...pdfViewer._getVisiblePages().ids].sort((a, b) => a - b).slice(0, 8);
  } catch {
    return [S.page];
  }
}

eventBus.on('pagesinit', () => {
  if (S.zoomMode === 'custom' && Number.isFinite(S.customScale) && S.customScale >= 0.1 && S.customScale <= 10) {
    pdfViewer.currentScale = S.customScale;
  } else {
    pdfViewer.currentScaleValue = S.zoomMode === 'page-fit' ? 'page-fit' : 'page-width';
  }
  updateZoomLabel(pdfViewer.currentScale, pdfViewer.currentScaleValue);
  if (S.initialPage > 1) pdfViewer.currentPageNumber = S.initialPage;
  updatePageUI();
});

eventBus.on('pagechanging', ({ pageNumber }) => {
  S.page = pageNumber;
  updatePageUI();
  reportState();
  saveLastPage();
  window.__pdfReaderM1?.onPageChanged?.(S.page);
});

eventBus.on('scalechanging', ({ scale, presetValue }) => {
  updateZoomLabel(scale, presetValue);
  if (!presetValue && S.zoomMode === 'custom' && Number.isFinite(scale) && scale >= 0.1 && scale <= 10) {
    S.customScale = Math.round(scale * 10000) / 10000;
    if (S.doc) {
      S.docZoom[S.doc.id] = { mode: 'custom', scale: S.customScale };
      const keys = Object.keys(S.docZoom);
      if (keys.length > 60) delete S.docZoom[keys[0]];
    }
    savePrefs();
  }
});

eventBus.on('pagerendered', ({ pageNumber }) => {
  renderPageHighlights(pageNumber);
  maybeInjectOcrLayer(pageNumber);
});

eventBus.on('textlayerrendered', ({ pageNumber }) => {
  renderPageHighlights(pageNumber);
  anchorPageItems(pageNumber);
  maybeInjectOcrLayer(pageNumber);
});

const saveLastPage = debounce(() => {
  if (S.doc) api('/api/doc/meta', { doc: S.doc.id, fp: S.doc.fp, last_page: S.page }).catch(() => {});
}, 1500);

function updatePageUI() {
  const input = $('page-input');
  if (document.activeElement !== input) input.value = S.pdf ? String(S.page) : '–';
  $('page-count').textContent = S.pdf ? String(S.pages) : '–';
  const pill = $('book-page-pill');
  const bp = S.pdf ? bookPageFor(S.page) : '';
  const showBook = Boolean(S.pdf && bp && bp !== String(S.page));
  pill.textContent = showBook ? (S.lang === 'zh' ? `书${bp}` : `bk ${bp}`) : '';
  pill.classList.toggle('hidden', !showBook);
}

function updateZoomLabel(scale = pdfViewer.currentScale, preset = pdfViewer.currentScaleValue) {
  const label = $('btn-zoom-mode');
  if (preset === 'page-width') label.textContent = T().width;
  else if (preset === 'page-fit') label.textContent = T().pageFit;
  else label.textContent = `${Math.round((scale || 1) * 100)}%`;
}

function setZoomMode(mode) {
  S.zoomMode = mode;
  if (mode === 'page-width' || mode === 'page-fit') S.defaultZoom = mode;
  if (S.doc) S.docZoom[S.doc.id] = { mode };
  if (S.pdf) pdfViewer.currentScaleValue = mode;
  savePrefs();
}

function zoomBy(factor, origin) {
  if (!S.pdf) return;
  S.zoomMode = 'custom';
  pdfViewer.updateScale({ scaleFactor: factor, drawingDelay: 250, ...(origin ? { origin } : {}) });
}

function rotatePages() {
  if (!S.pdf) return;
  const next = ((pdfViewer.pagesRotation || 0) + 90) % 360;
  pdfViewer.pagesRotation = next;
  toast(T().rotated(next));
}

let pinchAcc = 1;
let pinchRaf = 0;
container.addEventListener('wheel', (e) => {
  if (!e.ctrlKey && !e.metaKey) return;
  e.preventDefault();
  pinchAcc *= Math.exp(-e.deltaY / 120);
  const origin = [e.clientX, e.clientY];
  if (pinchRaf) return;
  pinchRaf = requestAnimationFrame(() => {
    pinchRaf = 0;
    if (Math.abs(pinchAcc - 1) < 0.02) return;
    const f = pinchAcc;
    pinchAcc = 1;
    zoomBy(f, origin);
  });
}, { passive: false });

// Responsive layout: drawer always docks on right; split-vertical only on narrow panes (< 640px)
const appEl = $('app');
let resizeRaf = 0;
function syncResponsiveLayout() {
  const sw = stage.clientWidth;
  stage.classList.toggle('wide', sw >= 680);
  stage.classList.toggle('split-vertical', sw < 640);
  const aw = appEl?.clientWidth || sw;
  appEl?.classList.toggle('compact', aw < 620);
  appEl?.classList.toggle('ultra-compact', aw < 400);
  const vw = viewerShell.clientWidth;
  viewerShell.classList.toggle('compact', vw < 620);
  viewerShell.classList.toggle('ultra-compact', vw < 400);
}
const layoutResizeObserver = new ResizeObserver(() => {
  syncResponsiveLayout();
  hideSelToolbar();
  hideLinkPeek();
  if (!S.pdf || (S.zoomMode !== 'page-width' && S.zoomMode !== 'page-fit')) return;
  cancelAnimationFrame(resizeRaf);
  resizeRaf = requestAnimationFrame(() => {
    pdfViewer.currentScaleValue = S.zoomMode;
  });
});
layoutResizeObserver.observe(stage);
layoutResizeObserver.observe(viewerShell);

// ---- Fixed 38px top bar (opt-in Auto-hide when S.autoHideBar === true) ----

const topbar = $('topbar');

function barLocked() {
  return !S.autoHideBar || !S.pdf
    || !$('findbar').classList.contains('hidden')
    || !$('library-menu').classList.contains('hidden')
    || !$('more-menu').classList.contains('hidden')
    || !$('offset-popover').classList.contains('hidden')
    || Boolean(window.__pdfReaderM1?.isNotesSplitOpen?.())
    || Boolean(window.__pdfReaderM1?.isKnowledgeOpen?.())
    || drawerOpen()
    || topbar.contains(document.activeElement)
    || topbar.matches(':hover');
}

function showBar() {
  topbar.classList.remove('tucked');
  document.body.classList.remove('bar-tucked');
}

function tuckBar() {
  if (barLocked()) return;
  topbar.classList.add('tucked');
  document.body.classList.add('bar-tucked');
}

container.addEventListener('scroll', () => {
  hideSelToolbar();
  hideLinkPeek();
  if (container.scrollTop < 40) showBar();
}, { passive: true });

container.addEventListener('wheel', (e) => {
  if (!S.autoHideBar || e.ctrlKey || e.metaKey) return;
  if (e.deltaY > 12) tuckBar();
  else if (e.deltaY < -10) showBar();
}, { passive: true });

appEl?.addEventListener('pointermove', (e) => {
  if (!S.autoHideBar) return;
  const top = appEl.getBoundingClientRect().top;
  if (e.clientY - top < 44) showBar();
});

// ---------------------------------------------------------------------------
// Internal Link Hover Peek (350ms, 320x180 offscreen canvas preview)
// ---------------------------------------------------------------------------

let peekTimer = 0;
let peekDest = null;
let peekActiveAnchor = null;
let peekRenderTask = null;

function hideLinkPeek() {
  clearTimeout(peekTimer);
  peekTimer = 0;
  peekDest = null;
  peekActiveAnchor = null;
  if (peekRenderTask) {
    try { peekRenderTask.cancel(); } catch {}
    peekRenderTask = null;
  }
  $('link-peek').classList.add('hidden');
}

function extractInternalDest(anchorEl) {
  if (!anchorEl) return null;
  const rawHref = anchorEl.getAttribute('href') || '';
  if (!rawHref.startsWith('#')) return null;
  const hash = rawHref.slice(1);
  if (!hash) return null;
  try {
    const decoded = decodeURIComponent(hash);
    if (decoded.startsWith('[')) {
      const parsed = JSON.parse(decoded);
      if (Array.isArray(parsed)) return parsed;
    }
    return decoded;
  } catch {
    return hash;
  }
}

async function showLinkPeek(anchorEl, dest) {
  const pdf = S.pdf;
  if (!pdf) return;
  const resolved = await resolveDestTarget(dest);
  if (!resolved || pdf !== S.pdf || peekActiveAnchor !== anchorEl) return;
  const { pageNumber, explicit } = resolved;
  const page = await pdf.getPage(pageNumber);
  if (pdf !== S.pdf || peekActiveAnchor !== anchorEl) return;

  const peek = $('link-peek');
  const canvas = $('link-peek-canvas');
  const cssW = 320;
  const cssH = 152;
  const dpr = Math.min(2, window.devicePixelRatio || 1);

  const baseVp = page.getViewport({ scale: 1 });
  const scale = (cssW * dpr) / Math.max(1, baseVp.width);
  const vp = page.getViewport({ scale });

  // Estimate vertical offset from explicit dest array (XYZ / FitH / FitR)
  let destTopPx = 0;
  const fitType = explicit[1]?.name;
  if (fitType === 'XYZ' && typeof explicit[3] === 'number') {
    const [, vy] = vp.convertToViewportPoint(0, explicit[3]);
    destTopPx = clamp(vy - 24 * dpr, 0, Math.max(0, vp.height - cssH * dpr));
  } else if ((fitType === 'FitH' || fitType === 'FitBH') && typeof explicit[2] === 'number') {
    const [, vy] = vp.convertToViewportPoint(0, explicit[2]);
    destTopPx = clamp(vy - 20 * dpr, 0, Math.max(0, vp.height - cssH * dpr));
  } else if (fitType === 'FitR' && typeof explicit[5] === 'number') {
    const [, vy] = vp.convertToViewportPoint(0, explicit[5]);
    destTopPx = clamp(vy - 16 * dpr, 0, Math.max(0, vp.height - cssH * dpr));
  }

  canvas.width = Math.round(cssW * dpr);
  canvas.height = Math.round(cssH * dpr);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  if (peekRenderTask) {
    try { peekRenderTask.cancel(); } catch {}
  }
  const renderTask = page.render({
    canvasContext: ctx,
    viewport: vp,
    transform: [1, 0, 0, 1, 0, -destTopPx],
  });
  peekRenderTask = renderTask;
  try {
    await renderTask.promise;
  } catch {
    return;
  }
  if (pdf !== S.pdf || peekActiveAnchor !== anchorEl) return;

  peekDest = dest;
  $('link-peek-label').textContent = T().linkPeekPage(T().shortPage(pageNumber, bookPageFor(pageNumber)));
  const ar = anchorEl.getBoundingClientRect();
  placeFloating(peek, { x: (ar.left + ar.right) / 2, top: ar.top, bottom: ar.bottom });
}

container.addEventListener('pointerover', (e) => {
  const a = e.target.closest?.('.annotationLayer a');
  if (!a || a === peekActiveAnchor) return;
  const dest = extractInternalDest(a);
  if (!dest) return;
  clearTimeout(peekTimer);
  peekActiveAnchor = a;
  peekTimer = setTimeout(() => {
    showLinkPeek(a, dest).catch(() => {});
  }, 350);
});

container.addEventListener('pointerout', (e) => {
  const a = e.target.closest?.('.annotationLayer a');
  if (!a || a !== peekActiveAnchor) return;
  const rel = e.relatedTarget;
  if (rel && (a.contains(rel) || $('link-peek').contains(rel))) return;
  clearTimeout(peekTimer);
  peekTimer = setTimeout(() => {
    if (!$('link-peek').matches(':hover')) hideLinkPeek();
  }, 160);
});

$('link-peek').addEventListener('pointerleave', (e) => {
  if (peekActiveAnchor && e.relatedTarget && peekActiveAnchor.contains(e.relatedTarget)) return;
  hideLinkPeek();
});

$('link-peek').addEventListener('click', () => {
  const dest = peekDest;
  hideLinkPeek();
  if (dest) linkService.goToDestination(dest);
});

// ---------------------------------------------------------------------------
// OCR cached transparent text layer (for scanned PDFs)
// ---------------------------------------------------------------------------

async function maybeInjectOcrLayer(pageNumber) {
  if (!S.doc || !S.pdf || S.ocrChecked.has(pageNumber)) return;
  const div = pageView(pageNumber)?.div;
  if (!div) return;
  const tl = div.querySelector(':scope > .textLayer');
  if (tl && (tl.textContent || '').replace(/\s+/g, '').length >= 4) {
    S.ocrChecked.add(pageNumber);
    return;
  }
  S.ocrChecked.add(pageNumber);
  const { doc, pdf } = S;
  try {
    const r = await api('/api/doc/ocr', { doc: doc.id, page: pageNumber });
    if (S.pdf !== pdf || !r.cached || !Array.isArray(r.blocks) || !r.blocks.length) return;
    const curDiv = pageView(pageNumber)?.div;
    if (!curDiv) return;
    let layer = curDiv.querySelector(':scope > .pr-ocr-layer');
    if (!layer) {
      layer = el('div', 'pr-ocr-layer');
      curDiv.append(layer);
    }
    const frag = document.createDocumentFragment();
    for (const b of r.blocks) {
      const box = b.bbox || b.rect;
      const text = String(b.text || '').trim();
      if (!text || !Array.isArray(box) || box.length !== 4) continue;
      const span = el('span', 'pr-ocr-span', text);
      span.style.left = `${box[0] * 100}%`;
      span.style.top = `${box[1] * 100}%`;
      span.style.width = `${box[2] * 100}%`;
      span.style.height = `${box[3] * 100}%`;
      span.style.fontSize = `${Math.max(8, Math.round(box[3] * curDiv.clientHeight * 0.85))}px`;
      frag.append(span);
    }
    layer.replaceChildren(frag);
  } catch {}
}

// ---------------------------------------------------------------------------
// documents
// ---------------------------------------------------------------------------

function showLoading(text) {
  $('loading-text').textContent = text;
  $('loading').classList.remove('hidden');
}
function hideLoading() {
  $('loading').classList.add('hidden');
}

function showEmpty() {
  const list = $('empty-recent');
  list.replaceChildren();
  const recent = S.library.filter((d) => !d.missing).slice(0, 6);
  if (recent.length) {
    list.append(el('div', 'menu-head', T().recentPdfs));
    for (const d of recent) list.append(libraryButton(d));
  }
  $('empty').classList.remove('hidden');
}
function hideEmpty() {
  $('empty').classList.add('hidden');
}

function updateDocUI() {
  $('doc-title').textContent = S.doc ? cleanTitle(S.doc.name) : T().openPdf;
  $('btn-library').title = S.doc ? `${S.doc.name}\n${S.doc.path}` : T().recentPdfs;
  updatePageUI();
  updateCounts();
  updateNavHistoryUI();
}

function askPassword(retry) {
  return new Promise((resolve) => {
    const modal = $('modal');
    const input = $('modal-input');
    $('modal-title').textContent = retry ? T().pwRetry : T().pwPrompt;
    input.value = '';
    modal.classList.remove('hidden');
    input.focus();
    const done = (val) => {
      modal.classList.add('hidden');
      $('modal-ok').onclick = null;
      $('modal-cancel').onclick = null;
      input.onkeydown = null;
      resolve(val);
    };
    $('modal-ok').onclick = () => done(input.value);
    $('modal-cancel').onclick = () => done(null);
    input.onkeydown = (e) => {
      if (e.key === 'Enter') done(input.value);
      if (e.key === 'Escape') done(null);
    };
  });
}

const LAZY_LOAD_BYTES = 16 * 1024 * 1024;
const RANGE_CHUNK = 1024 * 1024;
const SCAN_BLOCK = 8 * RANGE_CHUNK;

async function pdfSource(doc, token) {
  const { size } = await api('/api/pdf/info', { doc: doc.id });
  if (size <= LAZY_LOAD_BYTES) return { data: await apiBytes('/api/pdf', { doc: doc.id }) };
  const first = await apiBytes('/api/pdf/range', { doc: doc.id, begin: 0, end: Math.min(size, RANGE_CHUNK) });
  const transport = new pdfjsLib.PDFDataRangeTransport(size, first);

  const fetchBytes = async (b, e) => {
    const parts = [];
    for (let x = b; x < e; x += SCAN_BLOCK) {
      const load = () => apiBytes('/api/pdf/range', { doc: doc.id, begin: x, end: Math.min(e, x + SCAN_BLOCK) });
      parts.push(load().catch(() => load()));
    }
    const chunks = await Promise.all(parts);
    if (chunks.length === 1) return chunks[0];
    const out = new Uint8Array(e - b);
    let off = 0;
    for (const c of chunks) {
      out.set(c, off);
      off += c.length;
    }
    return out;
  };

  const windows = [];
  let last = null;
  let dir = 0;
  let streak = 0;
  transport.requestDataRange = (begin, end) => {
    let win = windows.find((w) => w.b <= begin && end <= w.e);
    let owner = false;
    if (!win) {
      const d = !last ? 0 : begin === last.end ? 1 : end === last.begin ? -1 : 0;
      streak = d !== 0 && d === dir ? streak + 1 : d !== 0 ? 1 : 0;
      dir = d;
      let b = begin;
      let e = end;
      if (streak >= 2 && dir > 0) e = Math.min(size, Math.max(end, begin + SCAN_BLOCK));
      if (streak >= 2 && dir < 0) b = Math.max(0, Math.min(begin, end - SCAN_BLOCK));
      win = { b, e, promise: fetchBytes(b, e) };
      owner = true;
      windows.push(win);
      if (windows.length > 8) windows.shift();
      win.promise.finally(() => setTimeout(() => {
        const i = windows.indexOf(win);
        if (i >= 0) windows.splice(i, 1);
      }, 3000));
    }
    last = { begin, end };
    const upto = owner && dir > 0 ? win.e : end;
    win.promise
      .then((data) => {
        if (token === S.loadToken) transport.onDataRange(begin, data.subarray(begin - win.b, upto - win.b));
      })
      .catch((err) => globalThis.__pdfReaderReport?.('error', `range ${begin}-${end}: ${err.message}`));
  };
  transport.transportReady();
  return { range: transport, rangeChunkSize: RANGE_CHUNK, disableAutoFetch: true, disableStream: true };
}

async function openDoc(doc, { page = 0 } = {}) {
  if (!doc) return;
  if (S.doc && S.pdf && doc.id === S.doc.id && doc.fp === S.loadedFp) {
    if (page) goToPage(page, { recordHistory: true });
    return;
  }
  const token = ++S.loadToken;
  closeFloating();
  cancelAreaDraft();
  showLoading(T().opening(cleanTitle(doc.name)));
  let source;
  try {
    source = await pdfSource(doc, token);
  } catch (err) {
    globalThis.__pdfReaderReport?.('error', `open ${doc.name}: ${err.message}`, err.stack);
    if (token === S.loadToken) {
      hideLoading();
      toast(err.message);
      if (!S.pdf) showEmpty();
    }
    return;
  }
  if (token !== S.loadToken) return;
  const task = pdfjsLib.getDocument({ ...DOC_OPTIONS, ...source });
  task.onPassword = (update, reason) => {
    askPassword(reason === pdfjsLib.PasswordResponses.INCORRECT_PASSWORD).then((pw) => {
      if (pw === null) task.destroy();
      else update(pw);
    });
  };
  let pdf;
  try {
    pdf = await task.promise;
  } catch (err) {
    globalThis.__pdfReaderReport?.('error', `parse ${doc.name}: ${err?.message || err}`, err?.stack);
    if (token === S.loadToken) {
      hideLoading();
      if (!/destroyed|cancel/i.test(String(err?.message))) toast(err?.message || String(err));
      if (!S.pdf) showEmpty();
    }
    return;
  }
  if (token !== S.loadToken) {
    pdf.destroy();
    return;
  }
  // The annotation bridge targets S.doc. Drain edits before replacing it.
  const saved = await window.__pdfReaderM1?.flushNotes?.();
  if (token !== S.loadToken || saved === false) {
    pdf.destroy();
    if (token === S.loadToken) hideLoading();
    return;
  }
  const old = S.pdf;
  const dz = S.docZoom[doc.id];
  if (dz?.mode === 'custom' && Number.isFinite(dz.scale) && dz.scale >= 0.1 && dz.scale <= 10) {
    S.zoomMode = 'custom';
    S.customScale = dz.scale;
  } else if (dz?.mode === 'page-width' || dz?.mode === 'page-fit') {
    S.zoomMode = dz.mode;
  } else {
    S.zoomMode = S.defaultZoom;
  }
  Object.assign(S, {
    pdf,
    doc,
    loadedFp: doc.fp,
    pages: pdf.numPages,
    page: 1,
    pageLabels: null,
    items: [],
    itemsReady: false,
    markdownPending: false,
    markdownRevision: 0,
    nativeAnnots: [],
    sig: '',
    libSig: '',
    activeId: null,
    popId: null,
    outline: null,
    initialPage: clamp(page || doc.last_page || 1, 1, pdf.numPages),
    backStack: [],
    forwardStack: [],
  });
  lastSelection = null;
  anchoring = new Set();
  S.unanchorable.clear();
  S.ocrChecked.clear();
  undoStack.length = 0;
  redoStack.length = 0;
  // Clear pinned context from previous document
  if (S.activeContext && S.activeContext.doc_id !== doc.id) {
    S.activeContext = null;
    renderContextChip();
  }
  pdfViewer.setDocument(pdf);
  linkService.setDocument(pdf, null);
  if (old) old.destroy();
  hideEmpty();
  hideLoading();
  updateDocUI();
  window.__pdfReaderM1?.onDocOpened?.(S.doc);
  container.focus({ preventScroll: true });

  try {
    await refreshItems();
  } catch (err) {
    toast(err.message);
  }
  if (pdf !== S.pdf) return;

  api('/api/doc/meta', { doc: doc.id, fp: doc.fp, pages: pdf.numPages }).catch(() => {});

  pdf.getMetadata().then(({ info }) => {
    if (pdf === S.pdf && info?.Title) api('/api/doc/meta', { doc: doc.id, fp: doc.fp, meta_title: String(info.Title) }).catch(() => {});
  }).catch(() => {});

  // Auto-read embedded PDF page labels (Roman numerals / printed numbers)
  pdf.getPageLabels().then((labels) => {
    if (pdf !== S.pdf) return;
    if (Array.isArray(labels) && labels.some((l, idx) => l && String(l).trim() !== String(idx + 1))) {
      S.pageLabels = labels;
      api('/api/doc/meta', { doc: doc.id, fp: doc.fp, page_labels: labels }).catch(() => {});
      updatePageUI();
      if (drawerOpen()) renderDrawer();
      reportState();
    }
  }).catch(() => {});

  pdf.getOutline().then((o) => {
    if (pdf !== S.pdf) return;
    S.outline = o || [];
    if (drawerOpen() && S.drawerTab === 'toc') renderDrawer();
  }).catch(() => {
    if (pdf === S.pdf) S.outline = [];
  });

  if (S.showNativeAnnots) loadNativeAnnots();
  reportState({ immediate: true, sendActiveContext: true });
  loadLibrary().catch(() => {});
}

async function openDocById(id, page = 0) {
  const r = await api('/api/open', { doc: id });
  await openDoc(r.doc, { page });
}

async function openPath(path, page = 0) {
  const r = await api('/api/open', { path });
  await openDoc(r.doc, { page });
}

async function pickAndOpen() {
  closeFloating();
  try {
    const r = await api('/api/pick');
    if (r.cancelled) return;
    await openDoc(r.doc);
  } catch (err) {
    toast(err.message);
  }
}

async function loadLibrary() {
  const r = await api('/api/library');
  S.library = r.docs || [];
  S.typora = Boolean(r.typora);
  if (r.version) S.version = String(r.version).replace(/^v/i, '');
  if (r.channel) S.channel = String(r.channel);
  $('btn-export').textContent = S.typora ? T().openTypora : T().openMd;
  $('mi-export').textContent = S.typora ? T().openTypora : T().openMd;
  $('mi-update').textContent = T().checkUpdates(S.version || '2.0.0');
}

async function loadNativeAnnots() {
  if (!S.doc) return;
  const pdf = S.pdf;
  try {
    const r = await api('/api/doc/native-annots', { doc: S.doc.id });
    if (S.pdf !== pdf) return;
    S.nativeAnnots = Array.isArray(r.items) ? r.items : [];
    renderAllHighlights();
    updateCounts();
    if (drawerOpen()) renderDrawer();
  } catch {}
}

function goToPage(n, { recordHistory = false } = {}) {
  if (!S.pdf) return;
  const target = clamp(Math.round(n) || 1, 1, S.pages);
  if (recordHistory && target !== S.page) pushNavHistory();
  pdfViewer.currentPageNumber = target;
}

// ---------------------------------------------------------------------------
// Book Page Offset Popover
// ---------------------------------------------------------------------------

function openOffsetPopover() {
  if (!S.doc || !S.pdf) return;
  const pop = $('offset-popover');
  if (!pop.classList.contains('hidden')) {
    pop.classList.add('hidden');
    return;
  }
  closeFloating();
  const phys = S.page || 1;
  const curOffset = Number(S.doc.pdf_offset) || 0;
  const suggestedBook = Math.max(1, phys - curOffset);
  $('offset-prefix').innerHTML = `${esc(T().offsetPrefix(phys))} `;
  $('offset-input').value = String(curOffset === 0 ? 1 : suggestedBook);
  $('offset-hint').textContent = curOffset === 0 ? T().offsetHintZero : T().offsetHintVal(curOffset);
  const btn = $('btn-page-offset').getBoundingClientRect();
  const host = (appEl || viewerShell).getBoundingClientRect();
  pop.classList.remove('hidden');
  const w = pop.offsetWidth;
  pop.style.left = `${clamp((btn.left + btn.right) / 2 - host.left - w / 2, 6, Math.max(6, host.width - w - 6))}px`;
  pop.style.top = `${Math.max(42, btn.bottom - host.top + 4)}px`;
  $('offset-input').focus();
  $('offset-input').select();
}

async function savePageOffset(newOffset) {
  if (!S.doc) return;
  const off = parseInt(newOffset, 10) || 0;
  try {
    const r = await api('/api/doc/meta', { doc: S.doc.id, fp: S.doc.fp, pdf_offset: off });
    if (r.doc) S.doc = { ...S.doc, ...r.doc };
    else S.doc.pdf_offset = off;
    $('offset-popover').classList.add('hidden');
    updatePageUI();
    renderContextChip();
    if (drawerOpen()) renderDrawer();
    reportState({ immediate: true });
    toast(T().offsetSaved(off));
  } catch (err) {
    toast(err.message);
  }
}

$('btn-page-offset').addEventListener('click', openOffsetPopover);
$('offset-save').addEventListener('click', () => {
  const bookNum = parseInt($('offset-input').value, 10);
  if (!Number.isFinite(bookNum)) return;
  const newOffset = (S.page || 1) - bookNum;
  savePageOffset(newOffset);
});
$('offset-reset').addEventListener('click', () => savePageOffset(0));
$('offset-input').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    $('offset-save').click();
  } else if (e.key === 'Escape') {
    e.preventDefault();
    $('offset-popover').classList.add('hidden');
  }
});

// ---------------------------------------------------------------------------
// Pinned Context Chip (Pure Context Supply Mode)
// ---------------------------------------------------------------------------

let contextPreviewRequest = null;

function hideContextPreview() {
  contextPreviewRequest = null;
  $('ctx-preview').classList.add('hidden');
  revokeThumbUrl($('ctx-preview-img'));
}

function renderContextChip() {
  const chip = $('ctx-chip');
  const ac = S.activeContext;
  if (!ac || !S.doc || (ac.doc_id && ac.doc_id !== S.doc.id)) {
    chip.classList.add('hidden');
    hideContextPreview();
    return;
  }
  const pageText = T().shortPage(ac.page, bookPageFor(ac.page));
  $('ctx-chip-text').textContent = ac.kind === 'area' ? T().ctxPinnedArea(pageText) : T().ctxPinnedSel(pageText);
  chip.classList.remove('hidden');
}

function toggleContextPreview() {
  const box = $('ctx-preview');
  const ac = S.activeContext;
  if (!ac || !box.classList.contains('hidden')) {
    hideContextPreview();
    return;
  }
  const pageText = T().pageLabel(ac.page, bookPageFor(ac.page));
  setIconLabel($('ctx-preview-title'), ac.kind === 'area' ? 'area' : 'ask', pageText);
  const img = $('ctx-preview-img');
  const qEl = $('ctx-preview-quote');
  if (ac.kind === 'area') {
    qEl.classList.add('hidden');
    img.classList.remove('hidden');
    if (ac.dataUrl) {
      img.src = ac.dataUrl;
    } else {
      const request = {};
      contextPreviewRequest = request;
      loadCaptureThumb(img, ac.image || '__context__', {
        noCache: !ac.image,
        isCurrent: () => contextPreviewRequest === request && S.activeContext === ac,
      });
    }
  } else {
    img.classList.add('hidden');
    qEl.classList.remove('hidden');
    qEl.textContent = ac.quote || '';
  }
  box.classList.remove('hidden');
}

const MODE_KEY = 'pdf-reader-annotation-mode';
let modeSaving = false;
let revoking = false;
let lastStateSent = 0;
let leaseTimer = 0;
let leaseFailed = false;

function currentConversation() {
  return String(window.sidecar?.conversationId ?? params.get('conversationId') ?? '').trim();
}

function renderAutoAnnotate() {
  const btn = $('btn-auto-annotate');
  const zh = S.lang === 'zh';
  const label = zh ? 'AI 回答自动写入批注' : 'Always annotate AI answers';
  const warning = revoking
    ? (zh ? '尚未确认关闭。旧授权最长仍有效 30 秒，正在重试。' : 'Opt-out pending. Prior access can last up to 30 seconds. Retrying.')
    : leaseFailed ? (zh ? '未能续期。旧授权最长仍有效 30 秒，正在重试。' : 'Renewal failed. Prior access can last up to 30 seconds. Retrying.') : '';
  $('auto-annotate-label').textContent = revoking ? (zh ? '关闭中' : 'Disabling…')
    : leaseFailed ? (zh ? '同步失败' : 'Sync failed') : (zh ? '自动批注' : 'Auto-note');
  btn.classList.toggle('active', S.autoAnnotate);
  btn.setAttribute('aria-pressed', String(S.autoAnnotate));
  btn.setAttribute('aria-label', warning || label);
  btn.setAttribute('aria-busy', String(modeSaving || revoking));
  btn.disabled = modeSaving;
  btn.title = warning || label + (S.autoAnnotate ? (zh ? ' · 已开启' : ' · On') : (zh ? ' · 已关闭' : ' · Off'));
  window.__pdfReaderM1?.renderTray();
}

function annotationRenewalFailed() {
  if (revoking || !S.autoAnnotate || !S.doc || leaseFailed) return;
  leaseFailed = true;
  S.annotationSession = '';
  renderAutoAnnotate();
  toast($('btn-auto-annotate').title);
}

function setAnnotationMode(mode, enabled) {
  clearTimeout(leaseTimer);
  leaseFailed = false;
  S.annotationMode = mode.revision;
  S.autoAnnotate = enabled;
  S.annotationSession = '';
  S.annotationRevision = '';
  renderAutoAnnotate();
}

async function readAnnotationMode() {
  try {
    // A new or reloaded tab may itself be offline. Preserve a pending opt-out
    // until the server confirms it, even if this first lookup fails.
    if (!modeSaving && !revoking && localStorage.getItem(MODE_KEY) === 'revoking') {
      revoking = true;
      setAnnotationMode({ revision: S.annotationMode }, true);
    }
    const mode = await api('/api/annotation-mode', {});
    if (modeSaving) return;
    const saved = localStorage.getItem(MODE_KEY);
    revoking = saved === 'revoking' && mode.enabled;
    setAnnotationMode(mode, mode.enabled && (revoking || saved === mode.revision));
  } catch {
    // Never infer consent just from a browser preference, or report a pending revoke as successful.
    if (!modeSaving && !revoking) setAnnotationMode({ revision: '' }, false);
  }
}

async function changeAnnotationMode(enabled) {
  if (modeSaving) return;
  modeSaving = true;
  if (!enabled) {
    revoking = true;
    clearTimeout(leaseTimer);
    try { localStorage.setItem(MODE_KEY, 'revoking'); } catch {}
  }
  renderAutoAnnotate();
  try {
    // Revocation bypasses queued state uploads and takes effect before the UI says "off".
    const mode = await api('/api/annotation-mode', { enabled, expected: S.annotationMode });
    if (mode.enabled !== enabled) throw new Error('Setting not confirmed');
    revoking = false;
    try { localStorage.setItem(MODE_KEY, enabled ? mode.revision : ''); } catch {}
    setAnnotationMode(mode, enabled);
    void reportState({ immediate: true });
    toast(enabled
      ? (S.lang === 'zh' ? '已开启自动批注。宿主对话需支持 MCP 写回。' : 'Auto-annotation on. Host chat requires MCP writeback.')
      : (S.lang === 'zh' ? '已关闭自动批注' : 'Auto-annotation off'));
  } catch {
    if (enabled) {
      toast(S.lang === 'zh' ? '未确认开启，请检查连接后重试。' : 'Enable not confirmed. Check the connection and retry.');
      void readAnnotationMode();
    } else {
      // A normal state write is an additional fail-closed path if just this endpoint failed.
      void reportState({ immediate: true });
      toast($('btn-auto-annotate').title);
    }
  } finally {
    modeSaving = false;
    renderAutoAnnotate();
  }
}

$('btn-auto-annotate').addEventListener('click', () => changeAnnotationMode(!S.autoAnnotate && !revoking));
window.addEventListener('storage', e => {
  if (e.key !== MODE_KEY) return;
  if (e.newValue === 'revoking') {
    revoking = true;
    clearTimeout(leaseTimer);
    renderAutoAnnotate();
  }
  void readAnnotationMode();
});

async function prepareAutoAnnotation() {
  if (!S.autoAnnotate || revoking || !await reportState({ immediate: true })) return null;
  if (!S.autoAnnotate || revoking || !S.annotationSession || S.cid !== currentConversation()) return null;
  return { auto_annotate: true, annotation_session: S.annotationSession, cid: S.cid };
}

async function setActiveContext(ctx) {
  if (!ctx || !S.doc) {
    S.activeContext = null;
    renderContextChip();
    await reportState({ immediate: true, sendActiveContext: true });
    toast(T().ctxCleared);
    return;
  }
  const page = ctx.page || S.page || 1;
  const bp = bookPageFor(page);
  S.activeContext = {
    kind: ctx.kind === 'area' ? 'area' : 'selection',
    doc_id: S.doc.id,
    page,
    book_page: bp,
    quote: String(ctx.quote || '').slice(0, 4000),
    bbox: ctx.bbox || null,
    dataUrl: ctx.dataUrl || '',
    image: ctx.image || '',
    updated_at: new Date().toISOString(),
  };
  renderContextChip();
  const published = await reportState({ immediate: true, sendActiveContext: true, includeImageUpload: Boolean(ctx.dataUrl) });
  // In standalone mode, also put a concise hint on clipboard so user can paste or just ask
  if (window.__PDF_READER_STANDALONE__) {
    const ref = `[PDF: ${cleanTitle(S.doc.name)}, ${T().shortPage(page, bp)}]${ctx.quote ? ` "${ctx.quote.slice(0, 140)}"` : ' [Area capture pinned]'}`;
    const canAnnotate = published && S.autoAnnotate && !revoking && S.annotationSession && S.cid === currentConversation();
    const instruction = canAnnotate ? (S.lang === 'zh'
      ? '请先调用 pdf_current()，按 annotation_request 将本次完整回答写回 PDF 批注。'
      : 'Call pdf_current() and follow annotation_request to save the full answer as a PDF annotation.') : '';
    copyText(ref + (instruction ? '\n' + instruction : ''), true).catch(() => {});
    toast(T().ctxPinnedStandalone, 3200);
  } else {
    toast(T().ctxPinnedToast, 2600);
  }
}

$('ctx-preview-btn').addEventListener('click', toggleContextPreview);
$('ctx-preview-close').addEventListener('click', hideContextPreview);
$('ctx-clear-btn').addEventListener('click', () => setActiveContext(null));

// ---------------------------------------------------------------------------
// annotations: local state
// ---------------------------------------------------------------------------

async function refreshItems() {
  if (!S.doc) return;
  const { pdf, sig } = S;
  const r = await api('/api/doc', { doc: S.doc.id });
  if (S.pdf !== pdf || S.sig !== sig || r.doc?.fp !== S.loadedFp) return;
  S.items = r.items || [];
  S.itemsReady = true;
  S.sig = r.sig || '';
  if (r.doc && r.doc.fp === S.doc.fp) S.doc = { ...S.doc, ...r.doc };
  afterItemsChanged();
}

function upsertLocal(item) {
  const i = S.items.findIndex((x) => x.id === item.id);
  if (i >= 0) S.items[i] = item;
  else S.items.push(item);
}

function removeLocal(id) {
  S.items = S.items.filter((x) => x.id !== id);
}

function itemById(id) {
  return S.items.find((x) => x.id === id) || null;
}

function afterItemsChanged() {
  for (const item of S.items) {
    if (item.anchor_fp && item.anchor_fp !== S.doc?.fp) item.rects = [];
  }
  renderAllHighlights();
  anchorAllRendered();
  updateCounts();
  if (drawerOpen()) renderDrawer();
  window.__pdfReaderM1?.onItemsChanged?.(S.items);
}

function updateCounts() {
  const total = S.items.length + (S.showNativeAnnots ? S.nativeAnnots.length : 0);
  const hasQa = S.items.some((x) => x.kind === 'qa');
  const hasNative = S.showNativeAnnots && S.nativeAnnots.length > 0;
  $('fchip-qa').classList.toggle('hidden', !hasQa);
  $('fchip-native').classList.toggle('hidden', !hasNative);
  $('tab-notes-count').textContent = total ? String(total) : '';
  const badge = $('badge-count');
  badge.textContent = String(total);
  badge.classList.toggle('hidden', total === 0);
}

// ---------------------------------------------------------------------------
// highlight, area, native & spotlight layer
// ---------------------------------------------------------------------------

let taskAnchor = null;

function showTaskAnchor(task, label, brand = null) {
  const brandId = brand?.id || 'generic';
  const brandName = brand?.name || 'AI';
  const stalled = Boolean(task?.stalled);
  if (
    taskAnchor
    && taskAnchor.id === task?.id
    && taskAnchor.label === label
    && taskAnchor.brandId === brandId
    && taskAnchor.stalled === stalled
  ) return;
  const previous = taskAnchor?.page;
  taskAnchor = task?.doc_id === S.doc?.id && task?.anchor_page
    ? {
      id: task.id,
      page: task.anchor_page,
      bbox: task.anchor_bbox,
      label,
      stalled,
      brandId,
      brandName,
    }
    : null;
  if (previous && previous !== taskAnchor?.page) renderPageHighlights(previous);
  if (taskAnchor) renderPageHighlights(taskAnchor.page);
}

function renderPageHighlights(n) {
  const div = pageView(n)?.div;
  if (!div) return;
  let layer = div.querySelector(':scope > .pr-hl-layer');
  const items = S.items.filter((it) => it.page === n && Array.isArray(it.rects) && it.rects.length);
  const natives = S.showNativeAnnots
    ? S.nativeAnnots.filter((it) => it.page === n && Array.isArray(it.rects) && it.rects.length)
    : [];
  const anchor = taskAnchor?.page === n ? taskAnchor : null;
  if (!items.length && !natives.length && !anchor) {
    layer?.remove();
    return;
  }
  if (!layer) {
    layer = el('div', 'pr-hl-layer');
    const cw = div.querySelector(':scope > .canvasWrapper');
    if (cw) cw.after(layer);
    else div.prepend(layer);
  }
  const frag = document.createDocumentFragment();
  if (anchor) {
    const [x, y, w = 0, height = 0] = anchor.bbox || [0.04, 0.05, 0, 0];
    if (w > 0 && height > 0) {
      const box = el('div', `pr-task-bbox${anchor.stalled ? ' is-stalled' : ''}`);
      box.dataset.agent = anchor.brandId;
      box.style.cssText = `left:${x * 100}%;top:${y * 100}%;width:${w * 100}%;height:${height * 100}%`;
      frag.append(box);
    }
    const chip = el('div', `pr-task-anchor${anchor.stalled ? ' is-stalled' : ''}`);
    chip.dataset.agent = anchor.brandId;
    chip.title = anchor.label || '';
    chip.setAttribute('aria-label', anchor.label || '');
    const ax = w > 0 ? Math.min(0.96, x + w) : x;
    chip.style.left = `clamp(4px, calc(${ax * 100}% - 10px), calc(100% - 26px))`;
    chip.style.top = `clamp(4px, calc(${y * 100}% - 10px), calc(100% - 26px))`;
    const beacon = window.__pdfReaderM1?.createAgentBeacon
      ? window.__pdfReaderM1.createAgentBeacon(anchor.brandId, { breathing: !anchor.stalled, size: 20 })
      : el('span', anchor.stalled ? 'ai-status-dot' : 'ai-status-dot breathing');
    chip.append(beacon);
    frag.append(chip);
  }
  for (const it of natives) {
    for (const r of it.rects) {
      const box = el('div', 'pr-native');
      box.dataset.id = it.id;
      box.style.cssText = `left:${r[0] * 100}%;top:${r[1] * 100}%;width:${r[2] * 100}%;height:${r[3] * 100}%`;
      frag.append(box);
    }
  }
  for (const it of items) {
    const active = it.id === S.activeId ? ' active' : '';
    const color = COLORS.includes(it.color) ? it.color : 'yellow';
    const cls = it.kind === 'qa'
      ? `pr-qa${active}`
      : isAreaAnchor(it)
        ? `pr-area c-${color}${active}`
        : `pr-hl c-${color}${active}`;
    for (const r of it.rects) {
      const box = el('div', cls);
      box.dataset.id = it.id;
      box.style.cssText = `left:${r[0] * 100}%;top:${r[1] * 100}%;width:${r[2] * 100}%;height:${r[3] * 100}%`;
      frag.append(box);
    }
    if (isEditableAnchor(it) && String(it.comment || '').trim()) {
      const last = it.rects[it.rects.length - 1];
      const badge = el('div', `pr-badge c-${color}`);
      badge.dataset.id = it.id;
      badge.style.cssText = `left:${(last[0] + last[2]) * 100}%;top:${last[1] * 100}%`;
      frag.append(badge);
    }
  }
  layer.replaceChildren(frag);
}

function renderAllHighlights() {
  if (!S.pdf) return;
  for (let n = 1; n <= S.pages; n += 1) {
    if (pageView(n)?.div) renderPageHighlights(n);
  }
}

function flashItem(id) {
  for (const node of container.querySelectorAll(`[data-id="${CSS.escape(id)}"]`)) {
    node.classList.remove('flash');
    void node.offsetWidth;
    node.classList.add('flash');
  }
}

function showSpotlight(pageNum, rects) {
  const div = pageView(pageNum)?.div;
  if (!div || !rects?.length) return;
  for (const old of container.querySelectorAll('.pr-spotlight')) old.remove();
  const nodes = [];
  for (const r of rects) {
    const box = el('div', 'pr-spotlight');
    box.style.cssText = `left:${r[0] * 100}%;top:${r[1] * 100}%;width:${r[2] * 100}%;height:${r[3] * 100}%`;
    div.append(box);
    nodes.push(box);
  }
  setTimeout(() => {
    for (const n of nodes) n.remove();
  }, 3500);
}

// ---- geometry ----

function textNodesUnder(root) {
  const out = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let n;
  while ((n = walker.nextNode())) {
    if (n.parentElement?.closest('.endOfContent')) continue;
    out.push(n);
  }
  return out;
}

function mergeRects(rects) {
  rects.sort((a, b) => (a[1] + a[3] / 2) - (b[1] + b[3] / 2) || a[0] - b[0]);
  const out = [];
  for (const r of rects) {
    const last = out[out.length - 1];
    if (last) {
      const overlap = Math.min(last[1] + last[3], r[1] + r[3]) - Math.max(last[1], r[1]);
      const gap = r[0] - (last[0] + last[2]);
      if (overlap > Math.min(last[3], r[3]) * 0.55 && gap < 0.015 && r[0] + r[2] > last[0] - 0.015) {
        const x0 = Math.min(last[0], r[0]);
        const y0 = Math.min(last[1], r[1]);
        const x1 = Math.max(last[0] + last[2], r[0] + r[2]);
        const y1 = Math.max(last[1] + last[3], r[1] + r[3]);
        out[out.length - 1] = [x0, y0, x1 - x0, y1 - y0];
        continue;
      }
    }
    out.push(r);
  }
  return out.map((r) => r.map((v) => Math.round(v * 10000) / 10000));
}

function rangeRects(range, pageDiv) {
  const pr = pageDiv.getBoundingClientRect();
  if (!pr.width || !pr.height) return [];
  const nodes = [];
  const root = range.commonAncestorContainer;
  if (root.nodeType === Node.TEXT_NODE) nodes.push(root);
  else {
    for (const n of textNodesUnder(root)) if (range.intersectsNode(n)) nodes.push(n);
  }
  const rects = [];
  for (const n of nodes) {
    const r = document.createRange();
    r.setStart(n, n === range.startContainer ? range.startOffset : 0);
    r.setEnd(n, n === range.endContainer ? range.endOffset : n.length);
    if (r.collapsed) continue;
    for (const c of r.getClientRects()) {
      if (c.width < 0.5 || c.height < 0.5) continue;
      const x0 = clamp((c.left - pr.left) / pr.width, 0, 1);
      const y0 = clamp((c.top - pr.top) / pr.height, 0, 1);
      const x1 = clamp((c.right - pr.left) / pr.width, 0, 1);
      const y1 = clamp((c.bottom - pr.top) / pr.height, 0, 1);
      if (x1 - x0 <= 0 || y1 - y0 <= 0 || y1 - y0 > 0.25) continue;
      rects.push([x0, y0, x1 - x0, y1 - y0]);
    }
  }
  return mergeRects(rects);
}

const CJK = /[\u2e80-\u9fff\uf900-\ufaff\uff00-\uffef]/;
function cleanQuote(s) {
  const lines = String(s || '').replace(/\r\n?/g, '\n').split('\n')
    .map((l) => l.replace(/[ \t\u00a0]+/g, ' ').trim())
    .filter(Boolean);
  let out = '';
  for (const l of lines) {
    if (!out) {
      out = l;
      continue;
    }
    const a = out.slice(-1);
    const b = l[0];
    if (CJK.test(a) || CJK.test(b)) out += l;
    else if (a === '-' && /[a-z]/.test(b)) out = out.slice(0, -1) + l;
    else out += ` ${l}`;
  }
  return out.slice(0, 4000);
}

function captureSelection() {
  const sel = window.getSelection();
  if (!sel || sel.isCollapsed || !sel.rangeCount || !S.pdf) return [];
  const range = sel.getRangeAt(0);
  if (!container.contains(range.commonAncestorContainer)) return [];
  const parts = [];
  const subs = [];
  for (let n = 1; n <= S.pages; n += 1) {
    const div = pageView(n)?.div;
    const tl = div?.querySelector(':scope > .textLayer') || div?.querySelector(':scope > .pr-ocr-layer');
    if (!tl || !range.intersectsNode(tl)) continue;
    const tlr = document.createRange();
    tlr.selectNodeContents(tl);
    const sub = document.createRange();
    if (range.compareBoundaryPoints(Range.START_TO_START, tlr) > 0) sub.setStart(range.startContainer, range.startOffset);
    else sub.setStart(tlr.startContainer, tlr.startOffset);
    if (range.compareBoundaryPoints(Range.END_TO_END, tlr) < 0) sub.setEnd(range.endContainer, range.endOffset);
    else sub.setEnd(tlr.endContainer, tlr.endOffset);
    if (sub.collapsed) continue;
    subs.push({ n, div, tl, tlr, sub });
  }
  for (const { n, div, tl, tlr, sub } of subs) {
    const rects = rangeRects(sub, div);
    if (!rects.length) continue;
    sel.removeAllRanges();
    sel.addRange(sub);
    const quote = cleanQuote(sel.toString());
    if (!quote) continue;
    const before = document.createRange();
    before.setStart(tlr.startContainer, tlr.startOffset);
    before.setEnd(sub.startContainer, sub.startOffset);
    const full = tl.textContent || '';
    const off = before.toString().length;
    const len = sub.toString().length;
    parts.push({
      page: n,
      quote,
      rects,
      prefix: full.slice(Math.max(0, off - 32), off),
      suffix: full.slice(off + len, off + len + 32),
    });
  }
  sel.removeAllRanges();
  sel.addRange(range);
  return parts;
}

// ---- lazy anchoring of agent-made highlights ----

const SKIP_CHAR = /[\s\u00ad\u2010\u2011-]/;
function compactStr(s) {
  let out = '';
  for (let i = 0; i < s.length; i += 1) {
    if (SKIP_CHAR.test(s[i])) continue;
    for (const c of s[i].normalize('NFKC').toLowerCase()) if (!SKIP_CHAR.test(c)) out += c;
  }
  return out;
}

function locateQuote(tl, pageDiv, quote) {
  const nodes = textNodesUnder(tl);
  if (!nodes.length) return null;
  let text = '';
  const atNode = [];
  const atOff = [];
  for (const node of nodes) {
    const s = node.nodeValue || '';
    for (let i = 0; i < s.length; i += 1) {
      if (SKIP_CHAR.test(s[i])) continue;
      for (const c of s[i].normalize('NFKC').toLowerCase()) {
        if (SKIP_CHAR.test(c)) continue;
        text += c;
        atNode.push(node);
        atOff.push(i);
      }
    }
  }
  const q = compactStr(String(quote || ''));
  if (!q) return null;
  let start = text.indexOf(q);
  let end = start >= 0 ? start + q.length - 1 : -1;
  if (start < 0 && q.length >= 18) {
    const k = Math.min(16, Math.floor(q.length / 3));
    const head = q.slice(0, k);
    const tail = q.slice(-k);
    for (let s = text.indexOf(head); s >= 0; s = text.indexOf(head, s + 1)) {
      const e = text.indexOf(tail, s + k);
      if (e >= 0 && e + k - s <= q.length * 1.5 + 8) {
        start = s;
        end = e + k - 1;
        break;
      }
    }
  }
  if (start < 0) return null;
  const range = document.createRange();
  range.setStart(atNode[start], atOff[start]);
  range.setEnd(atNode[end], Math.min(atOff[end] + 1, atNode[end].length));
  const rects = rangeRects(range, pageDiv);
  return rects.length ? rects : null;
}

let anchoring = new Set();
function anchorPageItems(n) {
  if (!S.doc) return;
  const div = pageView(n)?.div;
  const tl = div?.querySelector(':scope > .textLayer');
  if (!tl || !tl.textContent) return;
  const todo = S.items.filter((it) => it.page === n && (it.kind === 'highlight' || it.kind === 'qa' || it.kind === 'ai_note')
    && !(it.rects && it.rects.length) && String(it.quote || '').trim()
    && !anchoring.has(it.id) && !S.unanchorable.has(it.id));
  if (!todo.length) return;
  const { doc, pdf } = S;
  const pending = anchoring;
  for (const it of todo) {
    const rects = locateQuote(tl, div, it.quote);
    if (!rects) {
      S.unanchorable.add(it.id);
      continue;
    }
    pending.add(it.id);
    api('/api/annot/anchor', { doc: doc.id, fp: doc.fp, id: it.id, rects, expected_version: it.edit_version })
      .then(saved => {
        // Keep geometry and its edit token together. Never refresh an undo
        // entry or a draft that still represents the pre-anchor version.
        if (S.pdf !== pdf || itemById(it.id) !== it) return;
        Object.assign(it, { rects: saved.rects, anchor_fp: doc.fp, edit_version: saved.edit_version });
        S.sig = 'dirty:' + (++localMutation);
        renderPageHighlights(n);
        if (drawerOpen()) renderDrawer();
      })
      .catch(() => {
        if (S.pdf === pdf) {
          S.unanchorable.add(it.id);
          S.sig = '';
        }
      })
      .finally(() => pending.delete(it.id));
  }
}

function anchorAllRendered() {
  if (!S.pdf) return;
  for (let n = 1; n <= S.pages; n += 1) {
    if (S.items.some((it) => it.page === n && !(it.rects && it.rects.length) && it.quote)) anchorPageItems(n);
  }
}

// ---------------------------------------------------------------------------
// creating / editing annotations (+ undo / redo)
// ---------------------------------------------------------------------------

const undoStack = [];
const redoStack = [];

function pushHistory(entry) {
  undoStack.push(entry);
  if (undoStack.length > 80) undoStack.shift();
  redoStack.length = 0;
}

// Polls are serialized. A local write or note load can still overtake a poll.
let mirrorEpoch = 0;
function reportMirrorStatus(result) {
  const revision = result.markdown_revision;
  if (typeof revision !== 'number') {
    if (result.markdown_pending) {
      S.markdownPending = true;
      mirrorEpoch++;
    }
    return;
  }
  if (revision < S.markdownRevision || typeof result.markdown_pending !== 'boolean') return;
  // A local response invalidates any older in-flight poll, even if its
  // pending flag is unchanged. Polls check the epoch before calling here.
  mirrorEpoch++;
  if (revision === S.markdownRevision && result.markdown_pending === S.markdownPending) return;
  S.markdownRevision = revision;
  S.markdownPending = result.markdown_pending;
  if (S.markdownPending) {
    toast(S.lang === 'zh' ? '批注已保存。请在笔记面板中检查并合并 Markdown。'
      : 'Annotation saved. Review the Markdown merge in Notes.');
  }
}

let localMutation = 0;
async function saveItem(item, imageBase64 = '', restore = false) {
  const pdf = S.pdf;
  const payload = { doc: S.doc.id, fp: S.loadedFp, item, restore,
    expected_version: item.edit_version ?? itemById(item.id)?.edit_version };
  if (imageBase64) payload.image_base64 = imageBase64;
  const r = await api('/api/annot/upsert', payload);
  if (S.pdf !== pdf) return null;
  reportMirrorStatus(r);
  upsertLocal(r.item);
  S.sig = 'dirty:' + (++localMutation); // A local delta is not a snapshot of concurrent writes.
  return r.item;
}

async function removeItem(id, expected = itemById(id)?.edit_version) {
  const pdf = S.pdf;
  const r = await api('/api/annot/delete', { doc: S.doc.id, fp: S.loadedFp, id, expected_version: expected });
  if (S.pdf !== pdf) return null;
  reportMirrorStatus(r);
  removeLocal(id);
  S.sig = 'dirty:' + (++localMutation); // A local delta is not a snapshot of concurrent writes.
  return r.item;
}

async function applyHistory(entry, direction) {
  if (!S.doc) return;
  const pdf = S.pdf;
  const forward = direction === 'redo';
  try {
    if (entry.type === 'create' || entry.type === 'delete') {
      const recreate = (entry.type === 'create') === forward;
      for (const it of entry.items) {
        if (recreate) Object.assign(it, await saveItem(clone(it), '', true));
        else await removeItem(it.id, it.edit_version);
        if (S.pdf !== pdf) return;
      }
    } else if (entry.type === 'update') {
      const target = forward ? entry.after : entry.before;
      const source = forward ? entry.before : entry.after;
      Object.assign(target, await saveItem({ ...clone(target), edit_version: source.edit_version }));
    }
  } catch (err) {
    toast(err.message);
    return false;
  }
  if (S.pdf !== pdf) return false;
  closePopover(false);
  afterItemsChanged();
  return true;
}

async function undo() {
  const e = undoStack.pop();
  if (!e) return toast(T().nothingUndo);
  const pdf = S.pdf;
  if (!await applyHistory(e, 'undo')) return;
  if (S.pdf !== pdf) return;
  redoStack.push(e);
  toast(T().undone);
}

async function redo() {
  const e = redoStack.pop();
  if (!e) return toast(T().nothingRedo);
  const pdf = S.pdf;
  if (!await applyHistory(e, 'redo')) return;
  if (S.pdf !== pdf) return;
  undoStack.push(e);
  toast(T().redone);
}

let followupTimer = 0;
let lastFollowupItem = null;

function showFollowupBar(item, anchor) {
  clearTimeout(followupTimer);
  lastFollowupItem = item;
  $('sel-main-row').classList.add('hidden');
  $('sel-followup-row').classList.remove('hidden');
  const bar = $('sel-toolbar');
  placeFloating(bar, anchor);
  followupTimer = setTimeout(() => {
    hideSelToolbar();
  }, 2500);
}

async function createFromSelection(color, { withComment = false, showFollowup = false } = {}) {
  if (!S.doc) return;
  const anchor = selectionAnchor();
  const parts = captureSelection();
  window.getSelection()?.removeAllRanges();
  if (!showFollowup) hideSelToolbar();
  if (!parts.length) return hideSelToolbar();
  const pdf = S.pdf;
  const created = [];
  for (const p of parts) {
    try {
      const saved = await saveItem({ kind: 'highlight', color, ...p });
      if (saved) created.push(saved);
    } catch (err) {
      toast(err.message);
    }
    if (S.pdf !== pdf) return;
  }
  if (!created.length) return hideSelToolbar();
  pushHistory({ type: 'create', items: created.map(clone) });
  afterItemsChanged();
  reportState();
  if (withComment) {
    hideSelToolbar();
    openPopover(created[0], { focus: true });
  } else if (showFollowup && anchor) {
    showFollowupBar(created[0], anchor);
  }
}

async function updateItem(id, patch) {
  const before = itemById(id);
  if (!before) return null;
  try {
    const after = await saveItem({ id, ...patch });
    if (!after) return null;
    pushHistory({ type: 'update', before: clone(before), after: clone(after) });
    afterItemsChanged();
    return after;
  } catch (err) {
    toast(err.message);
    return null;
  }
}

async function deleteItems(ids, expectedVersion) {
  const pdf = S.pdf;
  const gone = [];
  for (const id of ids) {
    const it = itemById(id);
    if (!it) continue;
    try {
      await removeItem(id, expectedVersion ?? it.edit_version);
      gone.push(clone(it));
    } catch (err) {
      toast(err.message);
    }
    if (S.pdf !== pdf) return false;
  }
  if (gone.length) {
    pushHistory({ type: 'delete', items: gone });
    afterItemsChanged();
    toast(T().deletedUndo);
  }
  return gone.length === ids.length;
}

// ---------------------------------------------------------------------------
// pen / area mode / colours
// ---------------------------------------------------------------------------

function setPen(on) {
  S.pen = Boolean(on) && Boolean(S.doc);
  if (S.pen) setAreaMode(false);
  document.body.classList.toggle('pen-on', S.pen);
  $('btn-pen').classList.toggle('active', S.pen);
  $('pen-palette').classList.toggle('hidden', !S.pen);
  if (S.pen) hideSelToolbar();
}

function setAreaMode(on) {
  S.areaMode = Boolean(on) && Boolean(S.doc);
  if (S.areaMode) setPen(false);
  document.body.classList.toggle('area-on', S.areaMode);
  $('btn-area').classList.toggle('active', S.areaMode);
  if (S.areaMode) {
    hideSelToolbar();
    closePopover(true);
  }
}

function setColor(c) {
  if (!COLORS.includes(c)) return;
  S.color = c;
  for (const b of document.querySelectorAll('.palette .swatch')) b.classList.toggle('active', b.dataset.color === c);
  document.documentElement.style.setProperty('--pen-select', PEN_SELECT[c]);
  document.documentElement.style.setProperty('--pen-dot', SWATCH[c]);
  savePrefs();
}

function togglePen() {
  if (!S.doc) return toast(T().openFirst);
  setPen(!S.pen);
  toast(S.pen ? T().penOn : T().penOff);
}

function toggleAreaMode() {
  if (!S.doc) return toast(T().openFirst);
  setAreaMode(!S.areaMode);
  toast(S.areaMode ? T().areaOn : T().areaOff);
}

$('btn-pen').addEventListener('click', togglePen);
$('pen-close').addEventListener('click', () => setPen(false));
$('btn-area').addEventListener('click', toggleAreaMode);
$('btn-page-note').addEventListener('click', openPageNote);
$('btn-rotate')?.addEventListener('click', rotatePages);
$('btn-knowledge')?.addEventListener('click', () => window.__pdfReaderM1?.openKnowledge?.());

for (const b of document.querySelectorAll('.palette .swatch')) {
  b.addEventListener('click', () => {
    setColor(b.dataset.color);
    if (S.doc && !S.pen) setPen(true);
  });
}

// ---------------------------------------------------------------------------
// 1-Step Area Marquee Tool (A or Option/Alt + drag anywhere)
// ---------------------------------------------------------------------------

let areaDrag = null;
let areaDraft = null; // { page, bbox: [x,y,w,h], dataUrl, anchor }

function cancelAreaDraft() {
  areaDraft = null;
  $('area-draft-box').classList.add('hidden');
  $('area-toolbar').classList.add('hidden');
}

/** High-res 2.5x-3x crop of a normalized bbox [x,y,w,h] on `pageNumber` using pdf.js page render (with HiDPI canvas fallback). */
async function renderHighResCrop(pageNumber, pageDiv, bbox) {
  const [nx, ny, nw, nh] = bbox;
  try {
    const page = await S.pdf.getPage(pageNumber);
    const rotation = (page.rotate + (pdfViewer.pagesRotation || 0)) % 360;
    const baseVp = page.getViewport({ scale: 1, rotation });
    const rawW = Math.max(1, baseVp.width * nw);
    const rawH = Math.max(1, baseVp.height * nh);
    const maxScaleForCap = 2200 / Math.max(rawW, rawH);
    const targetScale = clamp(Math.min(2.8, maxScaleForCap), 1.5, 3.0);
    const vp = page.getViewport({ scale: targetScale, rotation });

    const out = document.createElement('canvas');
    out.width = Math.max(2, Math.round(vp.width * nw));
    out.height = Math.max(2, Math.round(vp.height * nh));
    const ctx = out.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, out.width, out.height);

    const tx = -vp.width * nx;
    const ty = -vp.height * ny;
    await page.render({
      canvasContext: ctx,
      viewport: vp,
      transform: [1, 0, 0, 1, tx, ty],
    }).promise;
    return out.toDataURL('image/png');
  } catch {
    // Fallback: slice existing HiDPI rendered canvas
    const canvas = pageDiv.querySelector('.canvasWrapper canvas') || pageDiv.querySelector('canvas');
    if (!canvas || !canvas.width || !canvas.height) return '';
    const sx = nx * canvas.width;
    const sy = ny * canvas.height;
    const sw = Math.max(2, nw * canvas.width);
    const sh = Math.max(2, nh * canvas.height);
    const out = document.createElement('canvas');
    out.width = Math.round(sw);
    out.height = Math.round(sh);
    const ctx = out.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, out.width, out.height);
    ctx.drawImage(canvas, sx, sy, sw, sh, 0, 0, out.width, out.height);
    return out.toDataURL('image/png');
  }
}

container.addEventListener('pointerdown', (e) => {
  if (!S.pdf || e.button !== 0) return;
  const triggerByAlt = e.altKey && !e.metaKey && !e.ctrlKey;
  if (!S.areaMode && !triggerByAlt) return;
  if (e.target.closest?.('button, input, textarea, .floating')) return;
  e.preventDefault();
  e.stopPropagation();
  hideSelToolbar();
  closePopover(true);
  cancelAreaDraft();
  const sh = viewerShell.getBoundingClientRect();
  areaDrag = { x0: e.clientX, y0: e.clientY, x1: e.clientX, y1: e.clientY, sh };
  const box = $('crop-box');
  box.style.cssText = `left:${e.clientX - sh.left}px;top:${e.clientY - sh.top}px;width:0;height:0`;
  box.classList.remove('hidden');
  $('crop-overlay').classList.remove('hidden');
  $('crop-hint').classList.add('hidden');
}, true);

window.addEventListener('pointermove', (e) => {
  if (!areaDrag) return;
  areaDrag.x1 = e.clientX;
  areaDrag.y1 = e.clientY;
  const { x0, y0, sh } = areaDrag;
  const left = Math.min(x0, e.clientX) - sh.left;
  const top = Math.min(y0, e.clientY) - sh.top;
  const w = Math.abs(e.clientX - x0);
  const h = Math.abs(e.clientY - y0);
  $('crop-box').style.cssText = `left:${left}px;top:${top}px;width:${w}px;height:${h}px`;
});

window.addEventListener('pointerup', async (e) => {
  if (!areaDrag) return;
  const drag = areaDrag;
  areaDrag = null;
  $('crop-overlay').classList.add('hidden');
  $('crop-box').classList.add('hidden');
  $('crop-hint').classList.remove('hidden');

  const rect = {
    left: Math.min(drag.x0, e.clientX),
    top: Math.min(drag.y0, e.clientY),
    right: Math.max(drag.x0, e.clientX),
    bottom: Math.max(drag.y0, e.clientY),
  };
  if (rect.right - rect.left < 12 || rect.bottom - rect.top < 12) return;

  // Find the page with the largest intersection with rect
  let best = null;
  for (const pageDiv of container.querySelectorAll('.page')) {
    const pr = pageDiv.getBoundingClientRect();
    const ix0 = Math.max(rect.left, pr.left);
    const iy0 = Math.max(rect.top, pr.top);
    const ix1 = Math.min(rect.right, pr.right);
    const iy1 = Math.min(rect.bottom, pr.bottom);
    if (ix1 - ix0 < 6 || iy1 - iy0 < 6) continue;
    const area = (ix1 - ix0) * (iy1 - iy0);
    if (!best || area > best.area) {
      best = { pageDiv, pr, ix0, iy0, ix1, iy1, area, page: Number(pageDiv.dataset.pageNumber) || S.page };
    }
  }
  if (!best) {
    toast(T().areaOutside);
    return;
  }

  const bbox = [
    Math.round(clamp((best.ix0 - best.pr.left) / best.pr.width, 0, 1) * 10000) / 10000,
    Math.round(clamp((best.iy0 - best.pr.top) / best.pr.height, 0, 1) * 10000) / 10000,
    Math.round(clamp((best.ix1 - best.ix0) / best.pr.width, 0, 1) * 10000) / 10000,
    Math.round(clamp((best.iy1 - best.iy0) / best.pr.height, 0, 1) * 10000) / 10000,
  ];
  const dataUrl = await renderHighResCrop(best.page, best.pageDiv, bbox);
  if (!dataUrl) {
    toast(T().areaOutside);
    return;
  }

  const sh = viewerShell.getBoundingClientRect();
  const draftBox = $('area-draft-box');
  draftBox.style.cssText = `left:${best.ix0 - sh.left}px;top:${best.iy0 - sh.top}px;width:${best.ix1 - best.ix0}px;height:${best.iy1 - best.iy0}px`;
  draftBox.classList.remove('hidden');

  const anchor = { x: (best.ix0 + best.ix1) / 2, top: best.iy0, bottom: best.iy1 };
  areaDraft = { page: best.page, bbox, dataUrl, anchor };
  placeFloating($('area-toolbar'), anchor);
});

$('area-toolbar').addEventListener('mousedown', (e) => e.preventDefault());
$('area-toolbar').addEventListener('click', async (e) => {
  const color = e.target.closest('[data-area-color]')?.dataset.areaColor;
  const act = e.target.closest('[data-area-act]')?.dataset.areaAct;
  const draft = areaDraft;
  if (!draft) return;

  if (color) {
    cancelAreaDraft();
    try {
      const b64 = draft.dataUrl.replace(/^data:image\/png;base64,/i, '');
      const saved = await saveItem({
        kind: 'area',
        page: draft.page,
        color,
        rects: [draft.bbox],
        comment: '',
      }, b64);
      if (saved) {
        pushHistory({ type: 'create', items: [clone(saved)] });
        afterItemsChanged();
        toast(T().areaSaved);
      }
    } catch (err) {
      toast(err.message);
    }
    return;
  }
  if (act === 'pin') {
    cancelAreaDraft();
    await setActiveContext({
      kind: 'area',
      page: draft.page,
      bbox: draft.bbox,
      dataUrl: draft.dataUrl,
    });
    return;
  }
  if (act === 'tray') {
    cancelAreaDraft();
    window.__pdfReaderM1?.requestAddToTray?.({
      page: draft.page,
      kind: 'area',
      bbox: draft.bbox,
      image_data_url: draft.dataUrl,
    });
    return;
  }
  if (act === 'copy') {
    cancelAreaDraft();
    await copyPngDataUrl(draft.dataUrl);
    return;
  }
  if (act === 'cancel') {
    cancelAreaDraft();
  }
});

// ---------------------------------------------------------------------------
// floating UI: selection toolbar, highlight/area popover, page note, menus
// ---------------------------------------------------------------------------

function placeFloating(node, anchor) {
  const st = viewerShell.getBoundingClientRect();
  node.classList.remove('hidden');
  const w = node.offsetWidth;
  const h = node.offsetHeight;
  let x = anchor.x - st.left - w / 2;
  let y = anchor.top - st.top - h - 8;
  const minTop = 8;
  if (y < minTop) y = anchor.bottom - st.top + 8;
  y = clamp(y, minTop, Math.max(minTop, st.height - h - 8));
  x = clamp(x, 6, Math.max(6, st.width - w - 6));
  node.style.left = `${x}px`;
  node.style.top = `${y}px`;
}

function selectionAnchor() {
  const sel = window.getSelection();
  if (!sel || sel.isCollapsed || !sel.rangeCount) return null;
  const rects = [...sel.getRangeAt(0).getClientRects()].filter((r) => r.width > 1 && r.height > 1 && r.height < 140);
  if (!rects.length) return null;
  const left = Math.min(...rects.map((r) => r.left));
  const right = Math.max(...rects.map((r) => r.right));
  return { x: (left + right) / 2, top: Math.min(...rects.map((r) => r.top)), bottom: Math.max(...rects.map((r) => r.bottom)) };
}

function selectionInViewer() {
  const sel = window.getSelection();
  if (!sel || sel.isCollapsed || !sel.rangeCount) return false;
  const node = sel.getRangeAt(0).commonAncestorContainer;
  const elNode = node.nodeType === Node.TEXT_NODE ? node.parentElement : node;
  return Boolean(elNode && container.contains(elNode) && (
    elNode.closest('.textLayer') || elNode.closest('.pr-ocr-layer') || elNode.querySelector?.('.textLayer') || elNode.closest('.pdfViewer')
  ));
}

function showSelToolbar() {
  const anchor = selectionAnchor();
  if (!anchor) return hideSelToolbar();
  clearTimeout(followupTimer);
  lastFollowupItem = null;
  $('sel-main-row').classList.remove('hidden');
  $('sel-followup-row').classList.add('hidden');
  placeFloating($('sel-toolbar'), anchor);
}

function hideSelToolbar() {
  clearTimeout(followupTimer);
  followupTimer = 0;
  lastFollowupItem = null;
  $('sel-toolbar').classList.add('hidden');
  $('sel-main-row').classList.remove('hidden');
  $('sel-followup-row').classList.add('hidden');
}

function isAreaAnchor(it) {
  return it.kind === 'area' || (it.kind === 'ai_note' && !it.quote);
}

function isEditableAnchor(it) {
  return it.kind === 'highlight' || it.kind === 'area' || it.kind === 'ai_note';
}

function itemAnchor(it) {
  const div = pageView(it.page)?.div;
  if (!div || !it.rects?.length) return null;
  const pr = div.getBoundingClientRect();
  const r = it.rects[0];
  return { x: pr.left + (r[0] + r[2] / 2) * pr.width, top: pr.top + r[1] * pr.height, bottom: pr.top + (r[1] + r[3]) * pr.height };
}

let hoverOpenTimer = 0;
let hoverCloseTimer = 0;
let hoverPendingId = null;
let popoverPointerInside = false;
let popoverCaptureSeq = 0;

function clearHoverTimers() {
  clearTimeout(hoverOpenTimer);
  clearTimeout(hoverCloseTimer);
  hoverOpenTimer = 0;
  hoverCloseTimer = 0;
  hoverPendingId = null;
}

function isPopoverEditing() {
  if (!S.popId) return false;
  if ($('hl-popover').querySelector('textarea')) return true;
  if (S.doc && commentDrafts.has([S.doc.id, S.doc.fp, S.popId].join('/'))) return true;
  return false;
}

function isHoverExpandable(it) {
  if (!it || !Array.isArray(it.rects) || !it.rects.length) return false;
  if (it.kind === 'ai_note' || it.kind === 'area') return true;
  if (it.kind === 'qa') return Boolean(String(it.answer || it.question || '').trim());
  if (it.source === 'pdf_native') return Boolean(String(it.comment || it.quote || '').trim());
  return Boolean(String(it.comment || '').trim());
}

function findPageHits(e, { includeNative = false } = {}) {
  const pageDiv = e.target?.closest?.('.page');
  if (!pageDiv) return [];
  const n = Number(pageDiv.dataset.pageNumber);
  const pr = pageDiv.getBoundingClientRect();
  if (!pr.width || !pr.height) return [];
  const x = (e.clientX - pr.left) / pr.width;
  const y = (e.clientY - pr.top) / pr.height;
  const pad = 0.008;
  const matches = (it) => {
    if (it.page !== n || !Array.isArray(it.rects) || !it.rects.length) return false;
    if (it.rects.some((r) => x >= r[0] - pad && x <= r[0] + r[2] + pad && y >= r[1] - pad && y <= r[1] + r[3] + pad)) {
      return true;
    }
    if (isEditableAnchor(it) && String(it.comment || '').trim()) {
      const last = it.rects[it.rects.length - 1];
      const bx = pr.left + (last[0] + last[2]) * pr.width;
      const by = pr.top + last[1] * pr.height;
      if (e.clientX >= bx - 6 && e.clientX <= bx + 20 && e.clientY >= by - 16 && e.clientY <= by + 10) {
        return true;
      }
    }
    return false;
  };
  const hits = S.items.filter(matches);
  if (includeNative && S.showNativeAnnots) {
    for (const nat of S.nativeAnnots) if (matches(nat)) hits.push(nat);
  }
  return hits;
}

function scheduleHoverClose() {
  clearTimeout(hoverCloseTimer);
  hoverCloseTimer = setTimeout(() => {
    hoverCloseTimer = 0;
    if (S.popId && !S.popPinned && !popoverPointerInside && !isPopoverEditing()) {
      closePopover(false);
    }
  }, 260);
}

function openPopover(it, { focus = false, anchor = null, pinned = true } = {}) {
  clearHoverTimers();
  const nextPinned = Boolean(pinned || focus);
  if (S.popId === it.id && !$('hl-popover').classList.contains('hidden')) {
    if (nextPinned && !S.popPinned) {
      S.popPinned = true;
      $('hl-popover').classList.remove('is-hover');
    }
    if (focus) mountComment($('pop-comment'), it, true);
    return;
  }
  closePopover(true);
  S.popId = it.id;
  S.popItem = it;
  S.popPinned = nextPinned;
  S.activeId = it.id;
  if (it.source !== 'pdf_native') renderPageHighlights(it.page);

  const pop = $('hl-popover');
  const isNative = it.source === 'pdf_native';
  const isQa = it.kind === 'qa';
  const isEditable = !isNative && isEditableAnchor(it);

  const swatchesEl = pop.querySelector('.swatches');
  if (swatchesEl) swatchesEl.classList.toggle('hidden', !isEditable);
  $('pop-delete').classList.toggle('hidden', !isEditable);
  for (const b of pop.querySelectorAll('.swatch')) b.classList.toggle('active', b.dataset.color === it.color);

  const badge = $('pop-badge');
  if (badge) {
    let badgeText = '';
    let badgeKind = '';
    let badgeIcon = '';
    if (it.kind === 'ai_note') { badgeText = T().aiNoteBadge; badgeKind = 'ai'; badgeIcon = 'ai'; }
    else if (isQa) { badgeText = T().qaBadge; badgeKind = 'ai'; badgeIcon = 'qa'; }
    else if (isNative) { badgeText = T().nativeBadge; badgeKind = 'native'; }
    else if (it.author === 'agent') { badgeText = 'Agent'; badgeKind = 'ai'; badgeIcon = 'ai'; }
    setIconLabel(badge, badgeIcon, badgeText);
    badge.dataset.kind = badgeKind;
    badge.classList.toggle('hidden', !badgeText);
  }

  const bodyText = isQa ? String(it.answer || it.question || '') : String(it.comment || '');
  const isRich = it.kind === 'ai_note' || isQa || it.author === 'agent'
    || bodyText.length > 140 || /```|~~~|\$\$|\\\[|\|[^|\n]+\|/.test(bodyText);
  pop.classList.toggle('is-rich', isRich);
  pop.classList.toggle('is-hover', !S.popPinned);

  const img = $('pop-img');
  const captureSeq = ++popoverCaptureSeq;
  if ((isAreaAnchor(it) || isQa || it.kind === 'ai_note') && it.image) {
    img.removeAttribute('src');
    img.classList.remove('hidden');
    loadCaptureThumb(img, it.image, { isCurrent: () => popoverCaptureSeq === captureSeq && S.popId === it.id });
  } else {
    img.classList.add('hidden');
    img.removeAttribute('src');
  }
  const a = anchor || itemAnchor(it);
  if (!a) return closePopover(false);
  placeFloating(pop, a);

  const bodyEl = $('pop-comment');
  if (isEditable) {
    mountComment(bodyEl, it, focus);
  } else if (isQa) {
    bodyEl.classList.remove('m1-dual-editor');
    const wrap = el('div', 'm1-md-preview md');
    if (it.question) wrap.append(el('div', 'qa-question', it.question));
    if (it.answer) {
      const ans = el('div', 'qa-answer md');
      renderCommentInto(ans, it.answer);
      wrap.append(ans);
    }
    bodyEl.replaceChildren(wrap);
  } else {
    bodyEl.classList.remove('m1-dual-editor');
    const wrap = el('div', 'm1-md-preview md');
    renderCommentInto(wrap, it.comment || it.quote || '');
    bodyEl.replaceChildren(wrap);
  }
  placeFloating(pop, a);
}

function closePopover(commit = true) {
  clearHoverTimers();
  popoverCaptureSeq += 1;
  const id = S.popId;
  if (!id) return;
  const it = itemById(id) || S.popItem;
  if (commit && it && it.source !== 'pdf_native' && isEditableAnchor(it)) saveCommentDraft(it);
  const pop = $('hl-popover');
  pop.classList.add('hidden');
  pop.classList.remove('is-rich', 'is-hover');
  popoverPointerInside = false;
  S.popId = null;
  S.popItem = null;
  S.popPinned = false;
  if (S.activeId === id) S.activeId = null;
  if (it && it.source !== 'pdf_native') renderPageHighlights(it.page);
}

$('hl-popover').addEventListener('pointerenter', () => {
  popoverPointerInside = true;
  clearTimeout(hoverCloseTimer);
  hoverCloseTimer = 0;
});
$('hl-popover').addEventListener('pointerleave', () => {
  popoverPointerInside = false;
  if (S.popId && !S.popPinned && !isPopoverEditing()) scheduleHoverClose();
});
$('hl-popover').addEventListener('pointerdown', () => {
  if (S.popId && !S.popPinned) {
    S.popPinned = true;
    $('hl-popover').classList.remove('is-hover');
  }
}, true);
$('hl-popover').addEventListener('focusin', () => {
  if (S.popId && !S.popPinned) {
    S.popPinned = true;
    $('hl-popover').classList.remove('is-hover');
  }
});

for (const b of $('hl-popover').querySelectorAll('.swatch')) {
  b.addEventListener('click', async () => {
    const id = S.popId;
    const it = itemById(id);
    if (!it || it.color === b.dataset.color) return;
    await updateItem(id, { color: b.dataset.color });
    for (const x of $('hl-popover').querySelectorAll('.swatch')) x.classList.toggle('active', x.dataset.color === b.dataset.color);
  });
}
$('pop-pin').addEventListener('click', async () => {
  const it = itemById(S.popId) || S.popItem;
  closePopover(true);
  if (!it) return;
  await pinItemAsContext(it);
});
$('pop-copy').addEventListener('click', async () => {
  const it = itemById(S.popId) || S.popItem;
  if (!it) return;
  if (it.kind === 'ai_note') return copyText(it.comment || it.quote || '');
  if (it.kind === 'qa') return copyText(it.answer || it.question || '');
  if (isAreaAnchor(it) && it.image) {
    try {
      const bytes = await apiBytes('/api/capture', { image: it.image });
      const blob = new Blob([bytes], { type: 'image/png' });
      if (navigator.clipboard?.write && typeof ClipboardItem !== 'undefined') {
        await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
        toast(T().copiedImg);
        return;
      }
    } catch {}
  }
  copyText(it.quote || it.comment || '');
});
$('pop-delete').addEventListener('click', () => {
  const id = S.popId;
  closePopover(false);
  if (id) deleteItems([id]);
});

async function pinItemAsContext(it) {
  if (!it) return;
  if (isAreaAnchor(it) && it.image) {
    await setActiveContext({
      kind: 'area',
      page: it.page,
      bbox: it.rects?.[0] || null,
      image: it.image,
      quote: it.comment || '',
    });
  } else {
    await setActiveContext({
      kind: 'selection',
      page: it.page,
      quote: it.quote || it.comment || it.question || '',
    });
  }
}

// selection toolbar (slimmed + 2.5s inline follow-up)
$('sel-toolbar').addEventListener('mousedown', (e) => e.preventDefault());
for (const b of $('sel-toolbar').querySelectorAll('.swatch')) {
  b.addEventListener('click', () => createFromSelection(b.dataset.color, { showFollowup: true }));
}
$('sel-toolbar').addEventListener('click', async (e) => {
  const act = e.target.closest('[data-act]')?.dataset.act;
  if (!act) return;
  if (act === 'followup-comment') {
    const it = lastFollowupItem;
    hideSelToolbar();
    if (it) openPopover(it, { focus: true });
    return;
  }
  if (act === 'followup-undo') {
    hideSelToolbar();
    await undo();
    return;
  }
  if (act === 'comment') return createFromSelection(S.color, { withComment: true });
  const parts = captureSelection();
  if (!parts.length) return hideSelToolbar();
  const q = mergeParts(parts);
  if (act === 'copy') {
    copyText(q.quote);
    window.getSelection()?.removeAllRanges();
    hideSelToolbar();
    return;
  }
  if (act === 'pin') {
    window.getSelection()?.removeAllRanges();
    hideSelToolbar();
    await setActiveContext({ kind: 'selection', page: q.page, quote: q.quote });
  }
  if (act === 'tray') {
    window.getSelection()?.removeAllRanges();
    hideSelToolbar();
    window.__pdfReaderM1?.requestAddToTray?.({
      page: q.page,
      kind: 'selection',
      quote: q.quote,
      bbox: q.rects?.[0] || null,
    });
  }
});

function mergeParts(parts) {
  if (parts.length === 1) return parts[0];
  return {
    page: parts[0].page,
    quote: parts.map((p) => p.quote).join(' ').slice(0, 4000),
    prefix: parts[0].prefix,
    suffix: parts[parts.length - 1].suffix,
    rects: parts[0].rects,
  };
}

// page note (positioned near top-center, clear of bottom Ask pill)
function openPageNote() {
  if (!S.doc) return toast(T().openFirst);
  if (window.__pdfReaderM1?.openNotesSplit) {
    closeFloating();
    showBar();
    if (window.__pdfReaderM1.isNotesSplitOpen?.()) {
      window.__pdfReaderM1.closeNotesSplit();
      return;
    }
    window.__pdfReaderM1.openNotesSplit('page');
    return;
  }
  closeFloating();
  const bp = bookPageFor(S.page);
  setIconLabel($('pn-head-label'), 'note', T().pageNoteTitle(T().shortPage(S.page, bp)));
  $('pn-text').value = '';
  const box = $('page-note');
  box.dataset.page = String(S.page);
  box.classList.remove('hidden');
  const st = viewerShell.getBoundingClientRect();
  box.style.left = `${Math.max(6, (st.width - box.offsetWidth) / 2)}px`;
  box.style.top = '52px';
  $('pn-text').focus();
}

async function savePageNote() {
  const text = $('pn-text').value.trim();
  const page = parseInt($('page-note').dataset.page, 10) || S.page;
  if (!text) return closePageNote();
  try {
    const it = await saveItem({ kind: 'note', page, comment: text });
    if (!it) return;
    pushHistory({ type: 'create', items: [clone(it)] });
    afterItemsChanged();
    toast(T().savedNote(page));
    closePageNote();
  } catch (err) {
    toast(err.message);
  }
}

function closePageNote() {
  $('page-note').classList.add('hidden');
}

$('drawer-add-note').addEventListener('click', openPageNote);
$('pn-save').addEventListener('click', savePageNote);
$('pn-cancel').addEventListener('click', closePageNote);
$('pn-text').addEventListener('keydown', (e) => {
  if (e.isComposing || e.keyCode === 229) return;
  if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
    e.preventDefault();
    savePageNote();
  } else if (e.key === 'Escape') {
    e.preventDefault();
    closePageNote();
  }
});

// menus
function libraryButton(d) {
  const b = el('button', `menu-item${S.doc?.id === d.id ? ' current' : ''}${d.missing ? ' missing' : ''}`);
  b.type = 'button';
  b.title = d.path;
  const c = d.counts || {};
  const n = (c.highlights || 0) + (c.areas || 0) + (c.notes || 0) + (c.questions || 0);
  const meta = [
    d.pages ? `${d.pages} pp` : '',
    d.last_page > 1 ? `p. ${d.last_page}` : '',
    n ? `${n} ${T().notes}` : '',
    d.missing ? T().fileMoved : relTime(d.opened_at),
  ].filter(Boolean).join(' · ');
  b.append(el('span', 'mi-title', cleanTitle(d.name)), el('span', 'mi-meta', meta));
  b.addEventListener('click', () => {
    closeFloating();
    if (d.missing) return toast(T().fileMoved);
    openDocById(d.id).catch((err) => toast(err.message));
  });
  return b;
}

async function toggleLibraryMenu() {
  const menu = $('library-menu');
  if (!menu.classList.contains('hidden')) return closeFloating();
  closeFloating();
  try {
    await loadLibrary();
  } catch {}
  const list = $('library-list');
  list.replaceChildren();
  if (!S.library.length) list.append(el('div', 'menu-empty', T().noRecent));
  for (const d of S.library.slice(0, 50)) list.append(libraryButton(d));
  menu.classList.remove('hidden');
  const btn = $('btn-library').getBoundingClientRect();
  const host = (appEl || viewerShell).getBoundingClientRect();
  menu.style.left = `${clamp(btn.left - host.left, 6, Math.max(6, host.width - menu.offsetWidth - 6))}px`;
  menu.style.top = `${Math.max(42, btn.bottom - host.top + 4)}px`;
}

function toggleMoreMenu() {
  const menu = $('more-menu');
  if (!menu.classList.contains('hidden')) return closeFloating();
  closeFloating();
  menu.querySelector('[data-act="night"]').classList.toggle('checked', S.night);
  menu.querySelector('[data-act="auto-hide"]').classList.toggle('checked', S.autoHideBar);
  menu.querySelector('[data-act="native-annots"]').classList.toggle('checked', S.showNativeAnnots);
  menu.classList.remove('hidden');
  const btn = $('btn-more').getBoundingClientRect();
  const host = (appEl || viewerShell).getBoundingClientRect();
  menu.style.left = `${clamp(btn.right - host.left - menu.offsetWidth, 6, Math.max(6, host.width - menu.offsetWidth - 6))}px`;
  menu.style.top = `${Math.max(42, btn.bottom - host.top + 4)}px`;
}

function closeFloating() {
  hideSelToolbar();
  closePopover(true);
  closePageNote();
  hideLinkPeek();
  $('library-menu').classList.add('hidden');
  $('more-menu').classList.add('hidden');
  $('offset-popover').classList.add('hidden');
  hideContextPreview();
}

$('btn-library').addEventListener('click', toggleLibraryMenu);
$('btn-more').addEventListener('click', toggleMoreMenu);
$('btn-pick').addEventListener('click', pickAndOpen);
$('btn-empty-open').addEventListener('click', pickAndOpen);
$('btn-open-notes-root').addEventListener('click', () => {
  closeFloating();
  api('/api/reveal', { what: 'notes-root' }).catch((err) => toast(err.message));
});

$('more-menu').addEventListener('click', async (e) => {
  const act = e.target.closest('[data-act]')?.dataset.act;
  if (!act) return;
  closeFloating();
  if (act === 'initialize') return window.__pdfReaderM1.openKnowledge(true);
  if (act === 'knowledge') return window.__pdfReaderM1.openKnowledge();
  if (act === 'rotate') return rotatePages();
  if (act === 'night') {
    S.night = !S.night;
    document.body.classList.toggle('night-pages', S.night);
    savePrefs();
    return;
  }
  if (act === 'auto-hide') {
    S.autoHideBar = !S.autoHideBar;
    savePrefs();
    showBar();
    return;
  }
  if (act === 'native-annots') {
    S.showNativeAnnots = !S.showNativeAnnots;
    savePrefs();
    if (S.showNativeAnnots && S.doc) await loadNativeAnnots();
    else {
      renderAllHighlights();
      updateCounts();
      if (drawerOpen()) renderDrawer();
    }
    return;
  }
  if (act === 'lang') {
    S.lang = S.lang === 'zh' ? 'en' : 'zh';
    savePrefs();
    applyI18n();
    return;
  }
  if (act === 'check-update') {
    await checkForUpdates();
    return;
  }
  if (!S.doc) return toast(T().openFirst);
  try {
    if (act === 'export') await exportNotes('markdown', 'typora');
    else if (act === 'export-pdf') await exportNotes('annotated_pdf', 'finder');
    else if (act === 'project') await api('/api/reveal', { doc: S.doc.id, what: 'project' });
    else if (act === 'reveal') await api('/api/reveal', { doc: S.doc.id, what: 'pdf' });
    else if (act === 'external') await api('/api/reveal', { doc: S.doc.id, what: 'external' });
  } catch (err) {
    toast(err.message);
  }
});

document.addEventListener('pointerdown', (e) => {
  const t = e.target;
  if (!t.closest?.('#library-menu, #btn-library')) $('library-menu').classList.add('hidden');
  if (!t.closest?.('#more-menu, #btn-more')) $('more-menu').classList.add('hidden');
  if (!t.closest?.('#offset-popover, #btn-page-offset')) $('offset-popover').classList.add('hidden');
  if (!t.closest?.('#ctx-preview, #ctx-preview-btn')) $('ctx-preview').classList.add('hidden');
  if (!t.closest?.('#hl-popover') && !$('hl-popover').classList.contains('hidden') && !t.closest?.('.pdfViewer')) closePopover(true);
  if (!t.closest?.('#sel-toolbar') && t.closest?.('.pdfViewer')) hideSelToolbar();
  if (areaDraft && !t.closest?.('#area-toolbar')) cancelAreaDraft();
}, true);

// pointer interaction with the pages
container.addEventListener('pointerup', (e) => {
  if (e.button !== 0 || S.areaMode || e.altKey) return;
  setTimeout(() => {
    if (!selectionInViewer()) return;
    if (S.pen) createFromSelection(S.color);
    else showSelToolbar();
  }, 10);
});

container.addEventListener('pointermove', (e) => {
  if (e.pointerType === 'touch' || e.buttons !== 0 || S.areaMode || S.pen || e.altKey) return;
  if (S.popId && (S.popPinned || isPopoverEditing())) return;
  if (!$('sel-toolbar').classList.contains('hidden') || !$('area-toolbar').classList.contains('hidden')) return;
  const sel = window.getSelection();
  if (sel && !sel.isCollapsed) return;
  if (e.target.closest?.('a, .annotationLayer section')) {
    clearTimeout(hoverOpenTimer);
    hoverOpenTimer = 0;
    hoverPendingId = null;
    if (S.popId && !S.popPinned && !popoverPointerInside) scheduleHoverClose();
    return;
  }
  const hits = findPageHits(e, { includeNative: true }).filter(isHoverExpandable);
  if (!hits.length) {
    clearTimeout(hoverOpenTimer);
    hoverOpenTimer = 0;
    hoverPendingId = null;
    if (S.popId && !S.popPinned && !popoverPointerInside) scheduleHoverClose();
    return;
  }
  const target = hits[hits.length - 1];
  clearTimeout(hoverCloseTimer);
  hoverCloseTimer = 0;
  if (S.popId === target.id) return;
  if (hoverPendingId === target.id && hoverOpenTimer) return;
  clearTimeout(hoverOpenTimer);
  hoverPendingId = target.id;
  const cx = e.clientX;
  const cy = e.clientY;
  hoverOpenTimer = setTimeout(() => {
    hoverOpenTimer = 0;
    hoverPendingId = null;
    if (S.areaMode || S.pen || (S.popId && (S.popPinned || isPopoverEditing()))) return;
    if (!$('sel-toolbar').classList.contains('hidden') || !$('area-toolbar').classList.contains('hidden')) return;
    const elUnder = document.elementFromPoint(cx, cy);
    const liveHits = findPageHits({ clientX: cx, clientY: cy, target: elUnder }, { includeNative: true }).filter(isHoverExpandable);
    const liveTarget = liveHits.find((x) => x.id === target.id) || liveHits[liveHits.length - 1];
    if (!liveTarget) return;
    openPopover(liveTarget, {
      anchor: itemAnchor(liveTarget) || { x: cx, top: cy - 6, bottom: cy + 6 },
      pinned: false,
    });
  }, 140);
});

container.addEventListener('pointerleave', () => {
  clearTimeout(hoverOpenTimer);
  hoverOpenTimer = 0;
  hoverPendingId = null;
  if (S.popId && !S.popPinned && !popoverPointerInside && !isPopoverEditing()) scheduleHoverClose();
});

let lastHoverScrollTop = 0;
container.addEventListener('scroll', () => {
  const curTop = container.scrollTop;
  const delta = Math.abs(curTop - lastHoverScrollTop);
  lastHoverScrollTop = curTop;
  if (delta < 8) return;
  if (S.popId && !S.popPinned && !popoverPointerInside && !isPopoverEditing()) closePopover(false);
}, { passive: true });

container.addEventListener('click', (e) => {
  if (S.areaMode || e.altKey) return;
  const sel = window.getSelection();
  if (sel && !sel.isCollapsed) return;
  if (e.target.closest('a, .annotationLayer section')) return;
  const hits = findPageHits(e, { includeNative: false });
  if (!hits.length) {
    if (S.popId) closePopover(true);
    return;
  }
  const editable = hits.filter(isEditableAnchor);
  if (editable.length) {
    openPopover(editable[editable.length - 1], {
      anchor: { x: e.clientX, top: e.clientY - 6, bottom: e.clientY + 6 },
      pinned: true,
    });
  } else {
    openDrawer('notes', hits[hits.length - 1].id);
  }
});

let selReportTimer = 0;
document.addEventListener('selectionchange', () => {
  clearTimeout(selReportTimer);
  selReportTimer = setTimeout(() => {
    const sel = window.getSelection();
    if ((!sel || sel.isCollapsed) && !lastFollowupItem) hideSelToolbar();
    reportState();
  }, 250);
});

// ---------------------------------------------------------------------------
// drawer: Contents (TOC) & Notes (highlights, areas, page notes, legacy Q&A, native PDF)
// ---------------------------------------------------------------------------

function drawerOpen() {
  return !$('drawer').classList.contains('hidden');
}

function openDrawer(tab = S.drawerTab, focusId = null) {
  showBar();
  window.__pdfReaderM1?.closeNotesSplit?.();
  if ((stage.clientWidth || 0) < 920 && window.__pdfReaderM1?.isKnowledgeOpen?.()) {
    window.__pdfReaderM1.closeKnowledge();
  }
  S.drawerTab = tab;
  $('drawer').classList.remove('hidden');
  $('btn-drawer').classList.add('active');
  window.__pdfReaderM1?.relayoutSidebars?.();
  renderDrawer(focusId);
}

function closeDrawer() {
  $('drawer').classList.add('hidden');
  $('btn-drawer').classList.remove('active');
  window.__pdfReaderM1?.relayoutSidebars?.();
}

$('btn-drawer').addEventListener('click', () => (drawerOpen() ? closeDrawer() : openDrawer()));
$('drawer-close').addEventListener('click', closeDrawer);
for (const t of document.querySelectorAll('#drawer .tab')) {
  t.addEventListener('click', () => openDrawer(t.dataset.tab));
}
for (const c of document.querySelectorAll('#notes-filter .fchip[data-filter]')) {
  c.addEventListener('click', () => {
    S.filter = c.dataset.filter;
    renderDrawer();
  });
}

function goToItem(it) {
  if (!S.pdf || !it) return;
  pushNavHistory();
  goToPage(it.page);
  requestAnimationFrame(() => {
    const div = pageView(it.page)?.div;
    if (div && it.rects?.length) {
      const top = div.offsetTop + Math.min(...it.rects.map((r) => r[1])) * div.clientHeight;
      container.scrollTop = Math.max(0, top - container.clientHeight * 0.3);
    }
    S.activeId = it.id;
    renderPageHighlights(it.page);
    flashItem(it.id);
    setTimeout(() => {
      if (S.activeId === it.id && S.popId !== it.id) {
        S.activeId = null;
        renderPageHighlights(it.page);
      }
    }, 2600);
  });
}

// Keep edits through poll-driven drawer rebuilds and failed writes. Legacy
// annotation ids can repeat across books, so never index drafts by id alone.
const commentDrafts = new Map();
const commentWrites = new Map();

function commentKey(it) {
  return [S.doc.id, S.doc.fp, it.id].join('/');
}

function saveCommentDraft(it) {
  const key = commentKey(it);
  if (commentWrites.has(key)) return commentWrites.get(key);
  const draft = commentDrafts.get(key);
  if (!draft) return true;
  const { text, version } = draft;
  const current = itemById(it.id);
  if (!current || current.edit_version !== version) {
    toast(S.lang === 'zh' ? '批注已变更，请核对后再保存' : 'Annotation changed. Review before saving.');
    return false;
  }
  if (!text.trim() && (it.kind === 'note' || it.kind === 'ai_note')) {
    toast(S.lang === 'zh' ? '笔记不能为空，请使用删除按钮' : 'Empty note. Use Delete to remove it.');
    return false;
  }
  const write = updateItem(it.id, { comment: text, edit_version: version }).then(saved => {
    if (!saved) return false;
    const pending = commentDrafts.get(key);
    if (pending !== draft) {
      if (pending && pending.version === version) pending.version = saved.edit_version;
      return false;
    }
    commentDrafts.delete(key);
    return true;
  }).finally(() => {
    commentWrites.delete(key);
    if (S.doc && key === commentKey(it) && drawerOpen()) renderDrawer();
  });
  commentWrites.set(key, write);
  return write;
}

function mountComment(node, it, autoEdit = false) {
  const key = commentKey(it);
  window.__pdfReaderM1.mountDualModeEditor(node, {
    value: it.comment || '',
    placeholder: T().commentPlaceholder,
    zh: S.lang === 'zh',
    autoEdit,
    draft: commentDrafts.get(key)?.text,
    onInput: text => commentDrafts.set(key, { text, version: commentDrafts.get(key)?.version ?? it.edit_version }),
    onCancel: () => commentDrafts.delete(key),
    onSave: () => S.doc && key === commentKey(it) ? saveCommentDraft(it) : false,
  });
}

function actionBtn(label, fn, title = '', iconName = '') {
  const b = el('button', 'tbtn');
  b.type = 'button';
  if (iconName) setIconLabel(b, iconName, label);
  else b.textContent = label;
  if (title) b.title = title;
  b.addEventListener('click', (e) => {
    e.stopPropagation();
    fn();
  });
  return b;
}

// --- tiny, escaping Markdown renderer for legacy Q&A answers ---
function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function inlineMd(s) {
  let t = esc(s);
  const slots = [];
  t = t.replace(/`([^`\n]+)`/g, (_, c) => `\u0000${slots.push(`<code>${c}</code>`) - 1}\u0000`);
  t = t.replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noreferrer">$1</a>');
  t = t.replace(/\[([^\]]+)\]\([a-z]+:\/\/[^)\s]*\)/g, '<strong>$1</strong>');
  t = t.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  t = t.replace(/(^|[^*\w])\*([^*\n]+)\*(?!\w)/g, '$1<em>$2</em>');
  t = t.replace(/\u0000(\d+)\u0000/g, (_, i) => slots[Number(i)]);
  return t;
}

const LIST_RE = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/;
const indentOf = (l) => /^\s*/.exec(l)[0].replace(/\t/g, '    ').length;

function parseList(lines, start) {
  const base = indentOf(lines[start]);
  const ordered = /^\s*\d/.test(lines[start]);
  let html = ordered ? '<ol>' : '<ul>';
  let i = start;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) {
      if (i + 1 < lines.length && LIST_RE.test(lines[i + 1]) && indentOf(lines[i + 1]) >= base) {
        i += 1;
        continue;
      }
      break;
    }
    const m = LIST_RE.exec(line);
    const ind = indentOf(line);
    if (m && ind === base) {
      let body = inlineMd(m[3]);
      i += 1;
      while (i < lines.length && lines[i].trim() && !LIST_RE.test(lines[i]) && indentOf(lines[i]) > base) {
        body += `<br>${inlineMd(lines[i].trim())}`;
        i += 1;
      }
      if (i < lines.length && LIST_RE.test(lines[i]) && indentOf(lines[i]) > base) {
        const sub = parseList(lines, i);
        body += sub.html;
        i = sub.next;
      }
      html += `<li>${body}</li>`;
    } else if (m && ind > base) {
      const sub = parseList(lines, i);
      html += sub.html;
      i = sub.next;
    } else {
      break;
    }
  }
  return { html: `${html}${ordered ? '</ol>' : '</ul>'}`, next: i };
}

function setRenderedHtml(node, html) {
  if (!node) return;
  const parsed = new DOMParser().parseFromString(String(html || ''), 'text/html');
  const frag = document.createDocumentFragment();
  for (const child of Array.from(parsed.body.childNodes)) frag.appendChild(child);
  node.replaceChildren(frag);
}

function renderCommentInto(node, src) {
  if (window.__pdfReaderM1?.renderMdMathInto) {
    window.__pdfReaderM1.renderMdMathInto(node, src);
  } else {
    setRenderedHtml(node, renderMd(src));
  }
}

function renderMd(src) {
  if (window.__pdfReaderM1?.renderMdMath) return window.__pdfReaderM1.renderMdMath(src);
  const lines = String(src || '').replace(/\r\n?/g, '\n').split('\n');
  let html = '';
  let i = 0;
  const isBlockStart = (l) => /^```/.test(l) || /^#{1,6}\s/.test(l) || /^\s*>/.test(l) || LIST_RE.test(l) || /^\s*\|.*\|\s*$/.test(l);
  while (i < lines.length) {
    const line = lines[i];
    if (/^```/.test(line)) {
      const buf = [];
      i += 1;
      while (i < lines.length && !/^```/.test(lines[i])) buf.push(lines[i++]);
      i += 1;
      html += `<pre><code>${esc(buf.join('\n'))}</code></pre>`;
      continue;
    }
    if (!line.trim()) {
      i += 1;
      continue;
    }
    const h = /^(#{1,6})\s+(.*)$/.exec(line);
    if (h) {
      const lv = Math.min(4, h[1].length);
      html += `<h${lv}>${inlineMd(h[2])}</h${lv}>`;
      i += 1;
      continue;
    }
    if (/^\s*>/.test(line)) {
      const buf = [];
      while (i < lines.length && /^\s*>/.test(lines[i])) buf.push(lines[i++].replace(/^\s*>\s?/, ''));
      html += `<blockquote>${renderMd(buf.join('\n'))}</blockquote>`;
      continue;
    }
    if (/^\s*\|.*\|\s*$/.test(line) && i + 1 < lines.length && /^\s*\|?\s*:?-{2,}/.test(lines[i + 1])) {
      const cells = (l) => l.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
      let t = `<table><thead><tr>${cells(line).map((c) => `<th>${inlineMd(c)}</th>`).join('')}</tr></thead><tbody>`;
      i += 2;
      while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i])) {
        t += `<tr>${cells(lines[i]).map((c) => `<td>${inlineMd(c)}</td>`).join('')}</tr>`;
        i += 1;
      }
      html += `${t}</tbody></table>`;
      continue;
    }
    if (LIST_RE.test(line)) {
      const r = parseList(lines, i);
      html += r.html;
      i = r.next;
      continue;
    }
    const buf = [];
    while (i < lines.length && lines[i].trim() && !(buf.length && isBlockStart(lines[i]))) buf.push(lines[i++]);
    html += `<p>${buf.map(inlineMd).join('<br>')}</p>`;
  }
  return html;
}

function revokeThumbUrl(imgEl) {
  if (imgEl?.dataset?.blobUrl) {
    URL.revokeObjectURL(imgEl.dataset.blobUrl);
    delete imgEl.dataset.blobUrl;
  }
}

const captureUrlCache = new Map();
function loadCaptureThumb(imgEl, relPath, { noCache = false, isCurrent = () => true } = {}) {
  if (!noCache) {
    const cached = captureUrlCache.get(relPath);
    if (cached) {
      if (!isCurrent()) return;
      revokeThumbUrl(imgEl);
      imgEl.src = cached;
      return;
    }
  }
  apiBytes('/api/capture', { image: relPath })
    .then((bytes) => {
      if (!isCurrent()) return;
      const url = URL.createObjectURL(new Blob([bytes], { type: 'image/png' }));
      if (!noCache) {
        captureUrlCache.set(relPath, url);
      } else {
        revokeThumbUrl(imgEl);
        imgEl.dataset.blobUrl = url;
      }
      imgEl.src = url;
    })
    .catch(() => {
      if (isCurrent()) imgEl.classList.add('hidden');
    });
}

function noteCard(it) {
  const isNative = it.source === 'pdf_native';
  const card = el('div', `card${it.id === S.activeId ? ' active' : ''}${isNative ? ' native-card' : ''}`);
  card.dataset.id = it.id;
  const head = el('div', 'card-head');

  if (it.kind === 'qa') {
    const lbl = el('span', 'label');
    setIconLabel(lbl, 'qa', T().qaBadge);
    head.append(lbl);
  } else if (it.kind === 'note') {
    const lbl = el('span', 'label');
    setIconLabel(lbl, 'note', T().pageNoteBadge);
    head.append(lbl);
  } else if (it.kind === 'ai_note') {
    const lbl = el('span', 'label');
    setIconLabel(lbl, 'ai', T().aiNoteBadge);
    head.append(lbl);
  } else if (it.kind === 'area') {
    const color = COLORS.includes(it.color) ? it.color : 'yellow';
    const lbl = el('span', 'label');
    setIconLabel(lbl, 'area', `${colorLabel(color)} · ${T().areaBadge}`);
    head.append(el('i', `dot dot-${color}`), lbl);
  } else {
    const color = COLORS.includes(it.color) ? it.color : 'yellow';
    head.append(el('i', `dot dot-${color}`), el('span', 'label', colorLabel(color)));
  }

  if (isNative) head.append(el('span', 'source-badge', T().nativeBadge));
  else if (it.author === 'agent') head.append(el('span', '', T().byAgent));
  head.append(el('span', 'grow'), el('span', '', hm(it.created_at)));
  card.append(head);

  if (it.kind === 'qa') {
    if (it.question) card.append(el('div', 'qa-question', it.question));
    if (it.image) {
      const shot = el('img', 'qa-shot');
      shot.alt = 'Captured region';
      shot.addEventListener('click', () => goToItem(it));
      loadCaptureThumb(shot, it.image);
      card.append(shot);
    }
    if (it.quote) {
      const q = el('div', 'card-quote c-blue muted', it.quote);
      q.addEventListener('click', () => goToItem(it));
      card.append(q);
    }
    if (it.answer) {
      const ans = el('div', 'qa-answer md');
      renderCommentInto(ans, it.answer);
      card.append(ans);
      if (it.answer.length > 600) {
        ans.classList.add('collapsed');
        const more = actionBtn(T().showMore, () => {
          ans.classList.toggle('collapsed');
          more.textContent = ans.classList.contains('collapsed') ? T().showMore : T().showLess;
        });
        card.append(more);
      }
    }
  } else if (it.kind === 'area') {
    if (it.image) {
      const shot = el('img', 'qa-shot');
      shot.alt = 'Area capture';
      shot.addEventListener('click', () => goToItem(it));
      loadCaptureThumb(shot, it.image);
      card.append(shot);
    }
  } else {
    if (it.kind === 'ai_note' && it.image) {
      const shot = el('img', 'qa-shot');
      shot.alt = 'AI capture';
      shot.addEventListener('click', () => goToItem(it));
      loadCaptureThumb(shot, it.image);
      card.append(shot);
    }
    if (it.kind === 'highlight' || (it.kind === 'ai_note' && it.quote)) {
      const q = el('div', `card-quote c-${COLORS.includes(it.color) ? it.color : 'yellow'}`, it.quote || '(Highlight)');
      q.addEventListener('click', () => goToItem(it));
      card.append(q);
      if (it.kind === 'highlight' && !isNative && !it.rects?.length && S.unanchorable.has(it.id)) card.append(el('div', 'warn', T().unanchorable));
    }
  }
  if (it.kind !== 'qa' && (!isNative || it.comment)) {
    const cm = el('div', 'card-comment');
    if (isNative) renderCommentInto(cm, it.comment);
    else mountComment(cm, it);
    card.append(cm);
  }

  const actions = el('div', 'card-actions');
  actions.append(actionBtn(T().jump, () => goToItem(it)));
  actions.append(actionBtn(T().pinCtx, () => pinItemAsContext(it), T().pinTitle, 'ask'));
  if (it.kind === 'qa' && it.answer) actions.append(actionBtn(T().copyAns, () => copyText(it.answer)));
  else actions.append(actionBtn(T().copy, () => copyText(it.quote || it.comment || it.question || '')));
  if (!isNative) actions.append(actionBtn(T().del, () => deleteItems([it.id])));
  card.append(actions);
  return card;
}

function renderToc(body) {
  if (S.outline === null) {
    body.append(el('div', 'drawer-empty', T().tocLoading));
    return;
  }
  if (!S.outline.length) {
    body.append(el('div', 'drawer-empty', T().tocEmpty));
    return;
  }
  const walk = (items, level) => {
    for (const item of items) {
      const b = el('button', `toc-item lv${Math.min(level, 2)}`, item.title || '(Untitled)');
      b.type = 'button';
      b.style.paddingLeft = `${6 + level * 14}px`;
      b.title = item.title || '';
      b.addEventListener('click', () => {
        if (item.dest) linkService.goToDestination(item.dest);
        else if (item.url) window.open(item.url, '_blank', 'noreferrer');
        // Keep docked drawer open except on ultra-narrow panes
        if ((stage.clientWidth || 0) < 440) closeDrawer();
      });
      body.append(b);
      if (item.items?.length && level < 4) walk(item.items, level + 1);
    }
  };
  walk(S.outline, 0);
}

function renderDrawer(focusId = null) {
  if (!drawerOpen()) return;
  for (const t of document.querySelectorAll('#drawer .tab')) t.classList.toggle('active', t.dataset.tab === S.drawerTab);
  $('notes-filter').classList.toggle('hidden', S.drawerTab !== 'notes');
  for (const c of document.querySelectorAll('#notes-filter .fchip[data-filter]')) c.classList.toggle('active', c.dataset.filter === S.filter);
  const body = $('drawer-body');
  const keepScroll = body.scrollTop;
  if (body.contains(document.activeElement) && document.activeElement.tagName === 'TEXTAREA') return;
  body.replaceChildren();
  if (!S.doc) {
    body.append(el('div', 'drawer-empty', T().noDoc));
    return;
  }
  if (S.drawerTab === 'toc') {
    renderToc(body);
  } else {
    const combined = [
      ...S.items,
      ...(S.showNativeAnnots ? S.nativeAnnots : []),
    ];
    const list = combined.filter((x) => {
      if (S.filter === 'all') return true;
      if (S.filter === 'note') return x.kind === 'note' || x.kind === 'ai_note';
      if (S.filter === 'area') return x.kind === 'area';
      if (S.filter === 'qa') return x.kind === 'qa';
      if (S.filter === 'native') return x.source === 'pdf_native';
      return (x.kind === 'highlight' || x.kind === 'area') && x.color === S.filter;
    });
    const top = (it) => (it.rects?.length ? Math.min(...it.rects.map((r) => r[1])) : 2);
    list.sort((a, b) => a.page - b.page || top(a) - top(b) || String(a.created_at || '').localeCompare(String(b.created_at || '')));
    if (!list.length) {
      body.append(el('div', 'drawer-empty', S.filter === 'all' ? T().notesEmpty : T().notesCatEmpty));
    }
    let page = null;
    for (const it of list) {
      if (it.page !== page) {
        page = it.page;
        const p = page;
        const t = el('div', 'page-group-title', T().pageLabel(p, bookPageFor(p)));
        t.addEventListener('click', () => goToPage(p, { recordHistory: true }));
        body.append(t);
      }
      body.append(noteCard(it));
    }
  }
  if (focusId) {
    const card = body.querySelector(`.card[data-id="${CSS.escape(focusId)}"]`);
    if (card) {
      card.classList.add('active');
      card.scrollIntoView({ block: 'center' });
    }
  } else {
    body.scrollTop = keepScroll;
  }
}

async function exportNotes(format = 'markdown', open = 'typora') {
  if (!S.doc) return toast(T().openFirst);
  const pdf = S.pdf;
  const { id: doc, fp } = S.doc;
  const current = () => {
    if (S.pdf !== pdf || S.doc?.id !== doc) return false;
    if (format !== 'annotated_pdf' || (fp && S.loadedFp === fp && S.doc.fp === fp)) return true;
    toast(S.lang === 'zh' ? 'PDF 已换版，请重新打开后再导出。' : 'PDF changed. Reopen it before exporting.');
    return false;
  };
  try {
    if (!current()) return;
    let options;
    if (format === 'annotated_pdf') {
      options = await window.__pdfReaderM1.choosePdfExport(S.doc.name);
      if (!options || !current()) return;
    }
    if (await window.__pdfReaderM1?.flushNotes?.() === false || !current()) return;
    if (format === 'annotated_pdf') {
      // An explicit edit in the notes drawer must not be silently committed or omitted.
      const pending = S.items.map(it => commentWrites.get(commentKey(it))).filter(Boolean);
      if (pending.length) await Promise.all(pending);
      if (!current()) return;
      if (S.items.some(it => commentDrafts.has(commentKey(it)))) {
        return toast(S.lang === 'zh' ? '请先保存或取消正在编辑的批注，再导出 PDF。'
          : 'Save or cancel your annotation edits before exporting the PDF.');
      }
    }
    const r = await api('/api/export', { doc, fp, format, open, options });
    if (S.pdf !== pdf) return;
    if (format === 'markdown') reportMirrorStatus(r);
    if (format === 'annotated_pdf') {
      const name = String(r.path || '').split(/[/\\]/).pop() || 'annotated.pdf';
      const info = window.__pdfReaderM1.pdfExportInfo(r, options);
      toast(T().exportPdfOk(name) + info, (r.skipped_items || r.skipped_editions) ? 10000 : 4200);
    } else if (open === 'typora') {
      if (r.review_required) {
        if (window.__pdfReaderM1?.reviewNotes) window.__pdfReaderM1.reviewNotes();
        else toast(S.lang === 'zh' ? '原文件不存在，请在笔记面板中查看合并稿。'
          : 'Original missing. Review the merge in Notes.');
        return;
      }
      window.__pdfReaderM1?.onItemsChanged?.();
      toast(r.typora ? T().exportTyporaOk : T().exportDefaultOk);
    }
  } catch (err) {
    toast(err.message);
  }
}

$('btn-export').addEventListener('click', () => exportNotes('markdown', 'typora'));
$('btn-export-pdf').addEventListener('click', () => exportNotes('annotated_pdf', 'finder'));

// ---------------------------------------------------------------------------
// toolbar controls, find, keyboard
// ---------------------------------------------------------------------------

$('btn-zoom-in').addEventListener('click', () => zoomBy(1.15));
$('btn-zoom-out').addEventListener('click', () => zoomBy(1 / 1.15));
$('btn-zoom-mode').addEventListener('click', () => setZoomMode(S.zoomMode === 'page-width' ? 'page-fit' : 'page-width'));

const pageInput = $('page-input');
pageInput.addEventListener('focus', () => pageInput.select());
pageInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    goToPage(parseInt(pageInput.value, 10), { recordHistory: true });
    pageInput.blur();
  } else if (e.key === 'Escape') {
    pageInput.blur();
  }
});
pageInput.addEventListener('blur', () => updatePageUI());

function openFind() {
  if (!S.pdf) return;
  showBar();
  $('findbar').classList.remove('hidden');
  const i = $('find-input');
  i.focus();
  i.select();
}

function closeFind() {
  $('findbar').classList.add('hidden');
  $('find-count').textContent = '';
  eventBus.dispatch('findbarclose', { source: window });
  container.focus({ preventScroll: true });
}

let findStartPos = null;
function dispatchFind(type, findPrevious = false) {
  const query = $('find-input').value;
  if (!query.trim()) {
    $('find-count').textContent = '';
    eventBus.dispatch('findbarclose', { source: window });
    return;
  }
  findStartPos = currentScrollPos();
  eventBus.dispatch('find', {
    source: window,
    type,
    query,
    caseSensitive: false,
    entireWord: false,
    highlightAll: true,
    findPrevious,
    matchDiacritics: false,
  });
}

function showFindCount(mc) {
  if (!mc) return;
  $('find-count').textContent = mc.total ? `${mc.current || 0}/${mc.total}` : '';
}

$('btn-find').addEventListener('click', () => ($('findbar').classList.contains('hidden') ? openFind() : closeFind()));
$('find-input').addEventListener('input', debounce(() => dispatchFind(''), 220));
$('find-input').addEventListener('keydown', (e) => {
  if (e.isComposing || e.keyCode === 229) return;
  if (e.key === 'Enter') {
    e.preventDefault();
    dispatchFind('again', e.shiftKey);
  } else if (e.key === 'Escape') {
    e.preventDefault();
    closeFind();
  }
});
$('find-prev').addEventListener('click', () => dispatchFind('again', true));
$('find-next').addEventListener('click', () => dispatchFind('again', false));
$('find-close').addEventListener('click', closeFind);
eventBus.on('updatefindmatchescount', ({ matchesCount }) => showFindCount(matchesCount));
eventBus.on('updatefindcontrolstate', ({ state, matchesCount }) => {
  if (state === pdfjsViewer.FindState.NOT_FOUND) {
    $('find-count').textContent = T().noResults;
  } else {
    showFindCount(matchesCount);
    if (findStartPos && findStartPos.page !== S.page) {
      pushNavHistory(findStartPos);
      findStartPos = null;
    }
  }
});

// ---------------------------------------------------------------------------
// On-demand update check modal (triggered ONLY when user clicks Check for Updates)
// ---------------------------------------------------------------------------

let updateModalState = { releaseUrl: 'https://github.com/Aludel/antigravity-pdf-reader/releases', cmd: '' };

function closeUpdateModal() {
  $('update-modal').classList.add('hidden');
}

function showUpdateModal(info) {
  const t = T();
  updateModalState = {
    releaseUrl: info.releaseUrl || 'https://github.com/Aludel/antigravity-pdf-reader/releases',
    cmd: info.updateCommand || '',
  };
  const vEl = $('upd-versions');
  const errEl = $('upd-error');
  const sumEl = $('upd-summary');
  const cmdBox = $('upd-cmd-box');
  const noteEl = $('upd-note');

  if (info.ok) {
    $('upd-title').textContent = t.updateAvailTitle;
    const dateStr = info.publishedAt ? ` · ${String(info.publishedAt).slice(0, 10)}` : '';
    vEl.textContent = `v${info.currentVersion} → v${info.latestVersion}${dateStr}`;
    vEl.classList.remove('hidden');
    errEl.classList.add('hidden');
    if (info.summary) {
      sumEl.textContent = info.summary;
      sumEl.classList.remove('hidden');
    } else {
      sumEl.classList.add('hidden');
    }
    if (info.updateCommand) {
      $('upd-cmd').textContent = info.updateCommand;
      cmdBox.classList.remove('hidden');
    } else {
      cmdBox.classList.add('hidden');
    }
    const ch = info.channel || S.channel;
    if (ch === 'antigravity') {
      noteEl.textContent = t.antigravityRefreshNote;
      noteEl.classList.remove('hidden');
    } else if (ch === 'standalone') {
      noteEl.textContent = t.standaloneMcpbNote;
      noteEl.classList.remove('hidden');
    } else {
      noteEl.classList.add('hidden');
    }
  } else {
    $('upd-title').textContent = t.updateFailTitle;
    vEl.classList.add('hidden');
    sumEl.classList.add('hidden');
    cmdBox.classList.add('hidden');
    noteEl.classList.add('hidden');
    errEl.textContent = t.updateFailHint(info.error || 'network error');
    errEl.classList.remove('hidden');
  }
  $('update-modal').classList.remove('hidden');
}

async function checkForUpdates() {
  toast(T().checkingUpdates, 2000);
  let data = null;
  try {
    const res = await post('/api/update/check', {});
    data = await res.json();
  } catch (err) {
    showUpdateModal({
      ok: false,
      currentVersion: S.version || '2.0.0',
      releaseUrl: 'https://github.com/Aludel/antigravity-pdf-reader/releases',
      error: err?.message || 'Network error',
    });
    return;
  }
  if (!data || !data.ok) {
    showUpdateModal({
      ok: false,
      currentVersion: data?.currentVersion || S.version || '2.0.0',
      releaseUrl: data?.releaseUrl || 'https://github.com/Aludel/antigravity-pdf-reader/releases',
      error: data?.error || 'Request failed',
    });
    return;
  }
  if (data.currentVersion) {
    S.version = String(data.currentVersion).replace(/^v/i, '');
    $('mi-update').textContent = T().checkUpdates(S.version);
  }
  if (!data.hasUpdate) {
    toast(T().upToDate(data.currentVersion || S.version || '2.0.0'), 3000);
    return;
  }
  showUpdateModal(data);
}

$('upd-close').addEventListener('click', closeUpdateModal);
$('update-modal').addEventListener('click', (e) => {
  if (e.target === $('update-modal')) closeUpdateModal();
});
$('upd-copy').addEventListener('click', async () => {
  if (!updateModalState.cmd) return;
  toast(await copyText(updateModalState.cmd, true) ? T().copiedCmd : T().copyFailed);
});
$('upd-open').addEventListener('click', async () => {
  const url = updateModalState.releaseUrl;
  if (!url) return;
  try {
    await api('/api/open-url', { url });
  } catch {
    window.open(url, '_blank', 'noopener,noreferrer');
  }
});

function closeTopmost() {
  if (!$('update-modal').classList.contains('hidden')) {
    closeUpdateModal();
    return true;
  }
  if (!$('modal').classList.contains('hidden')) return false;
  if (areaDrag) {
    areaDrag = null;
    $('crop-overlay').classList.add('hidden');
    $('crop-box').classList.add('hidden');
    return true;
  }
  if (areaDraft) {
    cancelAreaDraft();
    return true;
  }
  if (!$('ctx-preview').classList.contains('hidden')) {
    hideContextPreview();
    return true;
  }
  if (!$('offset-popover').classList.contains('hidden')) {
    $('offset-popover').classList.add('hidden');
    return true;
  }
  if (!$('hl-popover').classList.contains('hidden')) {
    closePopover(true);
    return true;
  }
  if (!$('page-note').classList.contains('hidden')) {
    closePageNote();
    return true;
  }
  if (!$('sel-toolbar').classList.contains('hidden')) {
    hideSelToolbar();
    window.getSelection()?.removeAllRanges();
    return true;
  }
  if (!$('library-menu').classList.contains('hidden') || !$('more-menu').classList.contains('hidden')) {
    closeFloating();
    return true;
  }
  if (!$('findbar').classList.contains('hidden')) {
    closeFind();
    return true;
  }
  if (window.__pdfReaderM1?.isNotesSplitOpen?.()) {
    window.__pdfReaderM1.closeNotesSplit();
    return true;
  }
  if (window.__pdfReaderM1?.isKnowledgeOpen?.()) {
    window.__pdfReaderM1.closeKnowledge();
    return true;
  }
  if (drawerOpen() && !stage.classList.contains('wide')) {
    closeDrawer();
    return true;
  }
  if (S.areaMode) {
    setAreaMode(false);
    toast(T().areaOff);
    return true;
  }
  if (S.pen) {
    setPen(false);
    toast(T().penOff);
    return true;
  }
  if (drawerOpen()) {
    closeDrawer();
    return true;
  }
  return false;
}

window.addEventListener('keydown', (e) => {
  if (e.isComposing || e.keyCode === 229) return;
  const key = (e.key || '').toLowerCase();
  const mod = e.metaKey || e.ctrlKey;
  const inField = Boolean(e.target?.closest?.('input, textarea, [contenteditable]'));
  const stop = () => {
    e.preventDefault();
    e.stopPropagation();
  };
  const openModals = [...document.querySelectorAll('dialog[open]')].filter((d) => d.matches(':modal'));
  const otherModal = openModals.some((d) => d.id !== 'knowledge-map');
  if (!otherModal && !inField && !mod && !e.altKey && key === 'k' && window.__pdfReaderM1?.isKnowledgeOpen?.()) {
    stop();
    window.__pdfReaderM1.closeKnowledge();
    return;
  }
  if (openModals.length) return;
  if (e.key === 'Escape') {
    if (e.target?.closest?.('.m1-dual-textarea, #ns-merge, #prompt-copy')) return;
    if (closeTopmost()) stop();
    return;
  }
  const inKnowledge = Boolean(e.target?.closest?.('#knowledge-map, #kg-resizer'));
  if (inKnowledge) {
    if (mod && !e.altKey && !e.shiftKey && key === 'f') {
      const kgSearch = document.querySelector('#knowledge-map .kg-search');
      if (kgSearch) {
        stop();
        kgSearch.focus();
      }
    }
    return;
  }
  if (mod && !e.altKey && !e.shiftKey && key === '[') {
    stop();
    navBack();
    return;
  }
  if (mod && !e.altKey && !e.shiftKey && key === ']') {
    stop();
    navForward();
    return;
  }
  if (mod && !e.altKey && !e.shiftKey && key === 'e') {
    stop();
    if (S.pen) {
      setPen(false);
      toast(T().penOff);
    } else if (S.areaMode) {
      setAreaMode(false);
      toast(T().areaOff);
    }
    return;
  }
  if (mod && !e.altKey && !e.shiftKey && key === 'f') {
    stop();
    openFind();
    return;
  }
  if (mod && !e.altKey && (key === '=' || key === '+')) {
    stop();
    zoomBy(1.15);
    return;
  }
  if (mod && !e.altKey && key === '-') {
    stop();
    zoomBy(1 / 1.15);
    return;
  }
  if (mod && !e.altKey && key === '0') {
    stop();
    setZoomMode('page-width');
    return;
  }
  if (mod && !e.altKey && key === 'z' && !inField) {
    stop();
    if (e.shiftKey) redo();
    else undo();
    return;
  }
  if (inField || mod || e.altKey || !S.pdf) return;
  if (e.key === 'ArrowLeft') {
    stop();
    pdfViewer.previousPage();
  } else if (e.key === 'ArrowRight') {
    stop();
    pdfViewer.nextPage();
  } else if (key === 'h') {
    stop();
    togglePen();
  } else if (key === 'a') {
    stop();
    toggleAreaMode();
  } else if (key === 'n') {
    stop();
    openPageNote();
  } else if (key === 'k') {
    stop();
    window.__pdfReaderM1?.openKnowledge?.();
  }
}, true);

// ---------------------------------------------------------------------------
// drag & drop
// ---------------------------------------------------------------------------

let dragDepth = 0;
const hasFiles = (e) => [...(e.dataTransfer?.types || [])].some((t) => t === 'Files' || t === 'text/uri-list');

stage.addEventListener('dragenter', (e) => {
  if (!hasFiles(e)) return;
  e.preventDefault();
  dragDepth += 1;
  $('drop-overlay').classList.remove('hidden');
});
stage.addEventListener('dragover', (e) => {
  if (!hasFiles(e)) return;
  e.preventDefault();
  e.dataTransfer.dropEffect = 'copy';
});
stage.addEventListener('dragleave', () => {
  dragDepth = Math.max(0, dragDepth - 1);
  if (!dragDepth) $('drop-overlay').classList.add('hidden');
});

// Only retry an ambiguous transport failure, not an explicit server rejection.
// Every attempt uses the same ID, offset and bytes, including the final chunk.
async function sendUploadChunk(payload) {
  let response, result;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      response = await post('/api/upload', payload);
      result = await response.json();
      if (typeof result?.ok !== 'boolean') throw new Error('Missing upload response');
      break;
    } catch (err) {
      if (attempt) throw err;
    }
  }
  if (!response.ok || !result.ok) throw new Error(result.error || 'Upload failed');
  return result;
}

let pendingUploadCancel;
async function importDroppedPdf(file) {
  if (!file.size) throw new Error('Empty PDF');
  if (pendingUploadCancel) {
    await sendUploadChunk({ uploadId: pendingUploadCancel, cancel: true });
    pendingUploadCancel = null;
  }
  const uploadId = Array.from(crypto.getRandomValues(new Uint8Array(24)), b => b.toString(16).padStart(2, '0')).join('');
  const chunkSize = 2 * 1024 * 1024;
  try {
    for (let offset = 0; offset < file.size; offset += chunkSize) {
      const data = await new Promise((resolve, reject) => {
        const fr = new FileReader();
        fr.onload = () => resolve(String(fr.result).replace(/^data:[^,]*,/, ''));
        fr.onerror = () => reject(fr.error);
        fr.onabort = () => reject(new Error('PDF read cancelled'));
        fr.readAsDataURL(file.slice(offset, offset + chunkSize));
      });
      const final = offset + chunkSize >= file.size;
      const result = await sendUploadChunk({ name: file.name, uploadId, offset, data, final });
      if (final) {
        if (!result.doc?.id) throw new Error('Missing imported document');
        return result.doc;
      }
      if (result.uploadId !== uploadId || result.offset !== offset + chunkSize) {
        throw new Error('Unexpected upload acknowledgement');
      }
    }
  } catch (err) {
    // FileReader failures and broken connections may never reach the handler.
    await sendUploadChunk({ uploadId, cancel: true }).catch(() => { pendingUploadCancel = uploadId; });
    throw err;
  }
}

stage.addEventListener('drop', async (e) => {
  e.preventDefault();
  dragDepth = 0;
  $('drop-overlay').classList.add('hidden');
  const uris = (e.dataTransfer.getData('text/uri-list') || '').split(/\r?\n/).map((s) => s.trim());
  const fileUri = uris.find((u) => /^file:\/\//i.test(u) && /\.pdf$/i.test(u));
  try {
    if (fileUri) {
      await openPath(decodeURIComponent(new URL(fileUri).pathname));
      return;
    }
    const f = [...(e.dataTransfer.files || [])].find((x) => /\.pdf$/i.test(x.name) || x.type === 'application/pdf');
    if (!f) return toast('Only PDF files are supported');
    if (f.size > 300 * 1024 * 1024) return toast('File too large (over 300 MB)');
    showLoading(T().importing(f.name));
    const doc = await importDroppedPdf(f);
    hideLoading();
    await openDoc(doc);
  } catch (err) {
    hideLoading();
    toast(err.message);
  }
});

// ---------------------------------------------------------------------------
// state reporting (focus-protected selection + active_context) & polling
// ---------------------------------------------------------------------------

let stateTimer = 0;
let stateWrite = Promise.resolve();
let lastSelection = null;

async function sendStateNow({ sendActiveContext = false, includeImageUpload = false, renewal = false } = {}) {
  const sel = window.getSelection();
  if (sel && !sel.isCollapsed && selectionInViewer()) {
    const node = sel.getRangeAt(0).startContainer;
    const pageDiv = (node.nodeType === Node.TEXT_NODE ? node.parentElement : node)?.closest?.('.page');
    const sp = Number(pageDiv?.dataset.pageNumber) || S.page;
    lastSelection = {
      page: sp,
      book_page: bookPageFor(sp),
      text: cleanQuote(sel.toString()),
      at: new Date().toISOString(),
    };
  } else if (sel && sel.isCollapsed && document.hasFocus()) {
    // Only clear unpinned selection when user actively collapses inside focused reader;
    // clicking outside onto host's Ask anything keeps `lastSelection` alive!
    lastSelection = null;
  }

  S.cid = currentConversation();
  lastStateSent = Date.now();
  const payload = {
    cid: S.cid,
    auto_annotate: S.autoAnnotate && !revoking,
    annotation_mode: S.annotationMode,
    annotation_sent: lastStateSent,
    ...(renewal ? { renew_revision: S.annotationRevision } : {}),
    annotation_fp: S.loadedFp,
    doc: S.doc?.id || '',
    page: S.page,
    book_page: bookPageFor(S.page),
    pdf_offset: Number(S.doc?.pdf_offset) || 0,
    visible: S.pdf ? visiblePages() : [],
    selection: lastSelection,
    ...(window.__pdfReaderM1?.getStateParams?.() || {}),
  };

  if (sendActiveContext) {
    if (!S.activeContext) {
      payload.active_context = null;
    } else {
      const ac = S.activeContext;
      payload.active_context = {
        kind: ac.kind,
        doc_id: ac.doc_id || S.doc?.id || '',
        page: ac.page,
        book_page: bookPageFor(ac.page),
        quote: ac.quote || '',
        ...(ac.bbox ? { bbox: ac.bbox } : {}),
        ...(ac.image ? { image: ac.image } : {}),
        ...(includeImageUpload && ac.dataUrl ? { image_data_url: ac.dataUrl } : {}),
        updated_at: ac.updated_at,
      };
    }
  }
  // A slow upload must not arrive after a later opt-out and turn writeback on again.
  stateWrite = stateWrite.then(() => api('/api/state', payload)).then(result => {
    if (payload.annotation_mode !== S.annotationMode || result.superseded) return false;
    if (result.revoked) {
      void readAnnotationMode();
      return false;
    }
    S.annotationSession = result.annotation_session || '';
    S.annotationRevision = result.annotation_revision || '';
    if (payload.auto_annotate && !revoking && S.doc) {
      if (!S.annotationSession || !(result.annotation_until > Date.now())) {
        annotationRenewalFailed();
        return false;
      }
      clearTimeout(leaseTimer);
      leaseTimer = setTimeout(annotationRenewalFailed, result.annotation_until - Date.now());
      if (leaseFailed) {
        leaseFailed = false;
        renderAutoAnnotate();
      }
    }
    return true;
  }, () => {
    if (payload.auto_annotate && payload.annotation_mode === S.annotationMode) annotationRenewalFailed();
    return false;
  });
  return stateWrite;
}

function reportState({ immediate = false, sendActiveContext = false, includeImageUpload = false } = {}) {
  clearTimeout(stateTimer);
  if (immediate) return sendStateNow({ sendActiveContext, includeImageUpload });
  stateTimer = setTimeout(() => {
    sendStateNow({ sendActiveContext, includeImageUpload });
  }, 250);
  return undefined;
}

async function handleOpenRequest(req) {
  if (!req?.doc) return;
  if (req.doc.missing) return toast(`${T().fileMoved}: ${req.doc.path}`);
  await openDoc(req.doc, { page: req.page || 0 });
}

async function handleNavRequest(req) {
  if (!req) return;
  if (req.doc_id && (!S.doc || req.doc_id !== S.doc.id)) {
    try {
      await openDocById(req.doc_id, req.page || 1);
    } catch {
      return;
    }
  }
  if (!S.pdf) return;
  const requestingPdf = S.pdf;
  const targetPage = clamp(req.page || S.page || 1, 1, S.pages);
  pushNavHistory();
  pdfViewer.currentPageNumber = targetPage;

  // Wait briefly for page & textLayer to render, then scroll & show 3.5s spotlight
  const locateAndFlash = (attempt = 0) => {
    if (S.pdf !== requestingPdf) return;
    const div = pageView(targetPage)?.div;
    if (!div && attempt < 15) {
      setTimeout(() => locateAndFlash(attempt + 1), 80);
      return;
    }
    if (!div) return;

    let rects = null;
    if (Array.isArray(req.bbox) && req.bbox.length === 4) {
      rects = [req.bbox];
    } else if (req.quote) {
      const tl = div.querySelector(':scope > .textLayer') || div.querySelector(':scope > .pr-ocr-layer');
      if (tl && tl.textContent) {
        rects = locateQuote(tl, div, req.quote);
      } else if (attempt < 15) {
        setTimeout(() => locateAndFlash(attempt + 1), 100);
        return;
      }
    }
    if (!rects || !rects.length) {
      rects = [[0.06, 0.06, 0.88, 0.14]];
    }
    const top = div.offsetTop + Math.min(...rects.map((r) => r[1])) * div.clientHeight;
    container.scrollTo({ top: Math.max(0, top - container.clientHeight * 0.28), behavior: 'smooth' });
    if (req.spotlight !== false) showSpotlight(targetPage, rects);
  };
  requestAnimationFrame(() => locateAndFlash(0));
}

let bootUi = '';
let polling = false;
async function poll() {
  if (polling) return;
  polling = true;
  try {
    if (revoking) void changeAnnotationMode(false);
    else if (S.cid !== currentConversation()) void reportState({ immediate: true });
    else if (S.doc && S.autoAnnotate && Date.now() - lastStateSent >= 10000) {
      // A passive tab may renew only the context it last published, not replace another tab's.
      void sendStateNow({ renewal: true });
    }
    const { pdf, sig, libSig } = S;
    const epoch = mirrorEpoch;
    const docId = S.doc?.id || '';
    const r = await api('/api/poll', { doc: docId, sig, libSig, ...(window.__pdfReaderM1?.getPollParams?.() || {}) });
    if (r.uiVersion) {
      if (!bootUi) bootUi = r.uiVersion;
      else if (r.uiVersion !== bootUi && !S.popId && !areaDraft && !commentDrafts.size
          && !window.__pdfReaderM1?.isKnowledgeOpen?.() && !window.__pdfReaderM1?.isNotesSplitOpen?.()) {
        if (await window.__pdfReaderM1?.flushNotes?.() === false || S.pdf !== pdf || S.popId
            || document.querySelector('dialog[open], textarea:focus, input:focus')) return;
        location.reload();
        return;
      }
    }
    if (r.openRequest && r.openRequest.seq > S.openSeq) {
      S.openSeq = r.openRequest.seq;
      await handleOpenRequest(r.openRequest);
    }
    if (r.navRequest && r.navRequest.seq > S.navSeq) {
      S.navSeq = r.navRequest.seq;
      await handleNavRequest(r.navRequest);
    }
    if (S.pdf !== pdf || (S.doc?.id || '') !== docId) return;
    if (r.doc && r.doc.fp !== S.loadedFp) return;
    const wasPending = S.markdownPending;
    if (epoch === mirrorEpoch && S.sig === sig) {
      if (!r.markdown_revision && !S.markdownRevision && r.draftSig !== undefined
          && r.draftSig !== window.__pdfReaderM1?.state?.draftSig) {
        S.markdownPending = r.draftSig !== '0:0';
      }
      reportMirrorStatus(r);
    }
    window.__pdfReaderM1?.onPollUpdate?.(r, wasPending !== S.markdownPending);
    if (r.doc && S.doc && r.doc.id === docId) {
      const offsetChanged = Number(r.doc.pdf_offset || 0) !== Number(S.doc.pdf_offset || 0);
      S.doc = { ...S.doc, ...r.doc };
      if (offsetChanged) {
        updatePageUI();
        renderContextChip();
        if (drawerOpen()) renderDrawer();
      }
    }
    if (r.libSig && (!docId || r.doc?.id === docId)) S.libSig = r.libSig;
    if (S.sig !== sig) return;
    if (S.doc && r.items && r.sig !== S.sig) {
      S.items = r.items;
      S.itemsReady = true;
      S.sig = r.sig;
      afterItemsChanged();
    }
  } catch {
    // backend restarting — retry next tick
  } finally {
    polling = false;
  }
}

// ---------------------------------------------------------------------------
// boot
// ---------------------------------------------------------------------------

async function boot() {
  window.__pdfReaderBridge = {
    get doc() { return S.doc; },
    get page() { return S.page; },
    get lang() { return S.lang; },
    get autoAnnotate() { return S.autoAnnotate && !revoking; },
    get annotationMode() { return S.annotationMode; },
    prepareAutoAnnotation,
    annotationCurrent(binding) {
      return S.autoAnnotate && !revoking && binding.session === S.annotationSession
        && binding.conversation === currentConversation()
        && (!binding.revision || binding.revision === S.annotationRevision);
    },
    get items() { return S.items; },
    set markdownPending(value) { S.markdownPending = value; mirrorEpoch++; },
    get markdownPending() { return S.markdownPending; },
    get itemsReady() { return S.itemsReady; },
    get pageCount() { return S.pages; },
    async pageText(page) {
      const pdf = S.pdf;
      const source = await pdf.getPage(page);
      const content = await source.getTextContent();
      if (S.pdf !== pdf) throw new Error('Document changed');
      return content.items.map(it => (it.str || '') + (it.hasEOL ? '\n' : '')).join('');
    },
    locateEvidence({ page, quote, bbox }) { return handleNavRequest({ page, quote, bbox }); },
    get typora() { return S.typora; },
    toast,
    copyText,
    refreshItems,
    goToPage,
    reportState,
    saveItem,
    deleteItems,
    closeDrawer,
    showBar,
    exportNotes,
    bookPageFor,
    afterItemsChanged,
    showTaskAnchor,
    focusAnnotation(id, page) {
      const it = itemById(id);
      if (it) {
        openDrawer('notes', id);
        goToItem(it);
      } else if (page) {
        goToPage(page);
      }
    },
  };
  loadPrefs();
  await readAnnotationMode();
  setColor(S.color);
  document.body.classList.toggle('night-pages', S.night);
  syncResponsiveLayout();
  applyI18n();
  try {
    await loadLibrary();
  } catch {}
  const file = params.get('file');
  const docParam = params.get('doc');
  const pageParam = parseInt(params.get('page') || '0', 10) || 0;
  try {
    const r = await api('/api/poll', {});
    const req = r.openRequest;
    S.openSeq = req?.seq || 0;
    S.navSeq = r.navRequest?.seq || 0;
    if (r.libSig) S.libSig = r.libSig;
    bootUi = r.uiVersion || '';
    if (req && !file && !docParam && Date.now() - req.seq < 10000) await handleOpenRequest(req);
  } catch {}
  try {
    if (!S.doc && file) await openPath(file, pageParam);
    else if (!S.doc && docParam) await openDocById(docParam, pageParam);
  } catch (err) {
    toast(err.message);
  }
  if (!S.doc) {
    const last = S.library.find((d) => !d.missing);
    if (last) {
      try {
        await openDocById(last.id);
      } catch {
        showEmpty();
      }
    } else {
      showEmpty();
    }
  }
  setInterval(poll, 1500);
}

boot().catch((err) => {
  globalThis.__pdfReaderReport?.('error', `boot: ${err?.message || err}`, err?.stack);
  hideLoading();
  toast(`Startup error: ${err?.message || err}`, 6000);
  if (!S.doc) showEmpty();
});
