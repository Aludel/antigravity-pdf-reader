import { apiPost } from './api.js';
import { graphPanel } from './graph-ai.js';
import { M1State, tr } from './state.js';
import { on } from './bus.js';

function statements(text) {
  return text.normalize('NFKC').split(/(?:[。！？；\n]|[.?!]\s+)/u)
    .map(s => s.trim().replace(/\s+/g, ' ')).filter(Boolean);
}

const passing = /例如|比如|举例|举个例子|\b(?:for example|e\.g\.|for instance)\b/i;
const definition = /定义为|是指|称为|定义[：:]|\b(?:is defined as|refers to|is called)\b/i;
const author = /^(?:本文认为|作者认为|我认为|我们认为|本书主张|I argue that|we propose that)[，, ]*/i;
const normalize = text => text.normalize('NFKC').toLowerCase().trim().replace(/\s+/g, ' ');

// Local suggestions only. Do not infer edges or progress from co-occurrence.
export function candidates(pages) {
  const found = new Map();
  for (const { page, text, bbox, source } of pages) {
    for (const sentence of statements(text)) {
      if (passing.test(sentence)) continue;
      const thesis = author.test(sentence);
      const heading = sentence.match(/^(?:第[一二三四五六七八九十百\d]+[章节]|\d+(?:\.\d+)+)\s*(.{2,48})$/);
      let name = thesis ? sentence.replace(author, '').slice(0, 48)
        : heading?.[1] || (definition.test(sentence) ? sentence.split(definition)[0] : '');
      name = name.trim().replace(/^(?:所谓|定义[:： ]*|the )|[，,：:]$/gi, '').trim();
      if (name.length < 2 || name.length > 64) continue;
      const key = normalize(name);
      if (!found.has(key) || (found.get(key).heading && !heading)) {
        found.set(key, {
          name, page, bbox, source, candidate: key, quote: sentence.slice(0, 1000), heading: !!heading,
          origin: thesis ? 'author' : 'concept',
        });
      }
    }
  }
  return [...found.values()];
}

function includesTerm(text, term) {
  let start = text.indexOf(term);
  while (start >= 0) {
    const end = start + term.length;
    const left = /^[a-z0-9]/.test(term) && /[a-z0-9_]/.test(text[start - 1] || '');
    const right = /[a-z0-9]$/.test(term) && /[a-z0-9_]/.test(text[end] || '');
    if (!left && !right) return true;
    start = text.indexOf(term, start + 1);
  }
  return false;
}

export function lookup(pages, node) {
  const terms = [node.name, ...(node.aliases || '').split(/[,，;；]/)].map(normalize).filter(Boolean);
  const byPage = new Map();
  const order = ['definition', 'derivation', 'application', 'mention', 'passing'];
  for (const { page, text, bbox, source } of pages) {
    for (const sentence of statements(text)) {
      const normalized = normalize(sentence);
      if (!terms.some(term => includesTerm(normalized, term))) continue;
      const role = passing.test(sentence) ? 'passing' : definition.test(sentence) ? 'definition'
        : /推导|可得|由此|\bderiv(?:e|ed|ation)\b/i.test(sentence) ? 'derivation'
        : /应用|用于|利用|\b(?:apply|using|applied)\b/i.test(sentence) ? 'application' : 'mention';
      const priority = order.indexOf(role);
      if (!byPage.has(page) || byPage.get(page).priority > priority) {
        byPage.set(page, { page, quote: sentence.slice(0, 500), bbox, source, role, priority });
      }
    }
  }
  return [...byPage.values()].sort((a, b) => a.priority - b.priority || a.page - b.page);
}

export function roleName(role) {
  return {
    definition: tr('Definition', '定义'), derivation: tr('Derivation', '推导'),
    application: tr('Application', '应用'), passing: tr('Example', '举例'), mention: tr('Mention', '提及'),
  }[role];
}

const request = (doc, op, fields = {}) => apiPost('/api/book-index', { doc: doc.id, fp: doc.fp, op, ...fields });
const cursor = job => ({ token: job.token, next_page: job.next_page });
const matches = (a, b) => a?.id === b?.id && a?.fp === b?.fp;
const describeRanges = list => (list || []).map(([a, b]) => (a === b ? String(a) : `${a}–${b}`)).join(', ');
let running = null;

// One foreground reader owns at most one serial batch loop. Closing the dialog
// leaves reading available. Changing the book or closing the reader stops scheduling.
async function run(doc, state, update) {
  const task = { doc, state, update, pause: false };
  running = task;
  const bridge = window.__pdfReaderBridge;
  const cancel = on('state:doc', ({ doc: current }) => {
    if (!matches(doc, current)) task.pause = true;
  });
  try {
    while (state.job.status === 'running') {
      task.update(state, true);
      await new Promise(resolve => setTimeout(resolve, 30));
      if (running !== task || !matches(doc, bridge.doc)) task.pause = true;
      Object.assign(state, await request(doc, task.pause ? 'pause' : 'advance', cursor(state.job)));
    }
    if (running === task && matches(doc, bridge.doc)) {
      running = null;
      if (!task.update(state, false)) {
        bridge.toast(state.job.status === 'done'
          ? tr('PDF indexing finished. Open Initialize PDF to review.', 'PDF 初始化完成，可打开「PDF 初始化」审核。')
          : tr('Index paused', '已暂停初始化'));
      }
    }
  } catch (err) {
    if (matches(doc, bridge.doc) && !task.update(state, false, err)) bridge.toast(err.message);
  } finally {
    cancel();
    if (running === task) running = null;
  }
}

function pageSources(row) {
  const parts = [];
  if (row.text) parts.push({ page: row.page, text: row.text, source: 'PDF' });
  for (const block of row.ocr.blocks) {
    if (typeof block?.text === 'string') parts.push({
      page: row.page, text: block.text, bbox: block.bbox || block.rect, source: 'OCR',
    });
  }
  if (row.ocr.text) parts.push({ page: row.page, text: row.ocr.text, source: 'OCR' });
  return parts;
}

// Check every saved excerpt, including weaker matches hidden by lookup's one-hit-per-page ranking.
function checkEvidence(parts, pins, reviews, unreadable) {
  const locations = new Map();
  for (const part of parts) {
    const { text } = part;
    for (const sentence of statements(text)) {
      const quote = sentence.slice(0, 500).trim();
      if (!locations.has(quote)) locations.set(quote, []);
      locations.get(quote).push(part);
    }
  }
  for (const pin of pins) {
    const matches = locations.get(pin.quote);
    if (!matches) {
      reviews.push({ pin, reason: unreadable ? 'unreadable' : 'missing' });
      continue;
    }
    if (!pin.bbox) continue;
    const regions = matches.filter(({ bbox }) => Array.isArray(bbox) && bbox.length === 4 &&
      bbox.every(Number.isFinite) && bbox[2] > 0 && bbox[3] > 0);
    if (regions.some(({ bbox }) => pin.bbox.every((v, i) => Math.abs(v - bbox[i]) < 0.001))) continue;
    const distinct = new Map(regions.map(part => [part.bbox.join(','), part]));
    reviews.push({ pin, reason: 'position', regions: [...distinct.values()] });
  }
}

export async function collectIndex(state, node, fetchPages, active) {
  const hits = new Map();
  const empty = [], failed = [], ranges = [];
  const reviews = [], pending = new Map();
  for (const pin of node?.evidence || []) {
    if (!pending.has(pin.page)) pending.set(pin.page, []);
    pending.get(pin.page).push(pin);
  }
  let first = 1, count = 0;
  while (first <= state.total && count < state.indexed && active()) {
    const rows = await fetchPages(first);
    if (!active()) return null;
    if (!rows.length || rows[0].page < first) throw new Error(tr('Index changed. Refresh.', '索引已变化，请刷新。'));
    const sources = [];
    for (const row of rows) {
      const last = ranges.at(-1);
      if (last && last[1] + 1 === row.page) last[1] = row.page;
      else ranges.push([row.page, row.page]);
      const parts = pageSources(row);
      const unreadable = row.status === 'failed' && !parts.some(part => part.text.trim());
      if (unreadable) failed.push(row.page);
      else if (!parts.some(part => /\p{L}/u.test(part.text))) empty.push(row.page);
      if (pending.has(row.page)) {
        checkEvidence(parts, pending.get(row.page), reviews, unreadable);
        pending.delete(row.page);
      }
      sources.push(...parts);
    }
    for (const hit of node ? lookup(sources, node) : candidates(sources)) {
      const key = node ? hit.page : hit.candidate;
      if (!hits.has(key) || (hits.get(key).heading && !hit.heading)) hits.set(key, hit);
    }
    count += rows.length;
    first = rows.at(-1).page + 1;
  }
  const results = [...hits.values()];
  if (node) results.sort((a, b) => a.priority - b.priority || a.page - b.page);
  for (const pins of pending.values()) {
    for (const pin of pins) reviews.push({ pin, reason: 'unindexed' });
  }
  return { results, empty, failed, count, reviews, ranges };
}

export async function inspectBook({ doc, node, data, sync, autoOpenAi = false, details, current, error, edit, jump, change, showCard, el, button }) {
  const section = el('section', 'kg-results');
  details.replaceChildren(section);
  details.scrollTop = 0;
  error.textContent = '';
  const active = () => current() && section.isConnected;

  const head = el('div', 'kg-init-head');
  const title = el('h3', '', node ? tr(`Evidence: ${node.name}`, `反查依据：${node.name}`) : tr('Initialize PDF', 'PDF 初始化'));
  const backTop = button(tr('Back', '返回'), showCard, 'kg-init-back kg-ghost-btn');
  head.append(title, backTop);

  const step1 = el('div', node ? 'kg-lookup-head' : 'kg-step-card kg-step-index');
  if (!node) {
    const sHead = el('div', 'kg-step-header');
    sHead.append(el('span', 'kg-step-num', '1'), el('strong', 'kg-step-title', tr('Local text index & scan check', '本地文本索引与扫描体检')));
    step1.append(sHead);
  }
  const progress = el('progress', 'kg-meter');
  const status = el('p', 'kg-coverage', tr('Reading document outline…', '读取文档目录…'));
  status.setAttribute('role', 'status');
  const rangesLine = el('p', 'kg-indexed-ranges');
  rangesLine.hidden = true;
  const actions = el('div', 'kg-actions');
  step1.append(progress, status, rangesLine, actions);

  const results = el('div', 'kg-index-results');
  const refresh = (preserve = {}) => inspectBook({
    doc, node, data, sync, autoOpenAi: preserve.autoOpenAi ?? autoOpenAi, details, current, error, edit, jump, change, showCard, el, button,
  });
  section.append(head, step1, results);

  let state, seq = 0, batchOcrStop = false, batchOcrRunning = false;
  let keepGapsOpen = false;
  let keepManualOcrOpen = false, manualOcrPage = null, manualOcrRunning = false;
  const ocrAttempts = new Map();

  function fail(err) {
    if (!active()) return;
    error.textContent = err.message;
    actions.replaceChildren(button(tr('Refresh', '刷新'), () => refresh()));
    progress.removeAttribute('value');
    status.textContent = tr('Index unavailable', '暂时无法读取索引');
  }

  async function start(op, fields) {
    if (!active() || manualOcrRunning || batchOcrRunning) return;
    if (running) {
      error.textContent = tr('Another scan is finishing. Refresh to continue.', '上一次扫描正在结束，请刷新后继续。');
      return;
    }
    const turn = ++seq;
    actions.replaceChildren();
    results.replaceChildren();
    try {
      const res = await request(doc, op, { ...cursor(state.job), ...fields });
      if (turn !== seq) return;
      if (!active()) {
        await request(doc, 'pause', cursor(res.job));
        return;
      }
      Object.assign(state, res);
      run(doc, state, render);
    } catch (err) { fail(err); }
  }

  function options() {
    const range = el('form', 'kg-range');
    const select = el('select', 'kg-chapter');
    select.setAttribute('aria-label', tr('Chapter or range', '章节或页码范围'));
    select.add(new Option(tr(`Whole PDF (1–${state.total})`, `全书（1–${state.total}）`), 'all'));
    const chapters = state.chapters || [];
    for (const [i, c] of chapters.entries()) select.add(new Option('p.' + c.page + '  ' + c.title, String(i)));
    const curPage = Math.min(state.total, Math.max(1, window.__pdfReaderBridge.page || 1));
    if (state.total > 20) {
      const end20 = Math.min(state.total, curPage + 19);
      select.add(new Option(tr(`20 pages from current (p.${curPage}–${end20})`, `从当前页起 20 页（p.${curPage}–${end20}）`), 'cur20'));
    }
    if (!chapters.length && state.total > 30) {
      select.add(new Option(tr('First 30 pages (p.1–30)', '前 30 页（p.1–30）'), 'first30'));
    }
    select.add(new Option(tr('Custom range', '自定义页码'), 'custom'));
    const pageInput = (value, name) => {
      const input = el('input');
      Object.assign(input, { type: 'number', name, min: 1, max: state.total, value, required: true });
      input.setAttribute('aria-label', name === 'first' ? tr('First page', '起始页') : tr('Last page', '结束页'));
      input.oninput = () => { select.value = 'custom'; };
      return input;
    };
    const first = pageInput(1, 'first'), last = pageInput(state.total, 'last');
    select.onchange = () => {
      if (select.value === 'custom') return first.focus();
      if (select.value === 'all') { first.value = 1; last.value = state.total; return; }
      if (select.value === 'cur20') { first.value = curPage; last.value = Math.min(state.total, curPage + 19); return; }
      if (select.value === 'first30') { first.value = 1; last.value = Math.min(state.total, 30); return; }
      const i = Number(select.value);
      first.value = chapters[i]?.page || 1;
      last.value = chapters[i + 1] ? chapters[i + 1].page - 1 : state.total;
    };
    const submit = el('button', 'kg-start', state.indexed ? tr('Index range', '索引此范围') : tr('Start', '开始初始化'));
    range.append(select, first, el('span', '', '–'), last, submit);
    range.onsubmit = e => {
      e.preventDefault();
      if (first.valueAsNumber > last.valueAsNumber) {
        error.textContent = tr('Start page exceeds end page.', '起始页不能大于结束页。');
        return;
      }
      error.textContent = '';
      start('start', { first: first.valueAsNumber, last: last.valueAsNumber });
    };
    actions.append(range);
  }

  async function refreshAfterOcr(valid, preserveGaps) {
    const latest = await request(doc, 'status');
    if (!valid()) return;
    keepGapsOpen = preserveGaps;
    latest.reviews = Object.assign(Object.create(null), latest.reviews);
    render(latest, false);
  }

  function ocrButton(getPage, valid, { preserveGaps = false } = {}) {
    const label = () => {
      const result = ocrAttempts.get(getPage(false));
      return result === 'done' ? tr('Run OCR again', '重新运行 OCR')
        : result === 'empty' ? tr('No text · retry', '无文字 · 重试')
        : result === 'error' ? tr('Retry OCR', '重试 OCR') : tr('Local OCR', '本地 OCR');
    };
    const ocr = button(label(), async () => {
      if (!valid() || batchOcrRunning || manualOcrRunning) return;
      const page = getPage(true);
      if (!page) return;
      const force = ocrAttempts.has(page);
      manualOcrRunning = true;
      error.textContent = '';
      ocr.disabled = true;
      ocr.textContent = tr('Recognizing…', '识别中…');
      try {
        const answer = await request(doc, 'ocr', { page, ...(force ? { force: true } : {}) });
        if (!valid()) return;
        ocrAttempts.set(page, answer.recognized ? 'done' : 'empty');
        if (answer.recognized || answer.index_changed) await refreshAfterOcr(valid, preserveGaps);
      } catch (err) {
        if (valid()) {
          ocrAttempts.set(page, 'error');
          error.textContent = err.message;
        }
      } finally {
        manualOcrRunning = false;
        if (valid()) {
          ocr.disabled = false;
          ocr.textContent = label();
        }
      }
    }, 'kg-ocr');
    return { ocr, update: () => { if (!ocr.disabled) ocr.textContent = label(); } };
  }

  function manualOcr(valid) {
    const manual = el('details', 'kg-ocr-page');
    manual.open = keepManualOcrOpen;
    manual.ontoggle = () => { if (valid()) keepManualOcrOpen = manual.open; };
    const input = el('input');
    Object.assign(input, {
      type: 'number', min: 1, max: state.total, required: true,
      value: Math.min(state.total, Math.max(1, manualOcrPage || window.__pdfReaderBridge.page || 1)),
    });
    input.setAttribute('aria-label', tr('PDF page for OCR', 'OCR 物理页码'));
    const { ocr, update } = ocrButton(showError => {
      if (showError && !input.reportValidity()) return null;
      if (!input.validity.valid) return null;
      if (showError) {
        keepManualOcrOpen = manual.open;
        manualOcrPage = input.valueAsNumber;
      }
      return input.valueAsNumber;
    }, valid);
    input.oninput = update;
    const row = el('div', 'kg-ocr-manual-row');
    row.append(input, ocr);
    manual.append(
      el('summary', '', tr('OCR any PDF page', '指定页码运行本地 OCR')),
      el('p', '', tr('Enter the PDF physical page number. You can scan a page before indexing the rest of the book.',
        '请输入 PDF 物理页码。无需先建立全书索引，也可识别单页。')),
      row,
    );
    return manual;
  }

  function render(snapshot, busy, err) {
    if (!active()) return false;
    if (err) { fail(err); return true; }
    state = snapshot;
    const { job = {}, total, indexed } = state;
    const unfinished = job.status && job.status !== 'done';
    const rangeLen = unfinished && job.first_page && job.last_page
      ? Math.max(1, job.last_page - job.first_page + 1) : 0;
    const rangeDone = unfinished && job.first_page && job.next_page
      ? Math.max(0, Math.min(rangeLen, job.next_page - job.first_page)) : 0;
    if (busy && rangeLen > 0 && rangeLen < total) {
      progress.max = rangeLen;
      progress.value = rangeDone;
    } else {
      progress.max = Math.max(1, total);
      progress.value = indexed;
    }
    const pct = total > 0 ? Math.round((indexed / total) * 100) : 0;
    status.textContent = `${indexed}/${total}${tr(` pages indexed (${pct}%)`, ` 页已处理（${pct}%）`)}`
      + (unfinished ? ' · ' + (busy ? tr('Processing', '处理中') : tr('Pending', '待继续'))
        + ` ${job.next_page}–${job.last_page}` : '');
    if (Array.isArray(state.ranges) && state.ranges.length) {
      rangesLine.hidden = false;
      rangesLine.textContent = tr('Indexed ranges: ', '已索引区间：') + describeRanges(state.ranges);
    } else {
      rangesLine.hidden = true;
    }
    actions.replaceChildren();
    if (busy) {
      const pause = button(tr('Pause', '暂停'), () => {
        if (running) running.pause = true;
        pause.disabled = true;
      }, 'kg-pause');
      pause.disabled = !!running?.pause;
      actions.append(pause, el('small', '', tr('You can close the map and keep reading while indexing.', '可关闭面板继续阅读，初始化会在本窗口继续。')));
      return true;
    }
    if (unfinished) actions.append(button(tr('Resume', '继续初始化'), () => start('resume'), 'kg-resume'));
    if (!node || !indexed) options();
    results.replaceChildren();
    const turn = ++seq;
    if (!indexed) {
      results.append(el('p', 'kg-draft-help', tr(
        'Pick a chapter or whole PDF above. Indexing runs locally without sending any text to AI.',
        '先在上方选择章节或全书完成本地索引；建立索引仅在本机运行，不会外发给模型。')));
      if (state.can_ocr) results.append(manualOcr(() => active() && seq === turn));
      if (!node) {
        const valid = () => active() && details.contains(section);
        results.append(graphPanel({
          doc, state: { ...state, readable: 0, ranges: state.ranges || [] }, data, sync, jump,
          autoOpen: autoOpenAi, active: valid, change, el, button, config: M1State.aiConfig,
          refreshIndex: () => refresh({ autoOpenAi: true }),
        }));
      }
    } else {
      readResults(turn).catch(err => { if (active() && turn === seq) fail(err); });
    }
    return true;
  }

  async function readResults(turn) {
    const cached = { ...state, job: { ...state.job } };
    const valid = () => active() && turn === seq;
    const read = async first => {
      const res = await request(doc, 'pages', {
        ...cursor(cached.job), signature: cached.signature, index_scope: cached.index_scope,
        first, last: cached.total,
      });
      return res.pages;
    };
    const report = await collectIndex(cached, node, read, valid);
    if (!valid() || !report) return;
    results.replaceChildren();
    const { empty, failed, count } = report;
    // The displayed authorization must use the exact ranges from the status digest.
    const ranges = Array.isArray(cached.ranges) ? cached.ranges : report.ranges;
    const readable = count - empty.length - failed.length;
    if (ranges.length) {
      rangesLine.hidden = false;
      rangesLine.textContent = tr('Indexed ranges: ', '已索引区间：') + describeRanges(ranges);
    }

    const lowTextPages = Array.isArray(state.low_text_pages) ? state.low_text_pages : [];
    const ocrDone = typeof state.ocr_done === 'number' ? state.ocr_done : 0;
    const lowTextCount = typeof state.low_text === 'number' ? state.low_text : lowTextPages.length;
    const qualityParts = [
      tr('Readable ', '可读 ') + readable,
      tr('No text ', '无文字 ') + empty.length,
      tr('Failed ', '失败 ') + failed.length,
    ];
    if (ocrDone > 0) qualityParts.push(tr('OCR cached ', 'OCR 已缓存 ') + ocrDone);
    if (lowTextCount > 0) qualityParts.push(tr('Low text ', '疑似扫描页 ') + lowTextCount);
    results.append(el('p', 'kg-quality', qualityParts.join(' · ')));

    const scanPages = [...new Set([...failed, ...empty, ...lowTextPages])].sort((a, b) => a - b);
    const missingCount = empty.length + failed.length;
    const isScanHeavy = count > 0 && missingCount > 0 && missingCount / count >= 0.4;
    if (!node && isScanHeavy) {
      const banner = el('div', 'kg-scan-banner');
      banner.append(
        el('strong', '', tr('Scan-heavy PDF detected', '检测到大量无文字扫描页')),
        el('p', '', state.can_ocr
          ? tr('Run local Apple Vision OCR below (serially, pausable) before building an AI map so text is readable.',
            '建议先在下方运行本机 Vision OCR（严格单页串行、可随时暂停），再启动 AI 建图。')
          : tr('This PDF has little native text. Open pages and attach crops manually.',
            '本书缺少原生文本层，可逐页查看并手动框选建立卡片。')),
      );
      results.append(banner);
    }

    if (scanPages.length) {
      const gaps = el('details', 'kg-gaps');
      gaps.open = keepGapsOpen || isScanHeavy;
      const gapsSummary = missingCount > 0
        ? tr(`Pages to check (${scanPages.length})`, `待检查页（${scanPages.length} 页）`)
        : tr(`Low-text / possible scan pages (${scanPages.length})`, `字少 / 疑似混合扫描页（${scanPages.length} 页）`);
      gaps.append(
        el('summary', '', gapsSummary),
        el('p', '', state.can_ocr
          ? tr('Runs local Apple Vision OCR one page at a time to keep your Mac cool. Pause anytime.',
            '按页串行运行本机 Vision OCR（单并发防过热），可随时暂停。空白页可能无文字。')
          : tr('Open a page and attach a crop manually.', '可打开原页并手动框选。')),
      );

      if (state.can_ocr) {
        const batchWrap = el('div', 'kg-ocr-batch-wrap');
        const batchStatus = el('span', 'kg-ocr-batch-status', '');
        batchStatus.setAttribute('role', 'status');
        const batchBtn = button(tr(`Batch OCR (${scanPages.length} pages)`, `批量串行 OCR（${scanPages.length} 页）`), async () => {
          if (batchOcrRunning || manualOcrRunning) return;
          batchOcrRunning = true;
          batchOcrStop = false;
          batchBtn.hidden = true;
          pauseBtn.hidden = false;
          pauseBtn.disabled = false;
          error.textContent = '';
          let recognized = 0, indexChanged = false;
          try {
            for (let i = 0; i < scanPages.length; i += 1) {
              if (!valid() || batchOcrStop) break;
              const p = scanPages[i];
              batchStatus.textContent = tr(
                `OCR ${i + 1}/${scanPages.length} (p.${p})…`,
                `正在 OCR ${i + 1}/${scanPages.length}（第 ${p} 页）…`);
              const ans = await request(doc, 'ocr', { page: p });
              if (ans.recognized && !ans.cached) recognized += 1;
              if (ans.index_changed) indexChanged = true;
              if (!valid() || batchOcrStop) break;
              // Cool-down yield between pages to protect fanless M1 thermals.
              if (i + 1 < scanPages.length) await new Promise(r => setTimeout(r, 120));
            }
          } catch (err) {
            if (valid()) error.textContent = err.message;
          } finally {
            try {
              if (valid()) {
                pauseBtn.hidden = true;
                batchBtn.hidden = false;
                batchStatus.textContent = batchOcrStop
                  ? tr(`Paused (${recognized} recognized).`, `已暂停（新识别 ${recognized} 页）。`)
                  : tr(`Finished (${recognized} recognized).`, `完成（新识别 ${recognized} 页）。`);
                if (recognized > 0 || indexChanged) await refreshAfterOcr(valid, true);
              }
            } catch (err) {
              if (valid()) error.textContent = err.message;
            } finally {
              batchOcrRunning = false;
            }
          }
        }, 'kg-ocr-batch');
        const pauseBtn = button(tr('Pause OCR', '暂停 OCR'), () => {
          batchOcrStop = true;
          pauseBtn.disabled = true;
        }, 'kg-ocr-batch-pause');
        pauseBtn.hidden = true;
        batchWrap.append(batchBtn, pauseBtn, batchStatus);
        gaps.append(batchWrap);
      }

      let offset = 0;
      const next = button(tr('More pages', '更多页'), renderPages);
      gaps.append(next);
      function renderPages() {
        for (const page of scanPages.slice(offset, offset + 20)) {
          const row = el('div', 'kg-gap');
          const tag = failed.includes(page) ? tr(' · Failed', ' · 失败')
            : lowTextPages.includes(page) ? tr(' · Low text', ' · 字少') : '';
          row.append(button('p.' + page + tag, () => jump({ page })));
          if (state.can_ocr) row.append(ocrButton(() => page, valid, { preserveGaps: true }).ocr);
          next.before(row);
        }
        offset += 20;
        next.hidden = offset >= scanPages.length;
      }
      renderPages();
      results.append(gaps);
    }

    if (state.can_ocr) results.append(manualOcr(valid));

    // Step 2: AI Map Generation (prominent, default-open when initializing!).
    if (!node) {
      results.append(graphPanel({
        doc, state: { ...cached, readable, ranges }, data, sync, jump,
        autoOpen: autoOpenAi, active: valid, change, el, button, config: M1State.aiConfig,
        refreshIndex: () => refresh({ autoOpenAi: true }),
      }));
    }

    if (node) {
      if (report.reviews.length) {
        const review = el('details', 'kg-evidence-review');
        review.open = true;
        review.append(el('summary', '', tr('Check saved evidence', '已保存依据待复核') + ' · ' + report.reviews.length));
        const labels = {
          unreadable: tr('Extraction failed · cannot verify', '提取失败，暂时无法核实'),
          missing: tr('Excerpt not found in current text', '当前文字中未找到原摘录'),
          position: tr('OCR region changed or unavailable', 'OCR 区域已变化或不可用'),
          unindexed: tr('Page not indexed', '该页尚未索引'),
        };
        for (const { pin, reason, regions = [] } of report.reviews) {
          const row = button('', () => jump({ page: pin.page }), 'kg-hit');
          row.append(el('strong', '', 'p.' + pin.page + ' · ' + labels[reason]), el('span', '', pin.quote));
          review.append(row);
          for (const [i, region] of regions.entries()) {
            const suffix = regions.length > 1 ? ' ' + (i + 1) : '';
            const act = el('div', 'kg-gap');
            act.append(
              button(tr('Preview', '查看区域') + suffix, () => jump(region)),
              button(tr('Update region', '更新区域') + suffix, () => change('pin', {
                ...pin, id: node.id, bbox: region.bbox, ocr_block: region.text,
              }), 'kg-update-region'),
            );
            review.append(act);
          }
        }
        results.append(review);
      }
      results.append(el('p', 'kg-draft-help', tr('Roles are estimates. Pin verified evidence.', '按名称和别名反查，核实后可保存为依据。')));
    }

    // Step 3 (or Lookup Hits): Local rule candidates / lookup matches.
    const existing = new Set(data.nodes.flatMap(n => [n.name, ...n.aliases.split(/[,，;；]/)]).map(normalize));
    const reviewed = hit => existing.has(hit.candidate) || Boolean(state.reviews[hit.candidate]);
    const skipped = hit => Object.hasOwn(state.reviews, hit.candidate) && state.reviews[hit.candidate] === null;
    const hits = node ? report.results : report.results.filter(hit => !reviewed(hit));

    const host = node ? results : el('details', 'kg-step-card kg-local-candidates');
    if (!node) {
      host.open = true;
      const sum = el('summary', 'kg-step-summary');
      sum.append(el('span', 'kg-step-num', '3'), el('span', 'kg-step-title', tr('Local rule candidates (offline)', '本地规则候选（离线免 AI）')));
      host.append(sum);
    }

    const list = el('div');
    const foot = el('details', 'kg-other');
    const summary = el('summary');
    foot.append(summary);
    const counter = el('p', 'kg-review-count');
    let offset = 0;
    let addedHere = 0;
    const more = button(tr('Show more', '查看更多'), batch);

    function drawCounts() {
      const ignored = hits.filter(skipped).length;
      const remaining = Math.max(0, hits.length - ignored - addedHere);
      if (!node) {
        counter.textContent = tr('Pending ', '待审核 ') + remaining
          + tr(' · In map ', ' · 已入图 ') + (report.results.length - hits.length + addedHere)
          + tr(' · Skipped ', ' · 已跳过 ') + ignored;
      }
      summary.textContent = node ? tr('Other mentions and examples', '次要提及和举例') : tr('Skipped', '已跳过');
      foot.hidden = foot.childElementCount <= 1;
    }

    function rowFor(hit) {
      const wrap = el('div', 'kg-result');
      const row = button('', () => (node ? jump(hit) : edit({}, hit)), 'kg-hit');
      const label = (hit.name || roleName(hit.role)) + ' · p.' + hit.page + ' · ' + hit.source;
      row.append(el('strong', '', label), el('span', '', hit.quote));
      wrap.append(row);
      const btnRow = el('div', 'kg-result-actions');
      if (node) {
        const saved = node.evidence?.find(e => e.page === hit.page && e.quote === hit.quote.trim());
        if (!saved) {
          btnRow.append(button(tr('Pin evidence', '保存依据'), () => change('pin', { ...hit, id: node.id }), 'kg-pin'));
        }
      } else {
        const skip = skipped(hit);
        if (!skip) {
          const quickAdd = button(tr('+ Add', '＋ 直接入图'), async () => {
            quickAdd.disabled = true;
            const ok = await change('add', {
              name: hit.name, origin: hit.origin || 'concept', page: hit.page,
              quote: hit.quote || '', bbox: hit.bbox || null, candidate: hit.candidate,
            }, null, { stayInResults: true });
            if (!valid()) return;
            if (ok) {
              state.reviews[hit.candidate] = 'added';
              addedHere += 1;
              wrap.remove();
              drawCounts();
            } else {
              quickAdd.disabled = false;
            }
          }, 'kg-quick-add');
          btnRow.append(quickAdd);
        }
        btnRow.append(
          button(tr('Source', '原文'), () => jump(hit)),
          button(skip ? tr('Restore', '恢复') : tr('Skip', '跳过'), async () => {
            if (!await change(skip ? 'restore' : 'skip', { candidate: hit.candidate }) || !valid()) return;
            if (skip) delete state.reviews[hit.candidate];
            else state.reviews[hit.candidate] = null;
            wrap.remove();
            (skip ? list : foot).append(rowFor(hit));
            drawCounts();
          }, skip ? 'kg-restore' : 'kg-skip'),
        );
      }
      if (btnRow.childElementCount) wrap.append(btnRow);
      return wrap;
    }

    function batch() {
      for (const hit of hits.slice(offset, offset + 40)) {
        const other = node ? ['passing', 'mention'].includes(hit.role) : skipped(hit);
        (other ? foot : list).append(rowFor(hit));
      }
      offset += 40;
      more.hidden = offset >= hits.length;
      drawCounts();
    }

    batch();
    if (!hits.length) list.append(el('p', 'kg-draft-help', tr('No new matches in indexed pages.', '已索引页没有新匹配。')));
    host.append(counter, list, foot, more);
    if (!node) results.append(host);
    results.append(button(tr('Refresh', '刷新'), () => refresh(), 'kg-refresh'));
  }

  try {
    state = await request(doc, 'status');
    if (!active()) return;
    state.reviews = Object.assign(Object.create(null), state.reviews);
    if (running && matches(doc, running.doc)) {
      running.update = render;
      render(running.state, true);
    } else render(state, false);
  } catch (err) { fail(err); }
}
