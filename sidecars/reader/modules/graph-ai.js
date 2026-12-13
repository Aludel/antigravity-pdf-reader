import { apiPost } from './api.js';
import { tr } from './state.js';

const clean = s => typeof s === 'string' ? s.trim() : '';
const compact = s => clean(s).replace(/\s+/g, '');
const key = s => clean(s).normalize('NFKC').toLowerCase();
const edgeKey = (a, b, rel) => JSON.stringify([a, b, rel]);

// Only model-generated names and supplied page fragments go back to the provider.
export async function generateGraph(data, total, read, ask, active, progress) {
  const ids = new Map(data.nodes.map(n => [n.id, n.name]));
  const names = new Map(data.nodes.map(n => [key(n.name), n.name]));
  const links = new Set(data.edges.map(e => edgeKey(ids.get(e.source), ids.get(e.target), e.relation)));
  const nodes = [], edges = [];
  let skipped = 0, rejected = 0, pages = [], size = 0;
  async function flush() {
    if (!pages.length || !active()) return;
    const result = await ask(pages, nodes.slice(-60).map(n => n.name));
    if (!active()) return;
    if (!Array.isArray(result?.nodes) || !Array.isArray(result?.edges)) throw new Error('Invalid graph response');
    const valid = x => clean(x?.quote) && x.quote.length <= 240 &&
      pages.some(p => p.page === x.page && compact(p.text).includes(compact(x.quote)));
    for (const n of result.nodes) {
      if (!valid(n) || !key(n.name) || n.name.length > 100 || clean(n.summary).length > 1000 ||
          clean(n.aliases).length > 500 || !['concept', 'method', 'author'].includes(n.origin)) {
        rejected++; continue;
      }
      if (names.has(key(n.name))) continue;
      names.set(key(n.name), n.name.trim());
      nodes.push({ name: n.name.trim(), origin: n.origin, page: n.page, quote: n.quote,
        summary: clean(n.summary), aliases: clean(n.aliases) });
    }
    for (const e of result.edges) {
      const source = names.get(key(e?.source)), target = names.get(key(e?.target));
      if (!source || !target || source === target || !valid(e) || ![1, 2, 3].includes(e.weight) ||
          !clean(e.reason) || e.reason.length > 200 ||
          !['requires', 'applies', 'contrasts', 'related'].includes(e.relation)) {
        rejected++; continue;
      }
      const id = edgeKey(source, target, e.relation);
      if (links.has(id)) continue;
      links.add(id);
      edges.push({ source, target, relation: e.relation, reason: e.reason, weight: e.weight,
        page: e.page, quote: e.quote });
    }
    pages = [];
    size = 0;
  }
  let first = 1;
  while (active() && first <= total) {
    const rows = await read(first);
    if (!rows.length) throw new Error('Incomplete index');
    for (const row of rows) {
      if (!active()) return null;
      if (row.page !== first++) throw new Error('Index changed');
      progress(row.page);
      const sources = [...new Set([clean(row.text), clean(row.ocr.text)].filter(Boolean))];
      if (!sources.length) skipped++;
      for (const text of sources) {
        for (let i = 0; i < text.length; i += 7800) {
          const fragment = text.slice(i, i + 8000);
          if (size + fragment.length > 12000 || pages.length >= 8) await flush();
          if (!active()) return null;
          pages.push({ page: row.page, text: fragment });
          size += fragment.length;
          if (i + 8000 >= text.length) break;
        }
      }
    }
  }
  await flush();
  return active() ? { nodes, edges, skipped, rejected } : null;
}

export function graphPanel({ doc, state, data, read, active, change, el, button, config }) {
  const panel = el('details', 'kg-ai');
  panel.append(el('summary', '', tr('Generate a map with AI', 'AI 生成全书图谱')));
  if (!config.directAvailable || state.indexed !== state.total) {
    panel.append(el('p', '', !config.directAvailable
      ? tr('Configure a direct AI provider and reopen the reader.', '请配置直连模型并重新打开阅读器。')
      : tr('Finish indexing the whole book first.', '请先完成全书索引。')));
    return panel;
  }
  const { recipient, provider, model } = config;
  panel.append(el('p', '', tr(
    `Send indexed text and cached OCR for all ${state.total} pages to ${recipient} (${model}) in batches. Charges may apply. Closing the map discards this preview.`,
    `将全书 ${state.total} 页的索引文字和缓存 OCR 分批发送给 ${recipient}（${model}），可能产生费用。关闭图谱将丢弃预览。`)));
  const status = el('p');
  status.setAttribute('role', 'status');
  const preview = el('div');
  let running = false;
  const start = button(tr('Confirm and generate', '确认发送并生成'), async () => {
    if (running || !active()) return;
    running = true;
    start.disabled = true;
    stop.hidden = false;
    preview.replaceChildren();
    try {
      const proposal = await generateGraph(data, state.total, read, async (pages, names) => {
        const result = await apiPost('/api/ai/graph', {
          doc: doc.id, fp: doc.fp, recipient, provider, model, pages, names,
        });
        return result.proposal;
      }, () => active() && running, p => { status.textContent = tr('Reading ', '正在分析 ') + p + '/' + state.total; });
      if (!proposal || !active()) return;
      const { nodes, edges, skipped, rejected } = proposal;
      status.textContent = tr(`${nodes.length} concepts · ${edges.length} links · ${skipped} unreadable pages · ${rejected} rejected`,
        `${nodes.length} 个新知识点 · ${edges.length} 条关系 · 跳过 ${skipped} 页无文字页 · 过滤 ${rejected} 条无效建议`);
      const checked = new Map();
      for (const entry of [...nodes, ...edges]) {
        const label = el('label', 'kg-result');
        const box = el('input');
        box.type = 'checkbox';
        box.checked = true;
        checked.set(entry, box);
        const title = entry.name || `${entry.source} → ${entry.target} · ${entry.relation} · ${entry.weight}/3`;
        label.append(box, el('strong', '', title), el('p', '', entry.summary || entry.reason),
          el('small', '', `p.${entry.page} · ${entry.quote}`));
        preview.append(label);
      }
      if (checked.size) preview.append(button(tr('Save selection', '保存所选图谱'), () => {
        if (!active()) return;
        const selected = nodes.filter(n => checked.get(n).checked);
        const allowed = new Set([...data.nodes, ...selected].map(n => n.name));
        const chosen = edges.filter(e => checked.get(e).checked && allowed.has(e.source) && allowed.has(e.target));
        if (selected.length || chosen.length) change('accept_graph', { nodes: selected, edges: chosen });
      }, 'kg-accept-graph'));
    } catch (err) {
      if (running && active()) status.textContent = err.message;
    } finally {
      running = false;
      start.disabled = false;
      stop.hidden = true;
    }
  }, 'kg-generate');
  const stop = button(tr('Stop after this batch', '本批后停止'), () => {
    running = false;
    status.textContent = tr('Stopped. Nothing saved.', '已停止，未保存。');
  });
  stop.hidden = true;
  panel.append(start, stop, status, preview);
  return panel;
}
