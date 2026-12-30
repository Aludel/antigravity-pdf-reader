/**
 * PDF Reader v2 front-end — Pure Context Supply Mode.
 *
 * Features:
 * - Selection questions save one annotation or share selected materials with the host chat.
 * - Focus-safe passive live selection for ordinary reading questions.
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
// i18n (zh-CN / en, auto-detected from navigator.language, editable in Settings)
// ---------------------------------------------------------------------------

const I18N = {
  zh: {
    openPdf: '打开 PDF',
    recentPdfs: '最近打开',
    openLocalPdf: '打开本地 PDF…',
    openNotesFolder: '打开笔记目录',
    noRecent: '暂无最近打开的 PDF',
    emptyTitle: '打开一份 PDF 开始阅读',
    emptyDesc: '将 PDF 拖到这里，或用下方按钮打开。',
    emptyHint: '也可以在对话中请助手打开本地 PDF。',
    dropLabel: '松开鼠标打开 PDF',
    opening: (n) => `正在打开 ${n}…`,
    rangeReadFailed: '无法读取这份 PDF 的一部分。请重新打开 PDF 后继续阅读。',
    rangeReadTimeout: '读取 PDF 数据超时。',
    rangeReadShort: 'PDF 数据不完整。请确认文件未被移动或替换。',
    rangeReopen: '重新打开 PDF',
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
    addNoteChip: '写本页笔记',
    addNoteTitle: '打开笔记编辑器编写当前页笔记 (N)',
    noteBtn: '批注',
    annotateBtn: '提问并批注',
    annotateTitle: '回答写在这处选区旁，不修改源 PDF',
    addTrayBtn: '＋ 加入对话',
    addTrayTitle: '收集这处材料，与其他文字或截图一起在对话中提问',
    askCrossPage: '批注需锚定同一页。跨页材料可用「加入对话」。',
    captureUnavailable: '无法读取这张截图，请重新框选。',
    legacyAnnotationPending: '旧版自动批注尚未确认关闭。正在重试，不会继续续期。',
    copyBtn: '复制',
    copyImgBtn: '复制图片',
    copied: '已复制',
    copyFailed: '无法自动复制，请手动复制。',
    copiedImg: '已复制截图到剪贴板',
    copyImgFail: '复制图片失败。可在阅读器内提问，或加入对话。',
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
    areaPillText: '框选模式 · 拖拽截取区域',
    exitPen: '退出荧光笔 (Esc)',
    exitArea: '退出框选模式 (Esc)',
    areaSaved: '已保存区域截图笔记',
    areaOutside: '框选区域不在页面内',
    mhView: '视图与工具',
    mhExport: '导出与文件',
    settings: '设置',
    settingsMapBusy: '请先关闭导图。如正在索引，请等待完成或暂停，再打开设置。',
    settingsLabels: {
      'settings-title': '阅读器设置',
      'settings-intro': '设置在此阅读器中立即生效，不会更改 PDF 或笔记。',
      'settings-reading': '阅读与外观',
      'settings-lang-label': '界面语言',
      'settings-night-label': '深色 PDF 页面',
      'settings-autohide-label': '自动隐藏顶栏',
      'settings-features': '可选功能',
      'settings-map-label': '知识导图与 PDF 初始化',
      'settings-map-help': '首次打开时才加载。关闭会隐藏入口，保留卡片与索引；已加载的模块在重载阅读器后释放。',
      'settings-previews-label': '悬停预览 PDF 内部链接',
      'settings-previews-help': '关闭后不渲染预览图，链接仍可点击跳转。',
      'settings-native-label': '列出 PDF 内嵌批注',
      'settings-native-help': '关闭后阅读器不提取内嵌批注到列表或辅助标记，不影响原 PDF、链接及你的笔记。',
      'settings-done': '完成',
    },
    openTypora: '在 Typora 打开笔记',
    openMd: '打开 Markdown 笔记',
    exportPdf: '导出带批注 PDF',
    exportPdfShort: '导出 PDF',
    showFinder: '在 Finder 显示 PDF',
    openExternal: '用默认应用打开',
    menuTip: (map) => `H 荧光笔 · A/⌥拖拽 框选 · N 笔记${map ? ' · K 导图' : ''} · ⌘F 搜索`,
    findPlaceholder: '在文档中搜索…',
    findPrev: '上一个匹配',
    findNext: '下一个匹配',
    noResults: '0 结果',
    cropHint: '拖拽框选公式、图表或任意区域（Esc 取消）',
    commentPlaceholder: '添加批注…（⌘Enter 保存，Esc 取消）',
    cancel: '取消',
    save: '保存',
    apply: '应用',
    resetZero: '重置为 0',
    offsetTitle: '印刷书页码映射',
    offsetPrefix: (p) => `当前物理第 ${p} 页 = 书本第`,
    offsetHintZero: '当前无页码偏移（物理页 = 书本页）',
    offsetHintVal: (off) => `当前偏移 ${off}（书页 = 物理页 ${off > 0 ? `- ${off}` : `+ ${-off}`}）`,
    offsetSaved: (off) => (off ? `已保存书页偏移（${off}）` : '已重置书页偏移'),
    pageInputLabel: '页码',
    setOffsetTitle: '设置印刷书页码偏移',
    zoomOutTitle: '缩小 (⌘-)',
    zoomModeTitle: '切换适宽 / 整页 (⌘0)',
    zoomInTitle: '放大 (⌘+)',
    penTitle: '荧光笔 (H)',
    areaTitle: '区域框选 (A 或 Option+拖拽)',
    findTitle: '文档内搜索 (⌘F)',
    moreTitle: '更多选项',
    closeEsc: '关闭 (Esc)',
    cancelEsc: '取消 (Esc)',
    deleteNote: '删除批注',
    backTitle: (p, shortcut = true) => (p ? '返回第 ' + p + ' 页' : '跳转后退') + (shortcut ? ' (⌘[)' : ''),
    fwdTitle: (p, shortcut = true) => (p ? '前进到第 ' + p + ' 页' : '跳转前进') + (shortcut ? ' (⌘])' : ''),
    linkPeekCta: '点击跳转',
    linkPeekPage: (p) => `预览 · ${p}`,
    tocLoading: '正在加载目录…',
    tocEmpty: '没有可跳转到本 PDF 页面的书签。点击页段可跳到该段首页。',
    noDoc: '尚未打开 PDF',
    notesEmpty: '暂无笔记。拖选文字高亮、按 H 用荧光笔，或按 A / Option+拖拽 框选公式图表。',
    notesCatEmpty: '此分类下暂无笔记',
    pageLabel: (p, bp) => (bp && bp !== String(p) ? `书 p.${bp} (PDF p.${p})` : `第 ${p} 页`),
    shortPage: (p, bp) => (bp && bp !== String(p) ? `书 p.${bp}` : `p.${p}`),
    jump: '跳转',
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
    agentBadge: '智能体',
    byAgent: '· 智能体',
    addCommentHint: '点击添加批注…',
    unanchorable: '⚠️ 无法在页面精准定位原文，已保存在笔记中',
    exportTyporaOk: '已在 Typora 中打开笔记',
    exportTyporaPending: '已在 Typora 打开原文件（尚有未合并草稿，请在笔记面板查看合并稿）',
    exportDefaultOk: '未检测到 Typora，已用默认应用打开',
    exportDefaultPending: '已用默认应用打开原文件（尚有未合并草稿，请在笔记面板查看合并稿）',
    exportPdfOk: (name) => `已导出带批注 PDF: ${name}`,
    onlyPdfSupported: '仅支持打开 PDF 文件',
    fileTooLarge: '文件过大（超过 300 MB）',
    startupErr: (m) => `启动失败：${m}`,
    fileMoved: '原文件已移动或删除，请重新打开',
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
    emptyTitle: 'Open a PDF to start reading',
    emptyDesc: 'Drop a PDF here or use the button below.',
    emptyHint: 'You can also ask the assistant in chat to open a local PDF.',
    dropLabel: 'Drop PDF to Open',
    opening: (n) => `Opening ${n}…`,
    rangeReadFailed: 'Part of this PDF could not be read. Reopen the PDF to continue.',
    rangeReadTimeout: 'Timed out reading PDF data.',
    rangeReadShort: 'Incomplete PDF data. Check that the file has not moved or changed.',
    rangeReopen: 'Reopen PDF',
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
    addNoteChip: 'Edit Page Note',
    addNoteTitle: 'Open Notes editor for the current page (N)',
    noteBtn: 'Note',
    annotateBtn: 'Ask & annotate',
    annotateTitle: 'Save the answer beside this selection without changing the PDF',
    addTrayBtn: '＋ Add to chat',
    addTrayTitle: 'Collect this material to ask in chat with other text or crops',
    askCrossPage: 'An annotation needs one page. Use Add to chat for cross-page selections.',
    captureUnavailable: 'Could not read this image. Select the area again.',
    legacyAnnotationPending: 'Legacy automatic annotations have not been confirmed off. Retrying without renewing access.',
    copyBtn: 'Copy',
    copyImgBtn: 'Copy Image',
    copied: 'Copied',
    copyFailed: 'Could not copy automatically. Copy the text manually.',
    copiedImg: 'Image copied to clipboard',
    copyImgFail: 'Could not copy the image. You can still ask about it here or add it to chat.',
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
    areaPillText: 'Area Marquee · Drag to crop',
    exitPen: 'Exit pen (Esc)',
    exitArea: 'Exit area mode (Esc)',
    areaSaved: 'Saved area capture note',
    areaOutside: 'Selected area is outside the page',
    mhView: 'View & Tools',
    mhExport: 'Export & Files',
    settings: 'Settings',
    settingsMapBusy: 'Close the map or finish or pause indexing, then reopen Settings.',
    settingsLabels: {
      'settings-title': 'Reader settings',
      'settings-intro': 'Changes apply immediately in this reader. Your PDF and notes stay unchanged.',
      'settings-reading': 'Reading and appearance',
      'settings-lang-label': 'Interface language',
      'settings-night-label': 'Dark PDF pages',
      'settings-autohide-label': 'Auto-hide top bar',
      'settings-features': 'Optional features',
      'settings-map-label': 'Knowledge map and PDF initialization',
      'settings-map-help': 'Loads on first use. Turning it off hides the entry points and keeps saved maps and indexes. Loaded modules stay until you reload.',
      'settings-previews-label': 'Preview internal PDF links on hover',
      'settings-previews-help': 'Turn off thumbnail rendering without changing where links go.',
      'settings-native-label': 'List annotations embedded in the PDF',
      'settings-native-help': 'Turn off the separate extraction for the notes list and reader overlays. PDF content, links, and your own notes are unaffected.',
      'settings-done': 'Done',
    },
    openTypora: 'Open Notes in Typora',
    openMd: 'Open Markdown Notes',
    exportPdf: 'Export Annotated PDF',
    exportPdfShort: 'Export PDF',
    showFinder: 'Show PDF in Finder',
    openExternal: 'Open in Default App',
    menuTip: (map) => `H Pen · A/⌥Drag Area · N Notes${map ? ' · K Map' : ''} · ⌘F Find`,
    findPlaceholder: 'Find in document…',
    findPrev: 'Previous match',
    findNext: 'Next match',
    noResults: '0 results',
    cropHint: 'Drag to select an equation, figure, or region (Esc to cancel)',
    commentPlaceholder: 'Add a comment… (⌘Enter to save, Esc to cancel)',
    cancel: 'Cancel',
    save: 'Save',
    apply: 'Apply',
    resetZero: 'Reset (0)',
    offsetTitle: 'Book Page Numbering',
    offsetPrefix: (p) => `Physical p. ${p} = Book p.`,
    offsetHintZero: 'No offset (physical page = book page)',
    offsetHintVal: (off) => `Current offset: ${off} (book = physical ${off > 0 ? `- ${off}` : `+ ${-off}`})`,
    offsetSaved: (off) => (off ? `Saved book page offset (${off})` : 'Reset book page offset'),
    pageInputLabel: 'Page number',
    setOffsetTitle: 'Set book page offset',
    zoomOutTitle: 'Zoom out (⌘-)',
    zoomModeTitle: 'Toggle Fit Width / Fit Page (⌘0)',
    zoomInTitle: 'Zoom in (⌘+)',
    penTitle: 'Highlighter Pen (H)',
    areaTitle: 'Area Marquee (A or Option+Drag)',
    findTitle: 'Find in document (⌘F)',
    moreTitle: 'More options',
    closeEsc: 'Close (Esc)',
    cancelEsc: 'Cancel (Esc)',
    deleteNote: 'Delete note',
    backTitle: (p, shortcut = true) => (p ? 'Back to p. ' + p : 'Jump back') + (shortcut ? ' (⌘[)' : ''),
    fwdTitle: (p, shortcut = true) => (p ? 'Forward to p. ' + p : 'Jump forward') + (shortcut ? ' (⌘])' : ''),
    linkPeekCta: 'Click to jump',
    linkPeekPage: (p) => `Peek · ${p}`,
    tocLoading: 'Loading table of contents…',
    tocEmpty: 'No bookmarks go to a page in this PDF. Select a range to jump to its first page.',
    noDoc: 'No PDF open yet',
    notesEmpty: 'No notes yet. Select text to highlight, press H for Pen, or A / Option+drag to crop an area.',
    notesCatEmpty: 'No notes in this category',
    pageLabel: (p, bp) => (bp && bp !== String(p) ? `Book p.${bp} (PDF p.${p})` : `Page ${p}`),
    shortPage: (p, bp) => (bp && bp !== String(p) ? `Book p.${bp}` : `p.${p}`),
    jump: 'Jump',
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
    agentBadge: 'Agent',
    byAgent: '· Agent',
    addCommentHint: 'Add comment…',
    unanchorable: '⚠️ Quote could not be anchored on page; saved in notes only',
    exportTyporaOk: 'Opened notes in Typora',
    exportTyporaPending: 'Opened original file in Typora (unmerged draft pending in Notes)',
    exportDefaultOk: 'Typora not found; opened in default app',
    exportDefaultPending: 'Opened original file in default app (unmerged draft pending in Notes)',
    exportPdfOk: (name) => `Exported annotated PDF: ${name}`,
    onlyPdfSupported: 'Only PDF files are supported',
    fileTooLarge: 'File too large (over 300 MB)',
    startupErr: (m) => `Startup error: ${m}`,
    fileMoved: 'Original PDF file was moved or deleted; please reopen it',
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

// Older panes still write the whole legacy object. Never write to it here.
const LEGACY_READER_PREFS = 'pdf-reader-prefs';
const READER_PREF_PREFIX = LEGACY_READER_PREFS + ':v2:';
const READER_PREF_IMPORT = READER_PREF_PREFIX + 'import:';
const ZOOM_PREFS = READER_PREF_PREFIX + 'zoom:';
const ZOOM_PRESETS = ['page-width', 'page-fit'];
const READER_DEFAULTS = {
  color: 'yellow',
  defaultZoom: 'page-width',
  lang: (navigator.language || '').toLowerCase().startsWith('zh') ? 'zh' : 'en',
  night: false,
  autoHideBar: false,
  showNativeAnnots: false,
  linkPreviews: true,
  knowledgeEnabled: true,
};

const S = {
  cid: currentConversation(),
  ...READER_DEFAULTS,
  version: '3.0.0',
  channel: '',
  doc: null,
  pdf: null,
  loadedFp: null,
  rangeFailed: false,
  items: [],
  nativeAnnots: [],
  sig: '',
  libSig: '',
  page: 1,
  pages: 0,
  pageLabels: null,
  zoomMode: 'page-width',
  customScale: 1,
  pen: false,
  areaMode: false,
  drawerTab: 'notes',
  filter: 'all',
  activeId: null,
  popId: null,
  openSeq: 0,
  navSeq: 0,
  loadToken: 0,
  initialPage: 1,
  resumeOnly: false,
  outline: null,
  tocUsesPageGroups: false,
  library: [],
  typora: false,
  unanchorable: new Set(),
  ocrPages: new Map(),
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

function readLocalJson(key) {
  try { return JSON.parse(localStorage.getItem(key)); }
  catch { return undefined; }
}

function writeLocalJson(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch { return false; }
}

function legacyReaderPrefs() {
  const prefs = readLocalJson(LEGACY_READER_PREFS);
  return prefs && typeof prefs === 'object' && !Array.isArray(prefs) ? prefs : {};
}

function validReaderPref(key, value) {
  if (key === 'color') return COLORS.includes(value);
  if (key === 'defaultZoom') return ZOOM_PRESETS.includes(value);
  if (key === 'lang') return value === 'en' || value === 'zh';
  return typeof READER_DEFAULTS[key] === 'boolean' && typeof value === 'boolean';
}

function readReaderPref(key, legacy = {}) {
  const explicit = readLocalJson(READER_PREF_PREFIX + key);
  if (validReaderPref(key, explicit)) return explicit;
  const imported = readLocalJson(READER_PREF_IMPORT + key);
  if (validReaderPref(key, imported)) return imported;
  const prior = key === 'defaultZoom' && !validReaderPref(key, legacy.defaultZoom) ? legacy.zoomMode : legacy[key];
  if (!validReaderPref(key, prior)) return READER_DEFAULTS[key];
  // Import into a separate fallback key. An in-flight migration from a stale
  // tab can never overwrite an independent field explicitly saved by the user.
  writeLocalJson(READER_PREF_IMPORT + key, prior);
  return prior;
}

const preferenceWrites = new Map();
let lastPreferenceRevision = 0;
async function loadPrefs() {
  const legacy = legacyReaderPrefs();
  const seed = {}, initial = {};
  for (const key of Object.keys(READER_DEFAULTS)) {
    S[key] = readReaderPref(key, legacy);
    initial[key] = readLocalJson(READER_PREF_PREFIX + key);
    if (validReaderPref(key, initial[key]) || validReaderPref(key, readLocalJson(READER_PREF_IMPORT + key))) {
      seed[key] = S[key];
    }
  }
  let booting = true, timer;
  const restore = api('/api/preferences', { seed }).then(({ preferences }) => {
    for (const key of Object.keys(READER_DEFAULTS)) {
      const value = preferences?.[key];
      if (!validReaderPref(key, value) || preferenceWrites.has(key)) continue;
      const latest = readLocalJson(READER_PREF_PREFIX + key);
      if (latest !== initial[key]) continue;
      if (booting || key === 'defaultZoom') S[key] = value;
      else if (key === 'color') setColor(value);
      else applyReaderSetting(key, value);
      writeLocalJson(READER_PREF_PREFIX + key, value);
    }
  }).catch(() => {}); // Older gateways still work with the browser cache.
  await Promise.race([restore, new Promise(resolve => { timer = setTimeout(resolve, 2000); })]);
  clearTimeout(timer);
  booting = false; // A slow response can still update the UI without blocking PDF open.
  S.zoomMode = S.defaultZoom;
}

async function saveReaderPref(key, value) {
  writeLocalJson(READER_PREF_PREFIX + key, value);
  // Capture the user action time before transport. A stalled request cannot queue
  // subsequent actions behind it, even when the host cannot abort a request.
  const revision = Math.max(lastPreferenceRevision + 1, Math.round((performance.timeOrigin + performance.now()) * 1000));
  lastPreferenceRevision = revision;
  let timer;
  const write = Promise.race([
    api('/api/preferences', { key, value, revision }, { keepalive: true }),
    new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Timeout')), 5000); }),
  ]).catch(() => {
    if (preferenceWrites.get(key) === write) toast(S.lang === 'zh' ? '设置未能保存到笔记库' : 'Could not save settings to the notes library.');
  }).finally(() => clearTimeout(timer));
  preferenceWrites.set(key, write);
  await write;
}

function validDocZoom(value) {
  if (value?.mode === 'custom' && Number.isFinite(value.scale) && value.scale >= 0.1 && value.scale <= 10) {
    return { mode: value.mode, scale: value.scale };
  }
  if (ZOOM_PRESETS.includes(value?.mode)) return { mode: value.mode };
  return null;
}

// Zoom records are immutable: cleanup can remove an old version without
// erasing a concurrent write to that document. Retain the last 60 PDFs,
// and use a bounded in-memory fallback in views where storage is blocked.
const MAX_DOC_ZOOM = 60;
const temporaryDocZoom = new Map();
let zoomCleanup = null;

function zoomEntries() {
  const entries = new Map();
  try {
    for (let i = 0, size = localStorage.length; i < size; i += 1) {
      const key = localStorage.key(i);
      if (!key?.startsWith(ZOOM_PREFS)) continue;
      const [id, generation] = key.slice(ZOOM_PREFS.length).split(':');
      const version = Number(generation);
      if (!id || !generation || !Number.isSafeInteger(version) || version < 0) continue;
      entries.set(key, { key, id, version });
    }
  } catch {}
  return [...entries.values()].sort((a, b) => b.version - a.version || b.key.localeCompare(a.key));
}

function scheduleZoomCleanup() {
  if (zoomCleanup !== null) return;
  zoomCleanup = setTimeout(() => {
    zoomCleanup = null;
    const retained = new Set();
    for (const entry of zoomEntries()) {
      if (retained.has(entry.id) || retained.size >= MAX_DOC_ZOOM) {
        try { localStorage.removeItem(entry.key); } catch {}
      } else {
        retained.add(entry.id);
      }
    }
  }, 0);
}

function loadDocZoom(docId) {
  if (temporaryDocZoom.has(docId)) return temporaryDocZoom.get(docId);
  const id = encodeURIComponent(docId);
  for (const entry of zoomEntries()) {
    if (entry.id !== id) continue;
    const zoom = validDocZoom(readLocalJson(entry.key));
    if (zoom) return zoom;
  }
  const prior = validDocZoom(legacyReaderPrefs().docZoom?.[docId]);
  // Version 0 is only an import; it cannot beat an explicit zoom change.
  if (prior && writeLocalJson(ZOOM_PREFS + id + ':0', prior)) scheduleZoomCleanup();
  return prior;
}

function saveDocZoom(docId, zoom) {
  // Same-document writes may tie only if truly concurrent; the suffix
  // keeps their records distinct and gives readers a deterministic winner.
  const version = (zoomEntries()[0]?.version || 0) + 1;
  const key = ZOOM_PREFS + encodeURIComponent(docId) + ':' + version + ':' + Math.random().toString(36).slice(2);
  temporaryDocZoom.delete(docId);
  if (writeLocalJson(key, zoom)) {
    scheduleZoomCleanup();
  } else {
    temporaryDocZoom.set(docId, zoom);
    if (temporaryDocZoom.size > MAX_DOC_ZOOM) temporaryDocZoom.delete(temporaryDocZoom.keys().next().value);
  }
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

async function copyText(text, silent = false, current = () => true) {
  if (!current()) return false;
  let copied = false;
  try {
    await navigator.clipboard.writeText(text);
    copied = true;
  } catch {
    // A textarea appended to body cannot take focus behind a native modal.
    // execCommand may still report success while retaining the old clipboard.
    if (!current() || document.querySelector('dialog:modal')) return false;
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
  $('reader-navigation').setAttribute('aria-label', S.lang === 'zh' ? '阅读器工具' : 'Reader controls');
  labelPageRegions();
  $('empty-title').textContent = t.emptyTitle;
  $('empty-desc').textContent = t.emptyDesc;
  $('empty-hint').textContent = t.emptyHint;
  if (!$('empty').classList.contains('hidden')) showEmpty();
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
  $('drawer-add-note').title = t.addNoteTitle;
  $('drawer-close').title = t.closeEsc;
  $('drawer-close').setAttribute('aria-label', t.closeEsc);
  $('sel-comment').textContent = t.noteBtn;
  for (const id of ['sel-annotate', 'area-annotate', 'pop-annotate']) {
    setIconLabel($(id), 'ask', t.annotateBtn);
    $(id).title = t.annotateTitle;
  }
  for (const id of ['sel-tray', 'area-tray', 'pop-tray']) {
    $(id).textContent = t.addTrayBtn;
    $(id).title = t.addTrayTitle;
  }
  $('sel-copy').textContent = t.copyBtn;
  $('sel-followup-label').textContent = t.highlighted;
  $('sel-followup-comment').textContent = t.addComment;
  $('sel-followup-undo').textContent = t.undo;
  $('area-copy').textContent = t.copyImgBtn;
  $('area-cancel').title = t.cancelEsc;
  $('area-cancel').setAttribute('aria-label', t.cancelEsc);
  $('pop-copy').textContent = t.copyBtn;
  $('pop-delete').title = t.deleteNote;
  $('pop-delete').setAttribute('aria-label', t.deleteNote);
  $('legacy-annotation-status').textContent = t.legacyAnnotationPending;
  $('modal-cancel').textContent = t.cancel;
  $('modal-ok').textContent = t.ok;
  $('offset-title').textContent = t.offsetTitle;
  $('offset-reset').textContent = t.resetZero;
  $('offset-save').textContent = t.apply;
  $('page-input').setAttribute('aria-label', t.pageInputLabel);
  $('btn-page-offset').title = t.setOffsetTitle;
  $('offset-input').setAttribute('aria-label', S.lang === 'zh' ? '书本页码' : 'Book page number');
  $('btn-zoom-out').title = t.zoomOutTitle;
  $('btn-zoom-out').setAttribute('aria-label', t.zoomOutTitle);
  $('btn-zoom-mode').title = t.zoomModeTitle;
  $('btn-zoom-in').title = t.zoomInTitle;
  $('btn-zoom-in').setAttribute('aria-label', t.zoomInTitle);
  $('btn-pen').title = t.penTitle;
  $('btn-pen').setAttribute('aria-label', t.penTitle);
  $('btn-area').title = t.areaTitle;
  $('btn-area').setAttribute('aria-label', t.areaTitle);
  $('btn-find').title = t.findTitle;
  $('btn-find').setAttribute('aria-label', t.findTitle);
  $('btn-more').title = t.moreTitle;
  $('btn-more').setAttribute('aria-label', t.moreTitle);
  $('pen-close').title = t.exitPen;
  $('pen-close').setAttribute('aria-label', t.exitPen);
  if ($('area-pill-text')) $('area-pill-text').textContent = t.areaPillText;
  if ($('area-pill-close')) {
    $('area-pill-close').title = t.exitArea;
    $('area-pill-close').setAttribute('aria-label', t.exitArea);
  }
  for (const sw of document.querySelectorAll('#pen-palette .swatch, #sel-toolbar .swatch, #hl-popover .swatch')) {
    const lbl = colorLabel(sw.dataset.color);
    sw.title = lbl;
    sw.setAttribute('aria-label', lbl);
  }
  for (const sw of document.querySelectorAll('#area-toolbar .swatch')) {
    const lbl = `${t.areaBadge}: ${colorLabel(sw.dataset.areaColor)}`;
    sw.title = lbl;
    sw.setAttribute('aria-label', lbl);
  }
  $('find-input').placeholder = t.findPlaceholder;
  $('find-prev').title = t.findPrev + ' (Shift+Enter)';
  $('find-prev').setAttribute('aria-label', t.findPrev);
  $('find-next').title = t.findNext + ' (Enter)';
  $('find-next').setAttribute('aria-label', t.findNext);
  $('find-close').title = t.closeEsc;
  $('find-close').setAttribute('aria-label', t.closeEsc);
  $('crop-hint').textContent = t.cropHint;
  $('link-peek-cta').textContent = t.linkPeekCta;
  if ($('mh-view')) $('mh-view').textContent = t.mhView;
  if ($('mh-export')) $('mh-export').textContent = t.mhExport;
  $('mi-initialize').textContent = S.lang === 'zh' ? 'PDF 初始化' : 'Initialize PDF';
  if ($('mi-rotate')) $('mi-rotate').textContent = S.lang === 'zh' ? '旋转 90°' : 'Rotate 90°';
  if ($('btn-page-note')) {
    const nLabel = S.lang === 'zh' ? '分栏写笔记 (N)' : 'Write Notes (N)';
    $('btn-page-note').title = nLabel;
    $('btn-page-note').setAttribute('aria-label', nLabel);
  }
  if ($('btn-drawer')) {
    const dLabel = S.lang === 'zh' ? '目录与批注' : 'Contents & Annotations';
    $('btn-drawer').title = dLabel;
    $('btn-drawer').setAttribute('aria-label', dLabel);
    $('drawer').setAttribute('aria-label', dLabel);
    $('drawer-tabs').setAttribute('aria-label', dLabel);
  }
  if ($('btn-knowledge')) {
    const kLabel = S.lang === 'zh' ? '知识导图 (K)' : 'Knowledge Map (K)';
    $('btn-knowledge').title = kLabel;
    $('btn-knowledge').setAttribute('aria-label', kLabel);
  }
  for (const [id, label] of Object.entries(t.settingsLabels)) $(id).textContent = label;
  $('btn-settings').title = t.settings;
  $('btn-settings').setAttribute('aria-label', t.settings);
  $('settings-trigger-label').textContent = t.settings;
  syncReaderSettings();
  $('mi-export').textContent = S.typora ? t.openTypora : t.openMd;
  $('mi-export-pdf').textContent = t.exportPdf;
  if ($('mi-project')) $('mi-project').textContent = S.lang === 'zh' ? '打开书本项目目录' : 'Open Book Project Folder';
  $('mi-reveal').textContent = t.showFinder;
  $('mi-external').textContent = t.openExternal;
  $('mi-update').textContent = t.checkUpdates(S.version || '3.0.0');
  $('upd-copy').textContent = t.copyCmd;
  $('upd-open').textContent = t.openRelease;
  $('upd-close').textContent = t.close;
  $('btn-export').textContent = S.typora ? t.openTypora : t.openMd;
  $('btn-export-pdf').textContent = t.exportPdfShort;
  updateDocUI();
  updateZoomLabel();
  updateNavHistoryUI();
  if (drawerOpen()) renderDrawer();
  window.__pdfReaderM1?.onLangChanged?.(S.lang);
  if (S.rangeFailed && !pendingOpen) showRangeFailure();
}

// ---------------------------------------------------------------------------
// backend calls (all POST; window.sidecar.fetch adds the pane token)
// ---------------------------------------------------------------------------

function post(path, payload = {}, options = {}) {
  const init = { method: 'POST', body: JSON.stringify(payload) };
  // The boolean can cross the embedded bridge. Delivery on close still depends on the host.
  if (options.keepalive) init.keepalive = true;
  // Only browser fetch and the standalone preload accept AbortSignal.
  // Embedded hosts may serialize it to {}; callers still reject stale results.
  if (options.signal && (window.__PDF_READER_STANDALONE__ || !window.sidecar?.fetch)) init.signal = options.signal;
  if (window.sidecar?.fetch) return window.sidecar.fetch(path, init);
  return fetch(path, { ...init, headers: { 'Content-Type': 'application/json' } });
}

async function api(path, payload, options) {
  const res = await post(path, payload, options);
  let data = null;
  try {
    data = await res.json();
  } catch {}
  if (!res.ok) throw new Error(data?.error || `HTTP ${res.status}`);
  if (data && data.ok === false && !data.cancelled) throw new Error(data.error || 'Operation failed');
  return data || {};
}

async function apiBytes(path, payload, options) {
  const res = await post(path, payload, options);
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

let lastBackground;
function syncTheme() {
  const root = document.documentElement;
  const style = getComputedStyle(root);
  const host = style.getPropertyValue('--background').trim();
  const fallback = style.backgroundColor;
  const key = [host, fallback, style.color, style.colorScheme].join('|');
  if (key === lastBackground) return;
  lastBackground = key;
  // Let the browser convert the host's CSS color (including P3 and OKLCH)
  // into a single sRGB pixel. Pen changes also mutate :root's inline style.
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 1;
  try {
    const ctx = canvas.getContext('2d', { colorSpace: 'srgb' });
    if (!ctx) return;
    // A transparent host root can still provide a background token. Resolve
    // it in the root's color context, including currentColor and light-dark().
    const colors = [fallback];
    if (host) {
      canvas.hidden = true;
      canvas.style.backgroundColor = 'var(--background)';
      root.append(canvas);
      colors.unshift(getComputedStyle(canvas).backgroundColor);
    }
    ctx.fillStyle = 'transparent'; // Canvas ignores unsupported assignments.
    for (const color of colors) {
      ctx.fillStyle = color;
      ctx.fillRect(0, 0, 1, 1);
      const [r, g, b, alpha] = ctx.getImageData(0, 0, 1, 1).data;
      if (!alpha) continue;
      root.dataset.theme = 0.2126 * r + 0.7152 * g + 0.0722 * b < 0.45 * 255 ? 'dark' : 'light';
      break;
    }
  } catch {} // Keep the preloaded theme when a host blocks pixel readback.
  finally { canvas.remove(); }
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
  bBack.setAttribute('aria-label', bBack.title);
  bFwd.title = T().fwdTitle(lastFwd?.page || 0);
  bFwd.setAttribute('aria-label', bFwd.title);
  const menuBack = $('mi-jump-back');
  const menuFwd = $('mi-jump-forward');
  menuBack.hidden = bBack.disabled;
  menuFwd.hidden = bFwd.disabled;
  menuBack.textContent = T().backTitle(lastBack?.page || 0, false);
  menuFwd.textContent = T().fwdTitle(lastFwd?.page || 0, false);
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

// PDF.js creates the page views before pagesinit and retains their divs on
// rotation, even in single-page mode. Only revisit them on a language change.
const fallbackPageNames = new WeakMap();
function labelPageRegions() {
  const { pageLabel } = T();
  for (let n = 1; n <= pdfViewer.pagesCount; n++) {
    const div = pageView(n)?.div;
    if (!div || div.getAttribute('role') !== 'region') continue;
    const label = div.getAttribute('aria-label');
    const ours = label && label === fallbackPageNames.get(div);
    if (div.getAttribute('aria-labelledby')?.trim() || div.title.trim()) {
      if (ours) div.removeAttribute('aria-label');
      fallbackPageNames.delete(div);
      continue;
    }
    if (label?.trim() && !ours) continue;
    const name = pageLabel(n);
    div.setAttribute('aria-label', name);
    fallbackPageNames.set(div, name);
  }
}

let restoringSavedPage = false;
eventBus.on('pagesinit', () => {
  labelPageRegions();
  // An automatic restore must not look like a new page interaction.
  restoringSavedPage = S.resumeOnly;
  try {
    if (S.zoomMode === 'custom' && Number.isFinite(S.customScale) && S.customScale >= 0.1 && S.customScale <= 10) {
      pdfViewer.currentScale = S.customScale;
    } else {
      pdfViewer.currentScaleValue = S.zoomMode === 'page-fit' ? 'page-fit' : 'page-width';
    }
    updateZoomLabel(pdfViewer.currentScale, pdfViewer.currentScaleValue);
    if (S.initialPage > 1) pdfViewer.currentPageNumber = S.initialPage;
    updatePageUI();
  } finally {
    restoringSavedPage = false;
  }
});

eventBus.on('pagechanging', ({ pageNumber }) => {
  S.page = pageNumber;
  updatePageUI();
  reportState();
  if (!restoringSavedPage) saveLastPage();
  window.__pdfReaderM1?.onPageChanged?.(S.page);
});

eventBus.on('scalechanging', ({ scale, presetValue }) => {
  window.__pdfReaderM1?.positionReaderChat?.();
  updateZoomLabel(scale, presetValue);
  if (!presetValue && S.zoomMode === 'custom' && Number.isFinite(scale) && scale >= 0.1 && scale <= 10) {
    S.customScale = Math.round(scale * 10000) / 10000;
  }
});

eventBus.on('rotationchanging', () => {
  window.__pdfReaderM1?.positionReaderChat?.();
  closePopover(true);
  hideSelToolbar();
  hideLinkPeek();
  cancelAreaDraft();
  window.getSelection()?.removeAllRanges();
  for (const spotlight of container.querySelectorAll('.pr-spotlight')) spotlight.remove();
  for (const page of visiblePages()) {
    renderPageHighlights(page);
    updateOcrLayerMetrics(page);
  }
});

eventBus.on('pagerendered', ({ pageNumber }) => {
  renderPageHighlights(pageNumber);
  updateOcrLayerMetrics(pageNumber);
  maybeInjectOcrLayer(pageNumber);
});

eventBus.on('textlayerrendered', ({ pageNumber }) => {
  renderPageHighlights(pageNumber);
  anchorPageItems(pageNumber);
  maybeInjectOcrLayer(pageNumber);
});

let lastPageTimer = 0;
let pendingLastPage = null;
const lastPageWrites = new Map();
const editionKey = (doc, fp) => doc + '/' + fp;
const lastPageViewId = Array.from(crypto.getRandomValues(new Uint8Array(16)), n => n.toString(16).padStart(2, '0')).join('');
let lastPageActionUs = 0;

function saveLastPage() {
  if (!S.doc || !S.loadedFp) return;
  // Timestamp the turn, not the debounced write. Tabs on this device use
  // the high-resolution epoch clock; ensure strict ordering within a pane
  // even when the browser rounds two timestamps to the same value.
  lastPageActionUs = Math.max(lastPageActionUs + 1, Math.round((performance.timeOrigin + performance.now()) * 1000));
  pendingLastPage = { doc: S.doc.id, fp: S.loadedFp, last_page: S.page,
    last_page_intent: [lastPageActionUs, lastPageViewId] };
  clearTimeout(lastPageTimer);
  lastPageTimer = setTimeout(flushLastPage, 1500);
}

function flushLastPage() {
  clearTimeout(lastPageTimer);
  const snapshot = pendingLastPage;
  pendingLastPage = null;
  if (!snapshot) return;
  const key = editionKey(snapshot.doc, snapshot.fp);
  const previous = lastPageWrites.get(key);
  const write = { page: snapshot.last_page, intent: snapshot.last_page_intent };
  lastPageWrites.set(key, write);
  function forget() {
    if (lastPageWrites.get(key) === write) lastPageWrites.delete(key);
  }
  function retain() {
    if (lastPageWrites.get(key) !== write) return;
    // A lost response may follow a commit. Keep a short-lived, edition-bound
    // resume hint instead of replaying a write on a possibly older gateway.
    write.expiry = setTimeout(forget, 5 * 60_000);
    console.warn('[pdf-reader] Reading position save not confirmed. Keeping a temporary resume point in this tab.');
  }
  function send() {
    if (lastPageWrites.get(key) !== write) return;
    write.queued = null;
    write.promise = api('/api/doc/meta', snapshot, { keepalive: true }).then(({ ok, doc }) => {
      if (ok && doc?.id === snapshot.doc && doc.fp === snapshot.fp) forget();
      else retain();
    }, retain);
    return write.promise;
  }
  // Normally wait for the previous save of this edition, retaining only
  // the latest unsent turn. Switching books never waits for a save.
  if (previous) {
    clearTimeout(previous.expiry);
    write.queued = send;
    write.promise = previous.promise.then(() => write.queued?.());
  } else send();
}

function flushPositionsOnHide() {
  flushLastPage();
  // Start queued requests before this page can be frozen. The gateway
  // compares the original turn stamps if requests arrive out of order.
  for (const write of lastPageWrites.values()) write.queued?.();
}
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') flushPositionsOnHide();
});
window.addEventListener('pagehide', flushPositionsOnHide);

function updatePageUI() {
  const input = $('page-input');
  if (document.activeElement !== input) input.value = S.pdf ? String(S.page) : '–';
  $('page-count').textContent = S.pdf ? String(S.pages) : '–';
  const pill = $('book-page-pill');
  const bp = S.pdf ? bookPageFor(S.page) : '';
  const showBook = Boolean(S.pdf && bp && bp !== String(S.page));
  pill.textContent = showBook ? (S.lang === 'zh' ? `书${bp}` : `bk ${bp}`) : '';
  pill.title = pill.textContent;
  pill.classList.toggle('hidden', !showBook);
  if (S.tocUsesPageGroups && S.drawerTab === 'toc' && drawerOpen()) markCurrentPageGroup();
}

function updateZoomLabel(scale = pdfViewer.currentScale, preset = pdfViewer.currentScaleValue) {
  const label = $('btn-zoom-mode');
  if (preset === 'page-width') label.textContent = T().width;
  else if (preset === 'page-fit') label.textContent = T().pageFit;
  else label.textContent = `${Math.round((scale || 1) * 100)}%`;
}

function setZoomMode(mode) {
  S.zoomMode = mode;
  if (ZOOM_PRESETS.includes(mode)) {
    S.defaultZoom = mode;
    saveReaderPref('defaultZoom', mode);
  }
  if (S.doc) saveDocZoom(S.doc.id, { mode });
  if (S.pdf) pdfViewer.currentScaleValue = mode;
}

function zoomBy(factor, origin) {
  if (!S.pdf) return;
  S.zoomMode = 'custom';
  pdfViewer.updateScale({ scaleFactor: factor, drawingDelay: 250, ...(origin ? { origin } : {}) });
  // Applying a saved scale on open must not persist that snapshot again.
  // Only explicit zoom interactions update the document's setting.
  const scale = pdfViewer.currentScale;
  if (S.doc && Number.isFinite(scale) && scale >= 0.1 && scale <= 10) {
    saveDocZoom(S.doc.id, { mode: 'custom', scale: Math.round(scale * 10000) / 10000 });
  }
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
  const aw = appEl.clientWidth || sw;
  appEl.classList.toggle('wide-bar', aw >= 900);
  appEl.classList.toggle('micro', aw < 360);
  appEl.classList.toggle('compact', aw < 620);
  appEl.classList.toggle('menu-history', aw < 480);
  appEl.classList.toggle('ultra-compact', aw < 400);
  syncSidebarChat();
  const vw = viewerShell.clientWidth;
  // Let PDF.js reserve its own fit-width gutter. The page and every
  // annotation layer continue to share a single, borderless viewport.
  if (pdfViewer.removePageBorders !== (vw < 760)) {
    pdfViewer.removePageBorders = vw < 760;
    $('viewer').classList.toggle('removePageBorders', pdfViewer.removePageBorders);
  }
  viewerShell.classList.toggle('compact', vw < 620);
  viewerShell.classList.toggle('ultra-compact', vw < 400);
}
const layoutResizeObserver = new ResizeObserver(() => {
  syncResponsiveLayout();
  hideSelToolbar();
  hideLinkPeek();
  if (areaDraft && !pendingAreaCrop) cancelAreaDraft();
  const { pdf, zoomMode } = S;
  if (!pdf || (zoomMode !== 'page-width' && zoomMode !== 'page-fit')) return;
  cancelAnimationFrame(resizeRaf);
  resizeRaf = requestAnimationFrame(() => {
    if (pdfViewer.pdfDocument !== pdf || !pdfViewer.pagesCount || S.zoomMode !== zoomMode) return;
    // A page turn can precede PDF.js's scroll frame. Refresh the visible
    // position before fitting so the zoom anchors to the new reading location.
    pdfViewer.update();
    pdfViewer.currentScaleValue = zoomMode;
  });
});
layoutResizeObserver.observe(stage);
layoutResizeObserver.observe(viewerShell);

// A docked panel can leave much less room than the window width suggests.
// Use the existing collapse action so drafts, attached text and active turns
// retain the same lifetime as when the reader collapses chat manually.
const MIN_SPLIT_VIEWER_HEIGHT = 220;
function crampedSidebar() {
  if (stage.classList.contains('notes-split-open') && stage.classList.contains('split-vertical')) {
    return viewerShell.clientHeight < MIN_SPLIT_VIEWER_HEIGHT;
  }
  return (drawerOpen() || stage.classList.contains('notes-split-open')) && viewerShell.clientWidth < 320;
}

function syncSidebarChat() {
  const chat = $('reader-chat');
  const resume = stage.classList.contains('notes-yield');
  const focus = document.activeElement;
  const stacked = stage.classList.contains('split-vertical');
  const keepChat = !chat.hidden && stage.classList.contains('notes-split-open')
    && (resume || (stacked && chat.contains(focus)));
  // Stacked notes take at least half the available height. Skip restoring
  // them if even the largest possible split viewer would still be cramped.
  if (resume && keepChat && stacked
      && Math.ceil(viewerShell.clientHeight / 2) < MIN_SPLIT_VIEWER_HEIGHT) return;
  if (resume) stage.classList.remove('notes-yield');
  const tight = crampedSidebar();
  if (keepChat && tight) {
    stage.classList.add('notes-yield');
    stage.classList.remove('tight-sidebar');
    return;
  }
  stage.classList.toggle('tight-sidebar', tight);
  if (!tight || chat.hidden) return;
  $('reader-chat-collapse').click();
  if (!chat.contains(focus)) focus?.focus({ preventScroll: true });
}

// Make room before chat measures its anchor. Waiting for a mutation callback
// would give its first layout the width of the strip beside the drawer.
function arrangeChatSidebar(open) {
  if (open && crampedSidebar()) {
    if (drawerOpen()) return closeDrawer();
    stage.classList.add('notes-yield');
    stage.classList.remove('tight-sidebar');
  } else if (!open) {
    stage.classList.remove('notes-yield');
  }
}

// ---- Fixed 38px top bar (opt-in Auto-hide when S.autoHideBar === true) ----

const topbar = $('topbar');
topbar.addEventListener('focusin', showBar);

function barLocked() {
  return !S.autoHideBar || !S.pdf
    || !$('findbar').classList.contains('hidden')
    || !$('library-menu').classList.contains('hidden')
    || !$('more-menu').classList.contains('hidden')
    || !$('offset-popover').classList.contains('hidden')
    || $('reader-settings').open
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
  const bar = $('sel-toolbar');
  if (!$('sel-chat').hidden && !bar.classList.contains('hidden') && !lastFollowupItem && selectionInViewer()) {
    const anchor = selectionAnchor();
    if (anchor) placeFloating(bar, anchor);
    else hideSelToolbar();
  } else {
    hideSelToolbar();
  }
  hideLinkPeek();
  if (areaDraft && !pendingAreaCrop) cancelAreaDraft();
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
let peekGeneration = 0;

function hideLinkPeek() {
  peekGeneration++;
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

function releaseLinkPreview() {
  hideLinkPeek();
  const canvas = $('link-peek-canvas');
  canvas.width = canvas.height = 0;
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

async function showLinkPeek(anchorEl, dest, turn) {
  const pdf = S.pdf;
  const current = () => S.linkPreviews && pdf === S.pdf && peekGeneration === turn && peekActiveAnchor === anchorEl;
  if (!pdf || !current()) return;
  const resolved = await resolveDestTarget(dest);
  if (!resolved || !current()) return;
  const { pageNumber, explicit } = resolved;
  const page = await pdf.getPage(pageNumber);
  if (!current()) return;

  const peek = $('link-peek');
  const canvas = $('link-peek-canvas');
  const cssW = 320;
  const cssH = 152;
  const dpr = Math.min(2, window.devicePixelRatio || 1);

  const rotation = (page.rotate + (pdfViewer.pagesRotation || 0)) % 360;
  const baseVp = page.getViewport({ scale: 1, rotation });
  const scale = (cssW * dpr) / Math.max(1, baseVp.width);
  const vp = page.getViewport({ scale, rotation });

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
  } finally {
    if (peekRenderTask === renderTask) peekRenderTask = null;
  }
  if (!current()) return;

  peekDest = dest;
  $('link-peek-label').textContent = T().linkPeekPage(T().shortPage(pageNumber, bookPageFor(pageNumber)));
  const ar = anchorEl.getBoundingClientRect();
  placeFloating(peek, { x: (ar.left + ar.right) / 2, top: ar.top, bottom: ar.bottom });
}

container.addEventListener('pointerover', (e) => {
  if (!S.linkPreviews || e.pointerType === 'touch') return;
  const a = e.target.closest?.('.annotationLayer a');
  if (!a || a === peekActiveAnchor) return;
  const dest = extractInternalDest(a);
  if (!dest) return;
  hideLinkPeek();
  peekActiveAnchor = a;
  const turn = peekGeneration;
  peekTimer = setTimeout(() => {
    showLinkPeek(a, dest, turn).catch(() => {});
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

const MAX_CACHED_OCR_PAGES = 32;

function updateOcrLayerMetrics(pageNumber) {
  const div = pageView(pageNumber)?.div;
  const layer = div?.querySelector(':scope > .pr-ocr-layer');
  if (!layer || !div.clientWidth || !div.clientHeight) return;
  const rotation = pdfViewer.pagesRotation || 0;
  for (const span of layer.children) {
    const [x, y, w, h] = displayedRect(span.ocrBox);
    // The glyphs and the bounding box rotate together. Keep geometry
    // normalized, but size the pre-rotation text box in CSS pixels.
    const quarter = rotation === 90 || rotation === 270;
    const left = x + (rotation === 90 || rotation === 180 ? w : 0);
    const top = y + (rotation === 180 || rotation === 270 ? h : 0);
    const width = quarter ? h * div.clientHeight : w * div.clientWidth;
    const height = quarter ? w * div.clientWidth : h * div.clientHeight;
    span.style.cssText = `left:${left * 100}%;top:${top * 100}%;width:${width}px;height:${height}px;`
      + `font-size:${Math.max(8, Math.round(height * 0.85))}px;transform-origin:0 0;transform:rotate(${rotation}deg)`;
  }
}

function mountOcrLayer(pageNumber, blocks) {
  const div = pageView(pageNumber)?.div;
  if (!div || div.querySelector(':scope > .pr-ocr-layer')) return;
  const nativeText = div.querySelector(':scope > .textLayer')?.textContent || '';
  if (nativeText.replace(/\s+/g, '').length >= 4) return;
  const layer = el('div', 'pr-ocr-layer');
  for (const block of blocks) {
    const span = el('span', 'pr-ocr-span', block.text);
    span.ocrBox = block.box;
    layer.append(span);
  }
  div.append(layer);
  updateOcrLayerMetrics(pageNumber);
  anchorPageItems(pageNumber);
}

async function maybeInjectOcrLayer(pageNumber) {
  if (!S.doc || !S.pdf) return;
  const div = pageView(pageNumber)?.div;
  if (!div || div.querySelector(':scope > .pr-ocr-layer')) return;
  const nativeText = div.querySelector(':scope > .textLayer')?.textContent || '';
  if (nativeText.replace(/\s+/g, '').length >= 4) return;
  const cache = S.ocrPages;
  if (cache.has(pageNumber)) {
    const blocks = cache.get(pageNumber);
    if (blocks?.length) {
      cache.delete(pageNumber);
      cache.set(pageNumber, blocks);
      mountOcrLayer(pageNumber, blocks);
    }
    return;
  }

  // PDF.js recycles page overlays on zoom, rotate and scroll. Cache bounded
  // OCR blocks (including misses), not element references to old page layers.
  const pending = {};
  cache.set(pageNumber, pending);
  if (cache.size > MAX_CACHED_OCR_PAGES) cache.delete(cache.keys().next().value);
  const { doc, pdf } = S;
  try {
    const r = await api('/api/doc/ocr', { doc: doc.id, fp: S.loadedFp, page: pageNumber });
    if (S.pdf !== pdf || cache.get(pageNumber) !== pending) return;
    const blocks = r.cached && Array.isArray(r.blocks) ? r.blocks.flatMap(block => {
      const box = block.bbox || block.rect;
      const text = String(block.text || '').trim();
      return text && Array.isArray(box) && box.length === 4 && box.every(Number.isFinite) ? [{ text, box }] : [];
    }) : [];
    cache.set(pageNumber, blocks);
    if (blocks.length) mountOcrLayer(pageNumber, blocks);
  } catch {
    if (cache.get(pageNumber) === pending) cache.delete(pageNumber);
  }
}

// ---------------------------------------------------------------------------
// documents
// ---------------------------------------------------------------------------

function showLoading(text) {
  $('range-read-error').classList.add('hidden');
  $('loading-text').textContent = text;
  $('loading').classList.remove('hidden');
}
function showRangeFailure() {
  $('range-read-error-text').textContent = T().rangeReadFailed;
  $('btn-reopen-range').textContent = T().rangeReopen;
  $('range-read-error').classList.remove('hidden');
}
function hideLoading() {
  $('loading').classList.add('hidden');
  $('range-read-error').classList.toggle('hidden', !S.rangeFailed || Boolean(pendingOpen));
  if (S.rangeFailed && !pendingOpen) showRangeFailure();
}
$('btn-reopen-range').addEventListener('click', () => {
  if (S.rangeFailed && S.doc && !pendingOpen) void openDocById(S.doc.id, S.page);
});

function showEmpty() {
  appEl.classList.toggle('is-empty', !S.doc && !pendingOpen);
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

function askPassword(retry, attempt) {
  return new Promise((resolve) => {
    const modal = $('modal');
    const input = $('modal-input');
    $('modal-title').textContent = retry ? T().pwRetry : T().pwPrompt;
    input.value = '';
    modal.classList.remove('hidden');
    input.focus();
    const done = (val) => {
      attempt.closePassword = null;
      modal.classList.add('hidden');
      $('modal-ok').onclick = null;
      $('modal-cancel').onclick = null;
      input.onkeydown = null;
      resolve(val);
    };
    attempt.closePassword = () => done(null);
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
const RANGE_TIMEOUT_MS = 15_000;

async function pdfSource(doc, onRangeFailure) {
  const { size } = await api('/api/pdf/info', { doc: doc.id });
  if (size <= LAZY_LOAD_BYTES) return { data: await apiBytes('/api/pdf', { doc: doc.id }) };
  const controller = new AbortController();
  let disposed = false;
  const readRange = async (begin, end) => {
    let timer;
    try {
      const bytes = await Promise.race([
        apiBytes('/api/pdf/range', { doc: doc.id, begin, end }, { signal: controller.signal }),
        // The embedded bridge may ignore abort signals.
        new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(T().rangeReadTimeout)), RANGE_TIMEOUT_MS); }),
      ]);
      if (bytes.length !== end - begin) throw new Error(T().rangeReadShort);
      return bytes;
    } finally {
      clearTimeout(timer);
    }
  };
  const retryRange = async (begin, end) => {
    try {
      return await readRange(begin, end);
    } catch (err) {
      if (disposed) throw err;
      return readRange(begin, end);
    }
  };
  let first;
  try {
    first = await retryRange(0, Math.min(size, RANGE_CHUNK));
  } catch (err) {
    controller.abort();
    throw err;
  }
  const transport = new pdfjsLib.PDFDataRangeTransport(size, first);

  const fetchBytes = async (b, e) => {
    const parts = [];
    for (let x = b; x < e; x += SCAN_BLOCK) {
      parts.push(retryRange(x, Math.min(e, x + SCAN_BLOCK)));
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
  transport.abort = () => {
    if (disposed) return;
    disposed = true;
    controller.abort();
    windows.length = 0;
  };
  let last = null;
  let dir = 0;
  let streak = 0;
  transport.requestDataRange = (begin, end) => {
    if (disposed) return;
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
      const remove = () => {
        const i = windows.indexOf(win);
        if (i >= 0) windows.splice(i, 1);
      };
      // A rejected promise is never useful as a cached range. Handle both
      // branches here rather than spawning an unhandled rejection via finally.
      void win.promise.then(() => { if (!disposed) setTimeout(remove, 3000); }, remove);
    }
    last = { begin, end };
    const upto = owner && dir > 0 ? win.e : end;
    win.promise
      .then((data) => {
        // A more recent open does not invalidate the still-visible PDF.
        if (!disposed) transport.onDataRange(begin, data.subarray(begin - win.b, upto - win.b));
      })
      .catch((err) => {
        if (disposed) return;
        // PDFDataRangeTransport has no error callback. Stop the worker that
        // is waiting for the bytes and let the owner settle or offer retry.
        transport.abort();
        onRangeFailure(err);
      });
  };
  transport.transportReady();
  return { range: transport, rangeChunkSize: RANGE_CHUNK, disableAutoFetch: true, disableStream: true };
}

function setMappedPdfPages(pdf) {
  const mapper = pdfjsLib.PagesMapper?.instance;
  if (mapper) mapper.pagesNumber = pdf?.numPages || 0;
}

let openGeneration = 0;
let lastOpenIntentAt = 0;
let pendingOpen = null;

function createPdfLoad(source) {
  // Use the same authenticated blob worker as before, but give each candidate
  // its own port. A worker stalled on missing bytes cannot block the next PDF.
  let port, worker;
  try {
    port = new Worker(globalThis.__pdfReaderWorkerUrl, { type: 'module' });
    worker = new pdfjsLib.PDFWorker({ port });
  } catch (err) {
    port?.terminate();
    port = null;
    globalThis.__pdfReaderReport?.('warn', `module worker unavailable: ${err.message}`);
  }
  let task;
  try {
    task = pdfjsLib.getDocument({ ...DOC_OPTIONS, ...source, ...(worker && { worker }) });
  } catch (err) {
    worker?.destroy();
    port?.terminate();
    source.range?.abort();
    throw err;
  }
  let closed = false;
  return {
    task,
    close() {
      if (closed) return;
      closed = true;
      source.range?.abort();
      let portCleared = false;
      const clearPort = () => {
        if (portCleared) return;
        portCleared = true;
        clearTimeout(timer);
        worker?.destroy();
        port?.terminate();
      };
      // PDF.js ordinarily shuts down itself. A failed byte stream can stall
      // that handshake; bound the lifetime of the dedicated native port.
      const timer = setTimeout(clearPort, 1000);
      void task.destroy().then(clearPort, clearPort);
    },
  };
}

function disposeOpen(attempt) {
  if (!attempt) return;
  attempt.cancel();
  attempt.closePassword?.();
  attempt.load?.close();
  attempt.load = null;
}

async function requestDocument(resolveDoc, { page = 0, loading = '', requestedAt = Date.now() } = {}) {
  if (requestedAt < lastOpenIntentAt) return false;
  lastOpenIntentAt = requestedAt;
  // Allocate the attempt at the user's action, not after the lookup returns.
  // Cancel only an uncommitted load; S.pdf remains readable until replaced.
  const previous = pendingOpen;
  let cancel;
  const cancelled = new Promise(resolve => { cancel = () => resolve(null); });
  const resumePages = new Map(lastPageWrites);
  const attempt = pendingOpen = { cancelled, cancel, resumePages, load: null, closePassword: null };
  appEl.classList.remove('is-empty');
  openGeneration++;
  disposeOpen(previous);
  closeFloating();
  cancelAreaDraft();
  if (loading) showLoading(loading);
  else hideLoading();
  try {
    const doc = await Promise.race([resolveDoc(), cancelled]);
    if (!doc || pendingOpen !== attempt) return false;
    return await openDoc(doc, page, attempt);
  } catch (err) {
    if (pendingOpen !== attempt) return false;
    globalThis.__pdfReaderReport?.('error', `open PDF: ${err?.message || err}`, err?.stack);
    if (!/destroyed|cancel/i.test(String(err?.message))) toast(err?.message || String(err));
    return false;
  } finally {
    disposeOpen(attempt);
    if (pendingOpen === attempt) {
      pendingOpen = null;
      hideLoading();
      if (!S.doc) showEmpty();
    }
  }
}

async function openDoc(doc, page, attempt) {
  const sameEdition = S.doc && doc.id === S.doc.id && doc.fp === S.loadedFp;
  if (sameEdition && S.pdf && !S.rangeFailed) {
    if (page) goToPage(page, { recordHistory: true });
    return true;
  }
  const resumeFailedPage = sameEdition && S.rangeFailed ? S.page : 0;
  showLoading(T().opening(cleanTitle(doc.name)));
  let pdf, load, rejectRange;
  const rangeFailure = new Promise((_, reject) => { rejectRange = reject; });
  const onRangeFailure = err => {
    if (pdf && S.pdf === pdf) {
      S.rangeFailed = true;
      closeFloating();
      cancelAreaDraft();
      pdfViewer.setDocument(null);
      linkService.setDocument(null, null);
      load.close();
      if (!pendingOpen) hideLoading();
      globalThis.__pdfReaderReport?.('error', `read PDF: ${err.message}`, err.stack);
    } else if (pendingOpen === attempt) {
      rejectRange(err);
    }
  };
  const source = await Promise.race([pdfSource(doc, onRangeFailure).then(value => {
    if (pendingOpen !== attempt) {
      value.range?.abort();
      return null;
    }
    return value;
  }), attempt.cancelled]);
  if (!source) return false;
  if (pendingOpen !== attempt) {
    source.range?.abort();
    return false;
  }
  load = attempt.load = createPdfLoad(source);
  const { task } = load;
  task.onPassword = (update, reason) => {
    if (pendingOpen !== attempt) return;
    void askPassword(reason === pdfjsLib.PasswordResponses.INCORRECT_PASSWORD, attempt).then(pw => {
      if (pendingOpen !== attempt) return;
      if (pw === null) disposeOpen(attempt);
      else update(pw);
    });
  };
  pdf = await Promise.race([task.promise, attempt.cancelled, rangeFailure]).finally(() => {
    // PDF.js shares a page mapper with the visible viewer, even while a
    // different PDF is parsing. Retain the displayed book's mapping.
    if (S.pdf) setMappedPdfPages(S.pdf);
  });
  if (!pdf || pendingOpen !== attempt) return false;
  const saved = await Promise.race([window.__pdfReaderM1?.flushNotes?.(), attempt.cancelled, rangeFailure]);
  if (pendingOpen !== attempt || saved === false) return false;
  const old = S.pdf;
  const oldLoad = S.pdfLoad;
  const oldFailed = S.rangeFailed;
  // No old-document callbacks should remain available after changing S.doc.
  closeFloating();
  cancelAreaDraft();
  cancelNativeAnnots();
  offsetEditor = null;
  flushLastPage();
  S.loadToken++;
  const key = editionKey(doc.id, doc.fp);
  const localPosition = lastPageWrites.get(key) ?? attempt.resumePages.get(key);
  const [action, view] = localPosition?.intent || [0, ''];
  const [savedAction, savedView] = doc.last_page_intent || [0, ''];
  const resumePage = action > savedAction || (action === savedAction && view > savedView)
    ? localPosition.page : doc.last_page;
  attempt.load = null; // Ownership moves from the pending attempt to the viewer.
  const dz = loadDocZoom(doc.id);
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
    pdfLoad: load,
    doc,
    loadedFp: doc.fp,
    rangeFailed: false,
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
    tocUsesPageGroups: false,
    initialPage: clamp(page || resumeFailedPage || resumePage || 1, 1, pdf.numPages),
    resumeOnly: !page,
    backStack: [],
    forwardStack: [],
  });
  lastSelection = null;
  anchoring = new Set();
  S.unanchorable.clear();
  S.ocrPages = new Map();
  undoStack.length = 0;
  redoStack.length = 0;
  // Detaching an existing viewer resets that mapper. Restore the new page
  // count between detaching and attaching, before PDFViewer requests page 1.
  if (old && !oldFailed) pdfViewer.setDocument(null);
  setMappedPdfPages(pdf);
  pdfViewer.setDocument(pdf);
  linkService.setDocument(pdf, null);
  oldLoad?.close();
  hideEmpty();
  hideLoading();
  updateDocUI();
  container.focus({ preventScroll: true });
  // The new book is now visible. Remove old cards before waiting for notes,
  // even if the drawer is hidden or the request fails.
  $('drawer-body').replaceChildren();
  if (drawerOpen()) renderDrawer();
  window.__pdfReaderM1?.onDocOpened?.(S.doc);
  void refreshItems().catch(err => { if (S.pdf === pdf) toast(err.message); });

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
      window.__pdfReaderM1?.onDocMetaChanged?.();
      reportState();
    }
  }).catch(() => {});

  void loadPdfOutline(pdf);

  if (S.showNativeAnnots) loadNativeAnnots();
  reportState({ immediate: true });
  loadLibrary().catch(() => {});
  return true;
}

function openDocById(id, page = 0, requestedAt) {
  return requestDocument(async () => (await api('/api/open', { doc: id })).doc, { page, requestedAt });
}

function openPath(path, page = 0) {
  return requestDocument(async () => (await api('/api/open', { path })).doc, { page });
}

function pickAndOpen() {
  return requestDocument(async () => (await api('/api/pick')).doc);
}

let libraryRequest = 0;
let appliedLibraryRequest = 0;

async function loadLibrary(current) {
  const request = ++libraryRequest;
  const r = await api('/api/library');
  // A dismissed or failed menu refresh must not supersede a valid boot or document load.
  if (request < appliedLibraryRequest || (current && !current())) return;
  appliedLibraryRequest = request;
  S.library = r.docs || [];
  S.typora = Boolean(r.typora);
  if (r.version) S.version = String(r.version).replace(/^v/i, '');
  if (r.channel) S.channel = String(r.channel);
  $('btn-export').textContent = S.typora ? T().openTypora : T().openMd;
  $('mi-export').textContent = S.typora ? T().openTypora : T().openMd;
  $('mi-update').textContent = T().checkUpdates(S.version || '3.0.0');
}

let nativeAnnotsRequest = null;

function cancelNativeAnnots() {
  nativeAnnotsRequest?.abort();
  nativeAnnotsRequest = null;
}

function refreshNativeAnnotsView() {
  renderAllHighlights();
  updateCounts();
  if (drawerOpen()) renderDrawer();
}

async function loadNativeAnnots() {
  if (!S.showNativeAnnots || !S.doc || !S.pdf) return;
  cancelNativeAnnots();
  const request = nativeAnnotsRequest = new AbortController();
  const { pdf, loadedFp: fp } = S;
  try {
    const r = await api('/api/doc/native-annots', { doc: S.doc.id, fp }, { signal: request.signal });
    if (nativeAnnotsRequest !== request || !S.showNativeAnnots || S.pdf !== pdf || S.loadedFp !== fp) return;
    if (r.document_changed) {
      S.nativeAnnots = [];
      refreshNativeAnnotsView();
      toast(S.lang === 'zh' ? 'PDF 已换版。请重新打开文件后查看原生批注。' : 'This PDF changed. Reopen it to see its annotations.');
      return;
    }
    S.nativeAnnots = Array.isArray(r.items) ? r.items : [];
    refreshNativeAnnotsView();
  } catch {} finally {
    if (nativeAnnotsRequest === request) nativeAnnotsRequest = null;
  }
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

let offsetEditor = null;
let offsetWrite = 0;
let offsetRevision = 0;

function prepareOffset() {
  if (!S.doc || !S.pdf) return false;
  const phys = S.page || 1;
  offsetEditor = { pdf: S.pdf, page: phys };
  const curOffset = Number(S.doc.pdf_offset) || 0;
  const suggestedBook = Math.max(1, phys - curOffset);
  $('offset-prefix').textContent = `${T().offsetPrefix(phys)} `;
  $('offset-input').value = String(curOffset === 0 ? 1 : suggestedBook);
  $('offset-hint').textContent = curOffset === 0 ? T().offsetHintZero : T().offsetHintVal(curOffset);
  return true;
}

function mergeDocMetadata(doc, revision) {
  const changedWhileLoading = revision !== offsetRevision;
  return { ...S.doc, ...doc, ...(changedWhileLoading && { pdf_offset: S.doc.pdf_offset }) };
}

async function savePageOffset(off) {
  const editor = offsetEditor;
  if (!S.doc || editor?.pdf !== S.pdf) return;
  const { id: doc } = S.doc;
  const { loadedFp: fp, pdf } = S;
  const turn = ++offsetWrite;
  offsetRevision++;
  const current = () => S.pdf === pdf && S.doc?.id === doc && S.loadedFp === fp && turn === offsetWrite;
  try {
    const r = await api('/api/doc/meta', { doc, fp, pdf_offset: off });
    if (!current() || r.doc?.id !== doc || r.doc.fp !== fp) return;
    const appliedOffset = Number(r.doc.pdf_offset) || 0;
    offsetRevision++;
    S.doc = { ...S.doc, pdf_offset: appliedOffset };
    if (editor === offsetEditor && !$('offset-popover').classList.contains('hidden')) menus.close(true);
    updatePageUI();
    if (drawerOpen()) renderDrawer();
    window.__pdfReaderM1?.onDocMetaChanged?.();
    reportState({ immediate: true });
    toast(T().offsetSaved(appliedOffset));
  } catch (err) {
    if (current()) toast(err.message);
  }
}

$('offset-save').addEventListener('click', () => {
  const bookNum = parseInt($('offset-input').value, 10);
  if (!Number.isFinite(bookNum) || offsetEditor?.pdf !== S.pdf) return;
  void savePageOffset(offsetEditor.page - bookNum);
});
$('offset-reset').addEventListener('click', () => savePageOffset(0));
$('offset-input').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    $('offset-save').click();
  }
});

// ---------------------------------------------------------------------------
// Retire legacy live writeback; the new reader never creates or renews a grant.
// ---------------------------------------------------------------------------

const LEGACY_MODE_KEY = 'pdf-reader-annotation-mode';
let legacyModeRetired = false;
let legacyModeRequest = false;

function currentConversation() {
  return String(window.sidecar?.conversationId ?? params.get('conversationId') ?? '').trim();
}

async function retireLegacyAnnotationMode() {
  if (legacyModeRetired || legacyModeRequest) return;
  legacyModeRequest = true;
  // A missing browser marker is not evidence that the gateway has no grant.
  const status = $('legacy-annotation-status');
  status.hidden = false;
  try {
    const mode = await api('/api/annotation-mode', {});
    if (mode.enabled === true) {
      // Also tell an old tab on the same origin to stop its renewals.
      try { localStorage.setItem(LEGACY_MODE_KEY, 'revoking'); } catch {}
      const revoked = await api('/api/annotation-mode', { enabled: false });
      if (revoked.enabled !== false) return;
    } else if (mode.enabled !== false) {
      return;
    }
    legacyModeRetired = true;
    try { localStorage.removeItem(LEGACY_MODE_KEY); } catch {}
    status.hidden = true;
  } catch {
    // Leave the warning visible until the server confirms the safe state.
  } finally {
    legacyModeRequest = false;
  }
}

window.addEventListener('storage', event => {
  if (event.key === LEGACY_MODE_KEY && event.newValue && !legacyModeRequest) {
    legacyModeRetired = false;
    void retireLegacyAnnotationMode();
  }
});

// ---------------------------------------------------------------------------
// annotations: local state
// ---------------------------------------------------------------------------

async function refreshItems() {
  if (!S.doc) return;
  const { pdf, sig, loadedFp: fp } = S;
  const { id: doc } = S.doc;
  const revision = offsetRevision;
  const r = await api('/api/doc', { doc });
  if (S.pdf !== pdf || S.sig !== sig || S.doc?.id !== doc || r.doc?.id !== doc || r.doc.fp !== fp) return;
  S.items = r.items || [];
  S.itemsReady = true;
  S.sig = r.sig || '';
  S.doc = mergeDocMetadata(r.doc, revision);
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

function updateExportButton() {
  $('btn-export').classList.toggle('is-empty-notes', !S.items.length && !S.markdownPending);
}

function updateCounts() {
  updateExportButton();
  const total = S.items.length + (S.showNativeAnnots ? S.nativeAnnots.length : 0);
  const hasQa = S.items.some((x) => x.kind === 'qa');
  const hasNative = S.showNativeAnnots && S.nativeAnnots.length > 0;
  const hasArea = S.items.some((x) => x.kind === 'area');
  for (const c of COLORS) {
    const chip = document.querySelector(`#notes-filter .fchip[data-filter="${c}"]`);
    if (!chip) continue;
    const hasColor = S.items.some((x) => (x.kind === 'highlight' || x.kind === 'area') && x.color === c);
    chip.classList.toggle('hidden', !hasColor && S.filter !== c);
  }
  $('fchip-area').classList.toggle('hidden', !hasArea && S.filter !== 'area');
  $('fchip-qa').classList.toggle('hidden', !hasQa && S.filter !== 'qa');
  $('fchip-native').classList.toggle('hidden', !hasNative && S.filter !== 'native');
  $('tab-notes-count').textContent = total ? String(total) : '';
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
    const [x, y, w, height] = anchor.bbox ? displayedRect(anchor.bbox) : [0.04, 0.05, 0, 0];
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
    for (const r of it.rects.map(displayedRect)) {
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
    for (const r of it.rects.map(displayedRect)) {
      const box = el('div', cls);
      box.dataset.id = it.id;
      box.style.cssText = `left:${r[0] * 100}%;top:${r[1] * 100}%;width:${r[2] * 100}%;height:${r[3] * 100}%`;
      frag.append(box);
    }
    if (isEditableAnchor(it) && String(it.comment || '').trim()) {
      const last = displayedRect(it.rects[it.rects.length - 1]);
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
  for (const r of rects.map(displayedRect)) {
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

// Persistent boxes are normalized in the PDF's default view, including
// each page's own /Rotate entry. Only turn the temporary reader rotation
// here. Server extraction, crop tools and annotated export use the same
// default view and must not apply the reader turn a second time.
function quarterTurnRect(rect, rotation) {
  const [x, y, w, h] = rect;
  switch ((rotation + 360) % 360) {
    case 90: return [1 - y - h, x, h, w];
    case 180: return [1 - x - w, 1 - y - h, w, h];
    case 270: return [y, 1 - x - w, h, w];
    default: return rect;
  }
}
const displayedRect = rect => quarterTurnRect(rect, pdfViewer.pagesRotation || 0);
const documentRect = rect => quarterTurnRect(rect, -(pdfViewer.pagesRotation || 0));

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
      const w = x1 - x0, h = y1 - y0;
      if (w <= 0 || h <= 0 || Math.min(w, h) > 0.25) continue;
      rects.push(documentRect([x0, y0, w, h]));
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

function pageTextLayer(div, range = null) {
  if (!div) return null;
  const tl = div.querySelector(':scope > .textLayer');
  const ocr = div.querySelector(':scope > .pr-ocr-layer');
  const tlHasText = Boolean(tl && (tl.textContent || '').replace(/\s+/g, '').length > 0);
  const ocrHasText = Boolean(ocr && (ocr.textContent || '').replace(/\s+/g, '').length > 0);
  if (range) {
    if (ocrHasText && range.intersectsNode(ocr)) return ocr;
    if (tlHasText && range.intersectsNode(tl)) return tl;
    return null;
  }
  if (tlHasText) return tl;
  if (ocrHasText) return ocr;
  return null;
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
    const tl = pageTextLayer(div, range);
    if (!tl) continue;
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
  const tl = pageTextLayer(div);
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
      updateExportButton();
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
  updateExportButton();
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
  $('area-pill')?.classList.toggle('hidden', !S.areaMode);
  if (S.areaMode) {
    hideSelToolbar();
    closePopover(true);
  }
}

function setColor(c, { save = false } = {}) {
  if (!COLORS.includes(c)) return;
  S.color = c;
  for (const b of document.querySelectorAll('.palette .swatch')) b.classList.toggle('active', b.dataset.color === c);
  document.documentElement.style.setProperty('--pen-select', PEN_SELECT[c]);
  document.documentElement.style.setProperty('--pen-dot', SWATCH[c]);
  if (save) saveReaderPref('color', c);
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
$('area-pill-close')?.addEventListener('click', () => setAreaMode(false));
$('btn-page-note').addEventListener('click', openPageNote);
$('btn-knowledge')?.addEventListener('click', () => window.__pdfReaderM1?.openKnowledge?.());

for (const b of document.querySelectorAll('.palette .swatch')) {
  b.addEventListener('click', () => {
    setColor(b.dataset.color, { save: true });
    if (S.doc && !S.pen) setPen(true);
  });
}

// ---------------------------------------------------------------------------
// 1-Step Area Marquee Tool (A or Option/Alt + drag anywhere)
// ---------------------------------------------------------------------------

let areaDrag = null;
let areaDraft = null; // { page, bbox: [x,y,w,h], dataUrl, anchor }
let pendingAreaCrop = null;

function cancelAreaDraft() {
  areaDrag = null;
  pendingAreaCrop = null;
  areaDraft = null;
  $('crop-overlay').classList.add('hidden');
  $('crop-box').classList.add('hidden');
  $('crop-hint').classList.remove('hidden');
  const draftBox = $('area-draft-box');
  draftBox.classList.add('hidden');
  draftBox.classList.remove('is-loading');
  $('area-toolbar').classList.add('hidden');
}

const MAX_CROP_PNG_BYTES = Math.floor(11.5 * 1024 * 1024);

function encodeCanvasWithinLimit(canvas, maxBytes = MAX_CROP_PNG_BYTES) {
  let cur = canvas;
  let url = cur.toDataURL('image/png');
  let attempts = 0;
  while (Math.floor((url.length - url.indexOf(',') - 1) * 0.75) > maxBytes && attempts < 4) {
    const nextW = Math.max(2, Math.round(cur.width * 0.75));
    const nextH = Math.max(2, Math.round(cur.height * 0.75));
    const scaled = document.createElement('canvas');
    scaled.width = nextW;
    scaled.height = nextH;
    const sctx = scaled.getContext('2d');
    sctx.fillStyle = '#ffffff';
    sctx.fillRect(0, 0, nextW, nextH);
    sctx.drawImage(cur, 0, 0, nextW, nextH);
    cur = scaled;
    url = cur.toDataURL('image/png');
    attempts += 1;
  }
  return url;
}

/** High-res crop of a normalized bbox on one page; keep both render paths within the snapshot image limit. */
async function renderHighResCrop(pdf, pageNumber, pageDiv, bbox, viewRotation) {
  const [nx, ny, nw, nh] = bbox;
  try {
    const page = await pdf.getPage(pageNumber);
    const rotation = (page.rotate + viewRotation) % 360;
    const baseVp = page.getViewport({ scale: 1, rotation });
    const rawW = Math.max(1, baseVp.width * nw);
    const rawH = Math.max(1, baseVp.height * nh);
    const maxScaleForCap = 2200 / Math.max(rawW, rawH);
    const targetScale = Math.min(2.8, maxScaleForCap);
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
    return encodeCanvasWithinLimit(out);
  } catch {
    // Fallback: slice existing HiDPI rendered canvas
    const canvas = pageDiv.querySelector('.canvasWrapper canvas') || pageDiv.querySelector('canvas');
    if (!canvas || !canvas.width || !canvas.height) return '';
    const sx = nx * canvas.width;
    const sy = ny * canvas.height;
    const sw = Math.max(2, nw * canvas.width);
    const sh = Math.max(2, nh * canvas.height);
    const out = document.createElement('canvas');
    const scale = Math.min(1, 2200 / Math.max(sw, sh));
    out.width = Math.max(2, Math.round(sw * scale));
    out.height = Math.max(2, Math.round(sh * scale));
    const ctx = out.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, out.width, out.height);
    ctx.drawImage(canvas, sx, sy, sw, sh, 0, 0, out.width, out.height);
    return encodeCanvasWithinLimit(out);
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
  areaDrag = { x0: e.clientX, y0: e.clientY, x1: e.clientX, y1: e.clientY, sh,
    pdf: S.pdf, load: S.loadToken, rotation: pdfViewer.pagesRotation || 0 };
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

  const normalize = (value) => Math.round(clamp(value, 0, 1) * 10000) / 10000;
  const x = normalize((best.ix0 - best.pr.left) / best.pr.width);
  const y = normalize((best.iy0 - best.pr.top) / best.pr.height);
  const right = normalize((best.ix1 - best.pr.left) / best.pr.width);
  const bottom = normalize((best.iy1 - best.pr.top) / best.pr.height);
  const bbox = [x, y, right - x, bottom - y];
  if (bbox[2] <= 0 || bbox[3] <= 0 || S.pdf !== drag.pdf || S.loadToken !== drag.load) return;
  const shPre = viewerShell.getBoundingClientRect();
  const draftBox = $('area-draft-box');
  draftBox.style.cssText = `left:${best.ix0 - shPre.left}px;top:${best.iy0 - shPre.top}px;width:${best.ix1 - best.ix0}px;height:${best.iy1 - best.iy0}px`;
  draftBox.classList.add('is-loading');
  draftBox.classList.remove('hidden');
  pendingAreaCrop = drag;
  const dataUrl = await renderHighResCrop(drag.pdf, best.page, best.pageDiv, bbox, drag.rotation);
  // Resolving pdf.js work can take long enough for another gesture or book
  // to cancel this preview. Do not offer old pixels as the new selection.
  if (pendingAreaCrop !== drag || S.pdf !== drag.pdf || S.loadToken !== drag.load) return;
  pendingAreaCrop = null;
  draftBox.classList.remove('is-loading');
  if (!dataUrl) {
    draftBox.classList.add('hidden');
    toast(T().areaOutside);
    return;
  }

  const sh = viewerShell.getBoundingClientRect();
  draftBox.style.cssText = `left:${best.ix0 - sh.left}px;top:${best.iy0 - sh.top}px;width:${best.ix1 - best.ix0}px;height:${best.iy1 - best.iy0}px`;
  draftBox.classList.remove('hidden');

  const anchor = { x: (best.ix0 + best.ix1) / 2, top: best.iy0, bottom: best.iy1 };
  areaDraft = { page: best.page, bbox: quarterTurnRect(bbox, -drag.rotation), dataUrl, anchor };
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
  if (act === 'annotate' || act === 'tray') {
    const selection = { kind: 'area', page: draft.page, bbox: draft.bbox, image_data_url: draft.dataUrl };
    if (act === 'annotate' && !window.__pdfReaderM1?.openAnnotationQuestion(selection, e.target.closest('button'))) return;
    cancelAreaDraft();
    if (act === 'tray') {
      container.focus({ preventScroll: true });
      await window.__pdfReaderM1?.addToTray(selection);
    }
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
  const minTop = 8 + (node.id === 'sel-toolbar' ? $('capture-tray').offsetHeight : 0);
  if (y < minTop) y = anchor.bottom - st.top + 8;
  y = clamp(y, minTop, Math.max(minTop, st.height - h - 8));
  x = clamp(x, 6, Math.max(6, st.width - w - 6));
  node.style.left = `${x}px`;
  node.style.top = `${y}px`;
}

function selectionAnchor() {
  const sel = window.getSelection();
  if (!sel || sel.isCollapsed || !sel.rangeCount) return null;
  const box = viewerShell.getBoundingClientRect();
  const top = box.top + $('capture-tray').offsetHeight;
  const rects = [...sel.getRangeAt(0).getClientRects()].filter(r =>
    r.width > 1 && r.height > 1 && r.height < 140
    && r.bottom > top && r.top < box.bottom && r.right > box.left && r.left < box.right);
  if (!rects.length) return null;
  const left = Math.max(box.left, Math.min(...rects.map(r => r.left)));
  const right = Math.min(box.right, Math.max(...rects.map(r => r.right)));
  return { x: (left + right) / 2, top: Math.max(top, Math.min(...rects.map(r => r.top))),
    bottom: Math.min(box.bottom, Math.max(...rects.map(r => r.bottom))) };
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
  // A nearby hover preview must not intercept the new selection's actions.
  if (S.popId && !S.popPinned && !isPopoverEditing()) closePopover(false);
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
  const r = displayedRect(it.rects[0]);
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
    if (it.rects.map(displayedRect).some((r) => x >= r[0] - pad && x <= r[0] + r[2] + pad && y >= r[1] - pad && y <= r[1] + r[3] + pad)) {
      return true;
    }
    if (isEditableAnchor(it) && String(it.comment || '').trim()) {
      const last = displayedRect(it.rects[it.rects.length - 1]);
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
  for (const id of ['pop-annotate', 'pop-tray']) $(id).classList.toggle('hidden', !itemCanBecomeQuestion(it));
  for (const b of pop.querySelectorAll('.swatch')) b.classList.toggle('active', b.dataset.color === it.color);

  const badge = $('pop-badge');
  if (badge) {
    let badgeText = '';
    let badgeKind = '';
    let badgeIcon = '';
    if (it.kind === 'ai_note') { badgeText = T().aiNoteBadge; badgeKind = 'ai'; badgeIcon = 'ai'; }
    else if (isQa) { badgeText = T().qaBadge; badgeKind = 'ai'; badgeIcon = 'qa'; }
    else if (isNative) { badgeText = T().nativeBadge; badgeKind = 'native'; }
    else if (it.author === 'agent') { badgeText = T().agentBadge; badgeKind = 'ai'; badgeIcon = 'ai'; }
    setIconLabel(badge, badgeIcon, badgeText);
    badge.dataset.kind = badgeKind;
    badge.classList.toggle('hidden', !badgeText);
  }

  const bodyText = isQa ? String(it.answer || it.question || '') : String(it.comment || '');
  const isRich = it.kind === 'ai_note' || isQa || it.author === 'agent'
    || bodyText.length > 140 || /```|~~~|\$\$|\\\[|\|[^|\n]+\|/.test(bodyText);
  pop.classList.toggle('is-rich', isRich);
  pop.classList.toggle('is-hover', !S.popPinned);

  const a = anchor || itemAnchor(it);
  if (!a) return closePopover(false);
  const img = $('pop-img');
  const captureSeq = ++popoverCaptureSeq;
  if ((isAreaAnchor(it) || isQa || it.kind === 'ai_note') && it.image) {
    img.onload = () => {
      if (popoverCaptureSeq === captureSeq && S.popId === it.id && !pop.classList.contains('hidden')) {
        placeFloating(pop, a);
      }
    };
    img.removeAttribute('src');
    img.classList.remove('hidden');
    loadCaptureThumb(img, it.image, { isCurrent: () => popoverCaptureSeq === captureSeq && S.popId === it.id });
  } else {
    img.onload = null;
    img.classList.add('hidden');
    img.removeAttribute('src');
  }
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
for (const [id, annotate] of [['pop-annotate', true], ['pop-tray', false]]) {
  $(id).addEventListener('click', async () => {
    const it = itemById(S.popId) || S.popItem;
    closePopover(true);
    await useItemForQuestion(it, annotate, $(id));
  });
}
async function copyItemContent(it) {
  if (!it) return;
  if (it.kind === 'ai_note') {
    const txt = it.comment || it.quote || '';
    if (txt) return copyText(txt);
  }
  if (it.kind === 'qa') {
    const txt = it.answer || it.question || '';
    if (txt) return copyText(txt);
  }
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
  const fallback = it.quote || it.comment || it.question || '';
  if (fallback) copyText(fallback);
  else if (it.image) toast(T().copyImgFail);
}

$('pop-copy').addEventListener('click', () => copyItemContent(itemById(S.popId) || S.popItem));
$('pop-delete').addEventListener('click', () => {
  const id = S.popId;
  closePopover(false);
  if (id) deleteItems([id]);
});

function questionBbox(rect) {
  if (!rect) return null;
  const [x, y, w, h] = rect;
  const width = Math.min(w, 1 - x);
  const height = Math.min(h, 1 - y);
  return width > 0 && height > 0 ? [x, y, width, height] : null;
}

function unionRects(rects) {
  if (!Array.isArray(rects) || !rects.length) return null;
  if (rects.length === 1) return questionBbox(rects[0]);
  let x0 = 1;
  let y0 = 1;
  let x1 = 0;
  let y1 = 0;
  for (const r of rects) {
    if (!Array.isArray(r) || r.length !== 4) continue;
    x0 = Math.min(x0, clamp(r[0], 0, 1));
    y0 = Math.min(y0, clamp(r[1], 0, 1));
    x1 = Math.max(x1, clamp(r[0] + r[2], 0, 1));
    y1 = Math.max(y1, clamp(r[1] + r[3], 0, 1));
  }
  const rx = Math.round(x0 * 10000) / 10000;
  const ry = Math.round(y0 * 10000) / 10000;
  const rw = Math.round((x1 - x0) * 10000) / 10000;
  const rh = Math.round((y1 - y0) * 10000) / 10000;
  return questionBbox([rx, ry, rw, rh]);
}

function itemCanBecomeQuestion(it) {
  return Boolean(it && isEditableAnchor(it) && (it.quote?.trim() || (it.image && unionRects(it.rects))));
}

async function useItemForQuestion(it, annotate, origin) {
  if (!itemCanBecomeQuestion(it) || !S.doc) return;
  const load = S.loadToken;
  const view = S.pdf;
  const bbox = unionRects(it.rects);
  let selection;
  if (it.image && bbox) {
    try {
      const bytes = await apiBytes('/api/capture', { image: it.image });
      const imageDataUrl = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = reject;
        reader.readAsDataURL(new Blob([bytes], { type: 'image/png' }));
      });
      selection = { kind: 'area', page: it.page, bbox, image_data_url: imageDataUrl };
    } catch {
      if (S.loadToken === load && S.pdf === view) toast(T().captureUnavailable);
      return;
    }
  } else {
    selection = { kind: 'selection', page: it.page, quote: it.quote.slice(0, 4000), ...(bbox ? { bbox } : {}) };
  }
  if (S.loadToken !== load || S.pdf !== view) return;
  if (annotate) window.__pdfReaderM1?.openAnnotationQuestion(selection, origin);
  else await window.__pdfReaderM1?.addToTray(selection);
}

function textQuestionSelection(part) {
  const bbox = unionRects(part.rects);
  return { kind: 'selection', page: part.page, quote: part.quote.slice(0, 4000), ...(bbox ? { bbox } : {}) };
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
  if (act === 'chat') {
    // Selection stays untouched until the reader can open a pane. The copy
    // of these coordinates follows the PDF even when PDF.js re-renders text.
    const sel = window.getSelection();
    const range = sel?.rangeCount ? sel.getRangeAt(0) : null;
    const selection = {
      parts: parts.map(({ page, quote, rects }) => ({ page, quote, rects })),
      range: range?.cloneRange(),
    };
    if (await window.__pdfReaderM1?.openReaderChat?.(selection)) {
      // Keep a newer selection made while the optional module was loading.
      if (sel?.rangeCount && sel.getRangeAt(0) === range) sel.removeAllRanges();
      hideSelToolbar();
    }
    return;
  }
  if (act === 'copy') {
    copyText(q.quote);
    window.getSelection()?.removeAllRanges();
    hideSelToolbar();
    return;
  }
  if (act === 'annotate' || act === 'tray') {
    if (act === 'annotate') {
      if (parts.length !== 1) return toast(T().askCrossPage);
      if (!window.__pdfReaderM1?.openAnnotationQuestion(textQuestionSelection(q), e.target.closest('button'))) return;
    }
    window.getSelection()?.removeAllRanges();
    hideSelToolbar();
    if (act === 'tray') {
      const load = S.loadToken;
      container.focus({ preventScroll: true });
      for (const part of parts) {
        if (S.loadToken !== load || !await window.__pdfReaderM1?.addToTray(textQuestionSelection(part))) break;
      }
    }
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

// notes split toggle
function openPageNote() {
  if (!S.doc) return toast(T().openFirst);
  if (!window.__pdfReaderM1?.openNotesSplit) return;
  closeFloating();
  showBar();
  if (stage.classList.contains('notes-yield')) {
    $('reader-chat-collapse').click();
    stage.classList.remove('notes-yield');
    $('notes-split').querySelector('.ns-tab.active').focus({ preventScroll: true });
    return;
  }
  if (window.__pdfReaderM1.isNotesSplitOpen?.()) {
    window.__pdfReaderM1.closeNotesSplit();
    return;
  }
  window.__pdfReaderM1.openNotesSplit('page');
}

$('drawer-add-note').addEventListener('click', openPageNote);

// menus
function libraryButton(d) {
  const b = el('button', `menu-item${S.doc?.id === d.id ? ' current' : ''}${d.missing ? ' missing' : ''}`);
  b.type = 'button';
  b.title = d.path;
  const c = d.counts || {};
  const n = (c.highlights || 0) + (c.areas || 0) + (c.notes || 0) + (c.questions || 0);
  const meta = [
    d.pages ? (S.lang === 'zh' ? `第 ${d.last_page || 1}/${d.pages} 页` : `p. ${d.last_page || 1}/${d.pages}`) : '',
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

const menus = window.__pdfReaderM1.createReaderMenus({
  beforeOpen: closePageOverlays,
  prepareOffset,
  library: () => S.library,
  libraryButton,
  noRecent: () => T().noRecent,
  refreshLibrary: loadLibrary,
});

function closePageOverlays() {
  hideSelToolbar();
  closePopover(true);
  hideLinkPeek();
}

function closeFloating() {
  closePageOverlays();
  menus.close();
}

const readerSettings = $('reader-settings');

function syncReaderSettings() {
  $('settings-lang').value = S.lang;
  $('settings-night').checked = S.night;
  $('settings-autohide').checked = S.autoHideBar;
  $('settings-native').checked = S.showNativeAnnots;
  $('settings-previews').checked = S.linkPreviews;
  $('settings-map').checked = S.knowledgeEnabled;
  const mapBusy = Boolean(window.__pdfReaderM1?.knowledgeInUse?.());
  $('settings-map').disabled = mapBusy;
  $('settings-map-help').textContent = mapBusy ? T().settingsMapBusy : T().settingsLabels['settings-map-help'];
  $('btn-knowledge').hidden = $('mi-initialize').hidden = !S.knowledgeEnabled;
  $('mi-tip').textContent = T().menuTip(S.knowledgeEnabled);
}

$('btn-settings').addEventListener('click', () => {
  if (document.querySelector('dialog:modal, .modal:not(.hidden)')) return;
  window.__pdfReaderM1?.cancelKnowledgeOpen?.();
  // Do not commit/close annotation editors or discard an unsaved area draft
  // when opening a settings sheet. Existing task and note controllers stay on.
  menus.close();
  showBar();
  hideLinkPeek();
  syncReaderSettings();
  // Some browsers don't focus buttons on pointer activation. Give the
  // native dialog a consistent return target before it takes focus.
  $('btn-settings').focus({ preventScroll: true });
  readerSettings.showModal();
  $('settings-title').focus({ preventScroll: true });
});

readerSettings.querySelector('form').addEventListener('submit', async event => {
  event.preventDefault();
  const done = $('settings-done');
  if (done.disabled) return;
  done.disabled = true;
  readerSettings.querySelector('.reader-settings-content').inert = true;
  try {
    await Promise.all(preferenceWrites.values());
    if (readerSettings.open) readerSettings.close('done');
  } finally {
    readerSettings.querySelector('.reader-settings-content').inert = false;
    done.disabled = false;
  }
});

readerSettings.addEventListener('close', () => {
  // Native focus restoration is synchronous, but this event arrives later.
  const active = document.activeElement;
  if (active && active !== document.body && !readerSettings.contains(active)) return;
  if (!document.querySelector('dialog:modal')) $('btn-settings').focus({ preventScroll: true });
});

const READER_SETTING_FIELDS = {
  'settings-lang': 'lang',
  'settings-night': 'night',
  'settings-autohide': 'autoHideBar',
  'settings-previews': 'linkPreviews',
  'settings-native': 'showNativeAnnots',
  'settings-map': 'knowledgeEnabled',
};

function applyReaderSetting(key, value) {
  if (S[key] === value) return;
  S[key] = value;
  switch (key) {
    case 'lang':
      applyI18n();
      return;
    case 'night':
      document.body.classList.toggle('night-pages', S.night);
      break;
    case 'autoHideBar':
      showBar();
      break;
    case 'linkPreviews':
      if (!S.linkPreviews) releaseLinkPreview();
      break;
    case 'showNativeAnnots':
      if (S.showNativeAnnots) void loadNativeAnnots();
      else {
        cancelNativeAnnots();
        S.nativeAnnots = [];
        if (S.filter === 'native') S.filter = 'all';
        if (S.popItem?.source === 'pdf_native') closePopover(false);
        refreshNativeAnnotsView();
      }
      break;
    case 'knowledgeEnabled':
      // Stop a pending open, but don't dismiss a map being edited in another tab.
      if (!S.knowledgeEnabled) window.__pdfReaderM1?.cancelKnowledgeOpen?.();
      break;
  }
  syncReaderSettings();
}

readerSettings.addEventListener('change', ({ target }) => {
  const key = READER_SETTING_FIELDS[target.id];
  if (!key) return;
  if (key === 'knowledgeEnabled' && window.__pdfReaderM1?.knowledgeInUse?.()) return syncReaderSettings();
  const value = key === 'lang' ? target.value : target.checked;
  if (!validReaderPref(key, value)) return;
  saveReaderPref(key, value);
  applyReaderSetting(key, value);
});

window.addEventListener('storage', event => {
  if (!event.key?.startsWith(READER_PREF_PREFIX)) return;
  try { if (event.storageArea !== localStorage) return; }
  catch { return; }
  const key = event.key.startsWith(READER_PREF_IMPORT)
    ? event.key.slice(READER_PREF_IMPORT.length)
    : event.key.slice(READER_PREF_PREFIX.length);
  if (!Object.prototype.hasOwnProperty.call(READER_DEFAULTS, key)) return;
  // Read the current scoped value, not an older queued storage event.
  const value = readReaderPref(key, legacyReaderPrefs());
  if (key === 'color') setColor(value);
  else if (key === 'defaultZoom') S.defaultZoom = value;
  else applyReaderSetting(key, value);
});

$('btn-pick').addEventListener('click', pickAndOpen);
$('btn-empty-open').addEventListener('click', pickAndOpen);
$('btn-open-notes-root').addEventListener('click', () => {
  closeFloating();
  api('/api/reveal', { what: 'notes-root' }).catch((err) => toast(err.message));
});

$('more-menu').addEventListener('click', async (e) => {
  const act = e.target.closest('[data-act]')?.dataset.act;
  if (!act) return;
  if (act === 'jump-back' || act === 'jump-forward') {
    menus.close(true);
    if (act === 'jump-back') navBack();
    else navForward();
    return;
  }
  closeFloating();
  if (act === 'initialize') {
    if (S.knowledgeEnabled) return window.__pdfReaderM1.openKnowledge(true);
    return;
  }
  if (act === 'rotate') return rotatePages();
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
  if (t.closest?.('#reader-settings, #btn-settings')) return;
  if (!t.closest?.('#hl-popover') && !$('hl-popover').classList.contains('hidden') && !t.closest?.('.pdfViewer')) closePopover(true);
  if (!t.closest?.('#sel-toolbar') && t.closest?.('.pdfViewer')) hideSelToolbar();
  if ((areaDraft || pendingAreaCrop) && !t.closest?.('#area-toolbar')) cancelAreaDraft();
}, true);

// pointer interaction with the pages
let selectionDragging = false;
container.addEventListener('pointerdown', e => { selectionDragging = e.pointerType !== 'touch' && e.button === 0; });
for (const event of ['pointerup', 'pointercancel']) {
  window.addEventListener(event, () => { selectionDragging = false; }, true);
}
// Prevent the selection toolbar from blurring a native touch selection before
// the button can capture it. Click still explicitly opens the composer.
$('sel-chat').addEventListener('pointerdown', e => e.preventDefault());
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
  const hits = findPageHits(e, { includeNative: true });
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
    const target = hits[hits.length - 1];
    if (target.source === 'pdf_native') {
      openPopover(target, {
        anchor: { x: e.clientX, top: e.clientY - 6, bottom: e.clientY + 6 },
        pinned: true,
      });
    } else {
      openDrawer('notes', target.id);
    }
  }
});

let selReportTimer = 0;
document.addEventListener('selectionchange', () => {
  clearTimeout(selReportTimer);
  selReportTimer = setTimeout(() => {
    const sel = window.getSelection();
    if ((!sel || sel.isCollapsed) && !lastFollowupItem) hideSelToolbar();
    // Native touch selection handles and keyboard selection may create or
    // extend a range without a pointer-up on the viewer.
    else if (!$('sel-chat').hidden && !selectionDragging && !S.areaMode && !S.pen
        && !lastFollowupItem && !document.activeElement?.closest('#reader-chat')
        && selectionInViewer() && !document.querySelector('dialog:modal')) showSelToolbar();
    reportState();
  }, 250);
});

// ---------------------------------------------------------------------------
// drawer: Contents (TOC) & Notes (highlights, areas, page notes, legacy Q&A, native PDF)
// ---------------------------------------------------------------------------

let drawerOpenedByKeyboard = false;

function drawerOpen() {
  return !$('drawer').classList.contains('hidden');
}

function setDrawerOpen(open) {
  if (drawerOpen() === open) return;
  $('drawer').classList.toggle('hidden', !open);
  $('btn-drawer').classList.toggle('active', open);
  $('btn-drawer').setAttribute('aria-expanded', String(open));
  window.__pdfReaderM1?.relayoutSidebars?.();
  // Closing and reopening within one frame can leave ResizeObserver with the same width.
  syncSidebarChat();
}

function openDrawer(tab = S.drawerTab, focusId = null) {
  showBar();
  window.__pdfReaderM1?.closeNotesSplit?.();
  if ((stage.clientWidth || 0) < 920 && window.__pdfReaderM1?.isKnowledgeOpen?.()) {
    window.__pdfReaderM1.closeKnowledge();
  }
  S.drawerTab = tab;
  setDrawerOpen(true);
  renderDrawer(focusId);
}

function closeDrawer() {
  drawerOpenedByKeyboard = false;
  setDrawerOpen(false);
}

$('btn-drawer').addEventListener('click', event => {
  if (drawerOpen()) return dismissDrawer(event);
  drawerOpenedByKeyboard = event.detail === 0;
  openDrawer();
  if (drawerOpenedByKeyboard) $('drawer').querySelector('.tab.active')?.focus({ preventScroll: true });
});
function dismissDrawer(event) {
  const target = drawerOpenedByKeyboard && !event?.detail ? $('btn-drawer') : container;
  closeDrawer();
  target.focus({ preventScroll: true });
}
$('drawer-close').addEventListener('click', dismissDrawer);

// Changing the editor scope can require a save. Leave activation to the
// button's native Enter/Space click there, unlike the immediate drawer tabs.
function bindPanelTabs(list, automatic) {
  const tabs = [...list.querySelectorAll('[role=tab]')];
  list.addEventListener('keydown', e => {
    if (e.isComposing || e.keyCode === 229 || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
    const index = tabs.indexOf(e.target);
    if (index < 0) return;
    let next;
    if (e.key === 'Home') next = tabs[0];
    else if (e.key === 'End') next = tabs.at(-1);
    else if (e.key === 'ArrowLeft') next = tabs.at(index - 1);
    else if (e.key === 'ArrowRight') next = tabs[(index + 1) % tabs.length];
    else return;
    e.preventDefault();
    if (next === e.target) return;
    e.target.tabIndex = -1;
    next.tabIndex = 0;
    next.focus({ preventScroll: true });
    if (automatic) next.click();
  });
  list.addEventListener('focusout', e => {
    if (list.contains(e.relatedTarget)) return;
    for (const tab of tabs) tab.tabIndex = tab.getAttribute('aria-selected') === 'true' ? 0 : -1;
  });
}
bindPanelTabs($('drawer-tabs'), true);
bindPanelTabs($('ns-tabs'), false);

for (const t of document.querySelectorAll('#drawer .tab')) {
  t.addEventListener('click', () => openDrawer(t.dataset.tab));
}
for (const c of document.querySelectorAll('#notes-filter .fchip[data-filter]')) {
  c.addEventListener('click', () => {
    S.filter = c.dataset.filter;
    updateCounts();
    renderDrawer();
  });
}

function goToItem(it) {
  const pdf = S.pdf;
  if (!pdf || !it) return;
  pushNavHistory();
  goToPage(it.page);
  requestAnimationFrame(() => {
    if (S.pdf !== pdf) return;
    const div = pageView(it.page)?.div;
    if (div && it.rects?.length) {
      const top = div.offsetTop + Math.min(...it.rects.map(r => displayedRect(r)[1])) * div.clientHeight;
      container.scrollTop = Math.max(0, top - container.clientHeight * 0.3);
    }
    S.activeId = it.id;
    renderPageHighlights(it.page);
    flashItem(it.id);
    setTimeout(() => {
      if (S.pdf === pdf && S.activeId === it.id && S.popId !== it.id) {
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

function renderCommentInto(node, src) {
  if (!node) return;
  if (window.__pdfReaderM1?.renderMdMathInto) {
    window.__pdfReaderM1.renderMdMathInto(node, src);
  } else {
    node.textContent = String(src ?? '');
  }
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
  const pdf = S.pdf;
  const currentItem = () => {
    if (S.pdf !== pdf || !card.isConnected) return null;
    const live = isNative ? S.nativeAnnots.find(item => item.id === it.id) : itemById(it.id);
    return live && live.edit_version === it.edit_version ? live : null;
  };
  const jump = () => goToItem(currentItem());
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
      shot.addEventListener('click', jump);
      loadCaptureThumb(shot, it.image);
      card.append(shot);
    }
    if (it.quote) {
      const q = el('div', 'card-quote c-blue muted', it.quote);
      q.addEventListener('click', jump);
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
      shot.addEventListener('click', jump);
      loadCaptureThumb(shot, it.image);
      card.append(shot);
    }
  } else {
    if (it.kind === 'ai_note' && it.image) {
      const shot = el('img', 'qa-shot');
      shot.alt = 'AI capture';
      shot.addEventListener('click', jump);
      loadCaptureThumb(shot, it.image);
      card.append(shot);
    }
    if (it.kind === 'highlight' || (it.kind === 'ai_note' && it.quote)) {
      const q = el('div', `card-quote c-${COLORS.includes(it.color) ? it.color : 'yellow'}`, it.quote || '(Highlight)');
      q.addEventListener('click', jump);
      card.append(q);
      if (it.kind === 'highlight' && !isNative && !it.rects?.length && S.unanchorable.has(it.id)) card.append(el('div', 'warn', T().unanchorable));
    }
  }
  if (it.kind !== 'qa' && (!isNative || it.comment)) {
    const cm = el('div', 'card-comment');
    if (isNative) {
      cm.classList.add('md', 'readonly');
      renderCommentInto(cm, it.comment);
    } else {
      mountComment(cm, it);
      const preview = cm.querySelector('.m1-md-preview');
      if (it.kind === 'ai_note' && String(it.comment || '').length > 520 && preview && !commentDrafts.has(commentKey(it))) {
        preview.classList.add('collapsed');
        const toggle = actionBtn(T().showMore, () => {
          const isCollapsed = preview.classList.toggle('collapsed');
          toggle.textContent = isCollapsed ? T().showMore : T().showLess;
        });
        toggle.classList.add('card-expand-btn');
        cm.querySelector('.m1-edit')?.addEventListener('click', () => toggle.remove(), { once: true });
        cm.append(toggle);
      }
    }
    card.append(cm);
  }

  const actions = el('div', 'card-actions');
  actions.append(actionBtn(T().jump, jump));
  if (itemCanBecomeQuestion(it)) {
    const ask = actionBtn(T().annotateBtn, () => useItemForQuestion(currentItem(), true, ask), T().annotateTitle, 'ask');
    ask.classList.add('strong');
    const add = actionBtn(T().addTrayBtn, () => useItemForQuestion(currentItem(), false, add), T().addTrayTitle);
    actions.append(ask, add);
  }
  if (it.kind === 'qa' && it.answer) actions.append(actionBtn(T().copyAns, () => { const live = currentItem(); if (live) copyText(live.answer); }));
  else if (it.quote || it.comment || it.question || (isAreaAnchor(it) && it.image)) {
    actions.append(actionBtn(T().copy, () => copyItemContent(currentItem())));
  }
  if (!isNative) actions.append(actionBtn(T().del, () => {
    const live = currentItem();
    if (live) deleteItems([live.id], live.edit_version);
  }));
  card.append(actions);
  return card;
}

function markCurrentPageGroup() {
  for (const b of $('drawer-body').querySelectorAll('.toc-range')) {
    if (+b.dataset.first <= S.page && S.page <= +b.dataset.last) b.setAttribute('aria-current', 'location');
    else b.removeAttribute('aria-current');
  }
}

async function hasLocalTocDestination(pdf, items, level = 0) {
  if (!Array.isArray(items)) return false;
  for (const item of items) {
    if (pdf !== S.pdf) return false;
    // A named destination may have been removed while a bookmark still
    // refers to it. Explicit destinations can also refer to missing pages.
    // Stop after the first navigable bookmark rather than resolving every row.
    if (item?.dest && await resolveDestTarget(item.dest).catch(() => null)) return true;
    if (level < 4 && item?.items?.length && await hasLocalTocDestination(pdf, item.items, level + 1)) return true;
  }
  return false;
}

function externalTocItems(items, level = 0, external = []) {
  if (!Array.isArray(items)) return external;
  for (const item of items) {
    // PDF.js has already resolved the URL. Retain working external links
    // alongside the physical PDF ranges without displaying dead headings.
    if (item?.url) external.push({ title: item.title, url: item.url });
    if (level < 4 && item?.items?.length) externalTocItems(item.items, level + 1, external);
  }
  return external;
}

async function loadPdfOutline(pdf) {
  const items = await pdf.getOutline().catch(() => []);
  if (pdf !== S.pdf) return;
  const usable = await hasLocalTocDestination(pdf, items);
  if (pdf !== S.pdf) return;
  S.tocUsesPageGroups = !usable;
  S.outline = usable ? items : externalTocItems(items);
  if (drawerOpen() && S.drawerTab === 'toc') renderDrawer();
}

function renderToc(body) {
  if (S.outline === null) {
    body.append(el('div', 'drawer-empty', T().tocLoading));
    return;
  }
  if (S.tocUsesPageGroups) {
    const pdf = S.pdf;
    body.append(el('p', 'toc-fallback-note', T().tocEmpty));
    for (const { first, last, label } of window.__pdfReaderM1.pdfPageGroups(S.pages)) {
      const b = el('button', 'toc-item toc-range', label);
      b.type = 'button';
      b.dataset.first = first;
      b.dataset.last = last;
      b.addEventListener('click', event => {
        if (pdf !== S.pdf) return;
        goToPage(first, { recordHistory: true });
        if (stage.clientWidth < 440) dismissDrawer(event);
      });
      body.append(b);
    }
    markCurrentPageGroup();
  }
  const walk = (items, level) => {
    for (const item of items) {
      const b = el('button', `toc-item lv${Math.min(level, 2)}`, item.title || '(Untitled)');
      b.type = 'button';
      b.style.paddingLeft = `${6 + level * 14}px`;
      b.title = item.title || '';
      b.addEventListener('click', event => {
        if (item.dest) linkService.goToDestination(item.dest);
        else if (item.url) window.open(item.url, '_blank', 'noreferrer');
        // Keep docked drawer open except on ultra-narrow panes
        if (stage.clientWidth < 440) dismissDrawer(event);
      });
      body.append(b);
      if (item.items?.length && level < 4) walk(item.items, level + 1);
    }
  };
  walk(S.outline, 0);
}

function renderDrawer(focusId = null) {
  if (!drawerOpen()) return;
  for (const t of document.querySelectorAll('#drawer .tab')) {
    const selected = t.dataset.tab === S.drawerTab;
    t.classList.toggle('active', selected);
    t.setAttribute('aria-selected', String(selected));
    t.tabIndex = selected ? 0 : -1;
  }
  $('notes-filter').classList.toggle('hidden', S.drawerTab !== 'notes');
  for (const c of document.querySelectorAll('#notes-filter .fchip[data-filter]')) c.classList.toggle('active', c.dataset.filter === S.filter);
  const body = $('drawer-body');
  body.setAttribute('aria-labelledby', `tab-${S.drawerTab}`);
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
      const pending = Boolean(r.markdown_pending || S.markdownPending);
      toast(
        pending
          ? (r.typora ? T().exportTyporaPending : T().exportDefaultPending)
          : (r.typora ? T().exportTyporaOk : T().exportDefaultOk),
        pending ? 4600 : 2600,
      );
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

let findReturnFocus = container;
function openFind(returnFocus = container) {
  if (!S.pdf) return;
  findReturnFocus = returnFocus;
  showBar();
  $('findbar').classList.remove('hidden');
  const i = $('find-input');
  i.focus({ preventScroll: true });
  i.select();
}

function closeFind(target = findReturnFocus) {
  $('findbar').classList.add('hidden');
  $('find-count').textContent = '';
  eventBus.dispatch('findbarclose', { source: window });
  target.focus({ preventScroll: true });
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

$('btn-find').addEventListener('click', event => {
  if ($('findbar').classList.contains('hidden')) openFind(event.currentTarget);
  else closeFind();
});
$('find-input').addEventListener('input', debounce(() => dispatchFind(''), 220));
$('find-input').addEventListener('keydown', (e) => {
  if (e.isComposing || e.keyCode === 229) return;
  if (e.key === 'Enter') {
    e.preventDefault();
    dispatchFind('again', e.shiftKey);
  } else if (e.key === 'Escape') {
    e.preventDefault();
    e.stopPropagation();
    closeFind();
  }
});
$('find-prev').addEventListener('click', () => dispatchFind('again', true));
$('find-next').addEventListener('click', () => dispatchFind('again', false));
$('find-close').addEventListener('click', event => closeFind(event.detail ? container : findReturnFocus));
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
      currentVersion: S.version || '3.0.0',
      releaseUrl: 'https://github.com/Aludel/antigravity-pdf-reader/releases',
      error: err?.message || 'Network error',
    });
    return;
  }
  if (!data || !data.ok) {
    showUpdateModal({
      ok: false,
      currentVersion: data?.currentVersion || S.version || '3.0.0',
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
    toast(T().upToDate(data.currentVersion || S.version || '3.0.0'), 3000);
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
  if (!$('tray-preview-modal').classList.contains('hidden')) {
    $('tray-preview-modal').classList.add('hidden');
    return true;
  }
  if (!$('ai-recovery-modal').classList.contains('hidden')) {
    $('ai-recovery-modal').classList.add('hidden');
    return true;
  }
  if (!$('modal').classList.contains('hidden')) return false;
  if (areaDrag || areaDraft || pendingAreaCrop) {
    cancelAreaDraft();
    return true;
  }
  if (menus.close(true)) return true;
  if (!$('hl-popover').classList.contains('hidden')) {
    closePopover(true);
    return true;
  }
  if (!$('sel-toolbar').classList.contains('hidden')) {
    hideSelToolbar();
    window.getSelection()?.removeAllRanges();
    return true;
  }
  if (!$('findbar').classList.contains('hidden')) {
    closeFind();
    return true;
  }
  if (stage.classList.contains('notes-yield')) {
    $('reader-chat-collapse').click();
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
    dismissDrawer();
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
    dismissDrawer();
    return true;
  }
  return false;
}

window.addEventListener('keydown', (e) => {
  if (e.isComposing || e.keyCode === 229 || e.target?.closest?.('#reader-chat, #reader-chat-open')) return;
  const key = (e.key || '').toLowerCase();
  const mod = e.metaKey || e.ctrlKey;
  const inField = Boolean(e.target?.closest?.('input, select, textarea, [contenteditable]'));
  const stop = () => {
    e.preventDefault();
    e.stopPropagation();
  };
  const openModals = [...document.querySelectorAll('dialog[open]')].filter((d) => d.matches(':modal'));
  const otherModal = openModals.some((d) => d.id !== 'knowledge-map');
  const inKnowledge = Boolean(e.target?.closest?.('#knowledge-map, #kg-resizer'));
  // Menu key events reach this capture listener before the local handlers.
  if (((!mod && !e.altKey) || e.key === 'Escape') && e.target?.closest?.('#library-menu, #more-menu')) return;
  if (e.key === 'Escape' && e.target?.closest?.('#offset-popover')) return;
  if (e.key === 'Escape' && !otherModal) {
    if (inKnowledge && e.target?.tagName === 'SELECT' && CSS.supports('selector(:open)') && e.target.matches(':open')) return;
    if (window.__pdfReaderM1?.cancelKnowledgeInteraction?.()) {
      stop();
      return;
    }
  }
  if (!otherModal && !inField && !mod && !e.altKey && key === 'k' && window.__pdfReaderM1?.isKnowledgeOpen?.()) {
    stop();
    if (!window.__pdfReaderM1.cancelKnowledgeInteraction?.()) window.__pdfReaderM1.closeKnowledge();
    return;
  }
  if (!otherModal && inKnowledge && mod && !e.altKey && !e.shiftKey && key === 'f'
      && window.__pdfReaderM1?.focusKnowledgeSearch?.()) {
    stop();
    return;
  }
  if (openModals.length) return;
  if (e.key === 'Escape') {
    if (e.target?.closest?.('.m1-dual-textarea, #ns-merge, #prompt-copy')) return;
    if (closeTopmost()) stop();
    return;
  }
  if (inKnowledge) return;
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
  if (inField || mod || e.altKey || e.shiftKey || !S.pdf) return;
  // Window capture runs before the tabs' and separator's own key handlers.
  if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight')
      && e.target.closest?.('#drawer-tabs, #ns-tabs, #split-resizer')) return;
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
  } else if (key === 'k' && S.knowledgeEnabled) {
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
    if (!f) return toast(T().onlyPdfSupported);
    if (f.size > 300 * 1024 * 1024) return toast(T().fileTooLarge);
    await requestDocument(() => importDroppedPdf(f), { loading: T().importing(f.name) });
  } catch (err) {
    hideLoading();
    toast(err.message);
  }
});

// ---------------------------------------------------------------------------
// Passive reader state & polling. Frozen question material uses explicit APIs.
// ---------------------------------------------------------------------------

let stateTimer = 0;
let stateWrite = Promise.resolve();
let lastSelection = null;

async function sendStateNow() {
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
  const pdf = S.pdf;
  const payload = {
    cid: S.cid,
    question_flows: 2,
    active_context: null,
    doc: S.doc?.id || '',
    page: S.page,
    book_page: bookPageFor(S.page),
    pdf_offset: Number(S.doc?.pdf_offset) || 0,
    visible: S.pdf ? visiblePages() : [],
    selection: lastSelection,
    ...(window.__pdfReaderM1?.getStateParams?.() || {}),
  };

  stateWrite = stateWrite.then(() => {
    if (S.pdf !== pdf || payload.cid !== currentConversation()) return false;
    return api('/api/state', payload).then(() => true, () => false);
  });
  return stateWrite;
}

function reportState({ immediate = false } = {}) {
  clearTimeout(stateTimer);
  if (immediate) return sendStateNow();
  stateTimer = setTimeout(sendStateNow, 250);
  return undefined;
}

async function handleOpenRequest(req) {
  if (!req?.doc || (req.seq && req.seq < lastOpenIntentAt)) return;
  if (req.doc.missing) return toast(`${T().fileMoved}: ${req.doc.path}`);
  await requestDocument(() => req.doc, { page: req.page || 0, requestedAt: req.seq });
}

async function handleNavRequest(req) {
  if (!req || (req.seq && req.seq < lastOpenIntentAt)) return;
  if (req.doc_id && (!S.doc || req.doc_id !== S.doc.id)) {
    if (!await openDocById(req.doc_id, req.page || 1, req.seq)) return;
  }
  if (!S.pdf || (req.doc_id && S.doc?.id !== req.doc_id) || (req.seq && req.seq < lastOpenIntentAt)) return;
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
      const tl = pageTextLayer(div);
      if (tl && tl.textContent) {
        rects = locateQuote(tl, div, req.quote);
      } else if (attempt < 15) {
        setTimeout(() => locateAndFlash(attempt + 1), 100);
        return;
      }
    }
    if (!rects || !rects.length) {
      rects = [documentRect([0.06, 0.06, 0.88, 0.14])];
    }
    const top = div.offsetTop + Math.min(...rects.map(r => displayedRect(r)[1])) * div.clientHeight;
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
    void retireLegacyAnnotationMode();
    if (S.cid !== currentConversation()) void reportState({ immediate: true });
    window.__pdfReaderM1?.refreshQuestionDestinations?.();
    const { pdf, sig, libSig } = S;
    const epoch = mirrorEpoch;
    const revision = offsetRevision;
    const docId = S.doc?.id || '';
    const r = await api('/api/poll', { doc: docId, sig, libSig, ...(window.__pdfReaderM1?.getPollParams?.() || {}) });
    if (r.uiVersion) {
      if (!bootUi) bootUi = r.uiVersion;
      else if (r.uiVersion !== bootUi && !S.popId && !areaDraft && !pendingAreaCrop && !areaDrag && !commentDrafts.size
          && !document.querySelector('dialog:modal')
          && !window.__pdfReaderM1?.readerChatInUse?.()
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
        updateExportButton();
      }
      reportMirrorStatus(r);
    }
    window.__pdfReaderM1?.onPollUpdate?.(r, wasPending !== S.markdownPending);
    if (r.doc && S.doc && r.doc.id === docId) {
      const updated = mergeDocMetadata(r.doc, revision);
      const offsetChanged = Number(updated.pdf_offset || 0) !== Number(S.doc.pdf_offset || 0);
      S.doc = updated;
      if (offsetChanged) {
        updatePageUI();
        if (drawerOpen()) renderDrawer();
        window.__pdfReaderM1?.onDocMetaChanged?.();
      }
    }
    if (r.libSig && revision === offsetRevision && (!docId || r.doc?.id === docId)) S.libSig = r.libSig;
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
  const bootstrapGeneration = openGeneration;
  window.__pdfReaderBridge = {
    get doc() { return S.doc; },
    get page() { return S.page; },
    get lang() { return S.lang; },
    get knowledgeEnabled() { return S.knowledgeEnabled; },
    get settingsOpen() { return readerSettings.open; },
    get items() { return S.items; },
    set markdownPending(value) { S.markdownPending = value; updateExportButton(); mirrorEpoch++; },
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
    arrangeChatSidebar,
    chatSelectionRect(page, rects) {
      // The collapsed launcher has its own gutter beside a cramped sidebar.
      if (stage.classList.contains('tight-sidebar') && !$('reader-chat-open').hidden) return null;
      const div = pageView(page)?.div;
      if (!div?.isConnected || !rects?.length) return null;
      const p = div.getBoundingClientRect();
      const display = rects.map(displayedRect);
      return {
        left: p.left + p.width * Math.min(...display.map(r => r[0])),
        top: p.top + p.height * Math.min(...display.map(r => r[1])),
        right: p.left + p.width * Math.max(...display.map(r => r[0] + r[2])),
        bottom: p.top + p.height * Math.max(...display.map(r => r[1] + r[3])),
      };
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
  await loadPrefs();
  setColor(S.color);
  document.body.classList.toggle('night-pages', S.night);
  syncResponsiveLayout();
  applyI18n();
  void retireLegacyAnnotationMode();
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
    if (req && !file && !docParam && openGeneration === bootstrapGeneration && Date.now() - req.seq < 10000) {
      await handleOpenRequest(req);
    }
  } catch {}
  setInterval(poll, 1500);
  let fallbackGeneration = openGeneration;
  if (!S.doc && openGeneration === bootstrapGeneration && (file || docParam)) {
    const attempt = file ? openPath(file, pageParam) : openDocById(docParam, pageParam);
    fallbackGeneration = openGeneration;
    await attempt;
  }
  if (!S.doc && !pendingOpen && fallbackGeneration === openGeneration) {
    const last = S.library.find((d) => !d.missing);
    if (last) await openDocById(last.id);
    if (!S.doc && !pendingOpen) showEmpty();
  }
}

boot().catch((err) => {
  globalThis.__pdfReaderReport?.('error', `boot: ${err?.message || err}`, err?.stack);
  hideLoading();
  toast(T().startupErr(err?.message || err), 6000);
  if (!S.doc) showEmpty();
});
