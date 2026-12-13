// A local map is scoped to one reader session and one PDF fingerprint.
import { inspectBook, roleName } from './book-index.js';
export { candidates, lookup } from './book-index.js';
import { apiPost } from './api.js';
import { M1State, tr } from './state.js';
import { on } from './bus.js';
import { renderMdMathInto } from './md-math.js';

function el(tag, cls = '', text = '') {
  const node = document.createElement(tag);
  node.className = cls;
  node.textContent = text;
  return node;
}

function button(text, click, cls = '') {
  const b = el('button', cls, text);
  b.type = 'button';
  b.addEventListener('click', click);
  return b;
}

function field(parent, label, key, value, options) {
  const wrap = el('label', 'kg-field', label);
  const input = el(options ? 'select' : ['quote', 'summary'].includes(key) ? 'textarea' : 'input');
  input.name = key;
  if (options) for (const [id, text] of Object.entries(options)) input.add(new Option(text, id));
  input.value = value ?? '';
  wrap.append(input);
  parent.append(wrap);
  return input;
}

function svg(tag, attrs) {
  const shape = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [name, value] of Object.entries(attrs)) shape.setAttribute(name, value);
  return shape;
}

function star(node) {
  const icon = svg('svg', { viewBox: '0 0 48 48', width: 44, height: 44, 'aria-hidden': true });
  const d = 'M24 2 Q26 21 46 24 Q26 27 24 46 Q22 27 2 24 Q22 21 24 2Z';
  icon.append(svg('path', { d, stroke: 'currentColor', fill: 'none', 'stroke-width': 1.6 }));
  if (node.stage) {
    const fill = svg('path', { d, fill: 'currentColor' });
    if (node.stage === 1) fill.style.clipPath = 'inset(50% 0 0)';
    icon.append(fill);
    const glow = node.stage === 1 ? 2 : 4 + Math.min(node.mentions, 4) * 3;
    icon.style.filter = 'drop-shadow(0 0 ' + glow + 'px #82dfff)';
  }
  return icon;
}

// Each prerequisite is strictly to the left of its dependents. The server
// rejects cycles. Other relationships do not constrain learning order.
export function ranks(nodes, edges) {
  const rank = new Map(nodes.map(n => [n.id, 0]));
  const incoming = new Map(rank);
  const next = new Map(nodes.map(n => [n.id, []]));
  for (const { source, target, relation } of edges) {
    if (relation !== 'requires') continue;
    incoming.set(target, incoming.get(target) + 1);
    next.get(source).push(target);
  }
  const queue = nodes.map(n => n.id).filter(id => !incoming.get(id));
  for (const id of queue) {
    for (const to of next.get(id)) {
      rank.set(to, Math.max(rank.get(to), rank.get(id) + 1));
      incoming.set(to, incoming.get(to) - 1);
      if (!incoming.get(to)) queue.push(to);
    }
  }
  return rank;
}

// A prerequisite points from the earlier concept to the later one.
// Group all edges to a neighbor so multiple relations never duplicate a card.
export function neighborhood(edges, id) {
  const result = new Map();
  for (const e of edges) {
    if (e.source !== id && e.target !== id) continue;
    const incoming = e.target === id;
    const other = incoming ? e.source : e.target;
    const group = result.get(other) || { side: 0, links: [] };
    if (e.relation === 'requires') group.side = incoming ? -1 : 1;
    group.links.push({ incoming, relation: e.relation });
    result.set(other, group);
  }
  return result;
}

export async function openKnowledge(initialize = false) {
  const bridge = window.__pdfReaderBridge;
  const doc = bridge.doc;
  if (!doc || !doc.fp) return bridge.toast(tr('Open a PDF first', '请先打开 PDF'));
  const dialog = el('dialog', 'kg-dialog');
  dialog.id = 'knowledge-map';
  dialog.setAttribute('aria-label', tr('Knowledge map', '知识导图'));
  const bar = el('header', 'kg-bar');
  const body = el('div', 'kg-body');
  const frame = el('div', 'kg-frame');
  const graph = el('div', 'kg-graph');
  const details = el('section', 'kg-details');
  const stats = el('span', 'kg-stats');
  const error = el('div', 'kg-error');
  error.setAttribute('role', 'alert');
  frame.append(graph);
  body.append(frame, details);
  dialog.append(bar, error, body);
  document.body.append(dialog);
  const stop = on('state:doc', ({ doc: d }) => {
    if (d?.id !== doc.id || d?.fp !== doc.fp) dialog.close();
  });
  dialog.addEventListener('close', () => { stop(); dialog.remove(); }, { once: true });
  dialog.showModal();
  const current = () => dialog.open && bridge.doc?.id === doc.id && bridge.doc?.fp === doc.fp;
  let data = { nodes: [], edges: [], revision: 0 };
  let selected = null;
  let stars = true;
  let isolated = false;
  let focused = false;
  let busy = false;
  const types = { concept: tr('Concept', '概念'), method: tr('Method', '方法'),
    author: tr('Author’s thesis', '作者观点'), supplement: tr('Supplement', '书外补充') };
  const relations = { requires: tr('Prerequisite for', '是其先修'), applies: tr('Applies', '应用'),
    related: tr('Related', '相关'), contrasts: tr('Contrasts', '对比') };
  const stages = [tr('Unstudied', '未学'), tr('Learned', '已学'), tr('Reviewed', '已复习')];
  const search = el('input', 'kg-search');
  search.placeholder = tr('Find a concept or alias', '查找知识点或别名');
  search.setAttribute('aria-label', search.placeholder);
  search.oninput = () => { focused = false; draw(); };
  const mode = button('', () => {
    if (!focused) stars = !stars;
    focused = false;
    draw();
    graph.querySelector('[aria-pressed=true]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, 'kg-mode');
  const filter = button(tr('Isolated', '孤立点'), () => { focused = false; isolated = !isolated; draw(); }, 'kg-isolated');
  const focus = button(tr('Neighbors', '关联视图'), () => {
    focused = !focused;
    isolated = false;
    search.value = '';
    draw();
    showCard();
    graph.querySelector('[aria-pressed=true]')?.scrollIntoView({ block: 'nearest', inline: 'center' });
  }, 'kg-focus');
  bar.append(el('strong', '', tr('Knowledge map', '知识导图')), stats, search, mode, focus, filter,
    button(tr('AI Generate', 'Agent 构图'), () => inspect(null, true), 'kg-ai-trigger'),
    button(tr('Initialize PDF', 'PDF 初始化'), () => inspect(), 'kg-scan'),
    button(tr('+ Concept', '＋ 知识点'), () => edit(), 'kg-add'),
    button(tr('Close', '关闭'), () => dialog.close(), 'kg-close'));

  async function change(op, fields = {}) {
    if (busy || !current()) return;
    busy = true;
    error.textContent = '';
    body.inert = true;
    bar.inert = true;
    try {
      const res = await apiPost('/api/knowledge', { ...fields, doc: doc.id, fp: doc.fp, revision: data.revision, op });
      if (!current()) return;
      data = res;
      if (op === 'skip' || op === 'restore') return true;
      selected = data.nodes.find(n => n.id === res.selected) || data.nodes[0];
      if (op === 'add') { isolated = focused = false; search.value = ''; }
      if (!selected) focused = false;
      draw();
      showCard();
      if (op === 'add') graph.querySelector('[aria-pressed=true]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    } catch (err) {
      error.textContent = err.message;
    } finally {
      bar.inert = body.inert = false;
      busy = false;
    }
  }

  function follow(id) {
    selected = data.nodes.find(n => n.id === id);
    search.value = '';
    isolated = false;
    draw();
    showCard();
    graph.querySelector('[aria-pressed=true]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }

  function drawFocus() {
    const around = neighborhood(data.edges, selected.id);
    const groups = [[], [], []];
    for (const n of data.nodes) {
      const neighbor = around.get(n.id);
      if (neighbor) groups[neighbor.side + 1].push(n);
    }
    const labels = [tr('Prerequisites', '先修知识'), tr('Related', '其他关联'), tr('Next concepts', '后续知识')];
    const center = el('div', 'kg-hub');
    center.append(star(selected), el('strong', '', selected.name), el('small', '', stages[selected.stage]));
    graph.append(center);
    if (!around.size) {
      graph.append(el('p', 'kg-empty', tr('No confirmed connections yet.', '尚未确认与其他知识点的关系。')));
      return;
    }
    const columns = el('div', 'kg-neighbors');
    for (const [i, nodes] of groups.entries()) {
      if (!nodes.length) continue;
      const group = el('section');
      group.append(el('h3', '', labels[i] + ' · ' + nodes.length));
      for (const n of nodes) {
        const b = button('', () => follow(n.id), 'kg-neighbor');
        const kinds = around.get(n.id).links.map(link => {
          if (link.relation === 'requires') return link.incoming
            ? tr('Prerequisite', '先修') : tr('Next concept', '后续');
          if (link.relation === 'applies' && !link.incoming) return tr('Applied by center', '被中心知识点应用');
          return relations[link.relation];
        });
        b.append(el('strong', '', n.name), el('small', '', kinds.join(' · ') + ' · ' + stages[n.stage]));
        group.append(b);
      }
      columns.append(group);
    }
    graph.append(columns);
    frame.scrollTop = 0;
  }

  function draw() {
    const { nodes, edges } = data;
    const connected = new Set(edges.flatMap(e => [e.source, e.target]));
    const term = search.value.trim().toLowerCase();
    const visible = nodes.filter(n => (!isolated || !connected.has(n.id))
      && (n.name + ' ' + n.aliases).toLowerCase().includes(term));
    if (!visible.includes(selected) && !details.querySelector('.kg-form [name=name]')) {
      selected = visible[0];
      showCard();
    }
    const rank = ranks(nodes, edges);
    const ordered = new Map();
    const cols = Math.max(2, Math.ceil(Math.sqrt(visible.length * 1.3)));
    const counts = new Map();
    mode.textContent = stars ? tr('Show route', '学习路线') : tr('Show stars', '切换星图');
    filter.setAttribute('aria-pressed', isolated);
    stats.textContent = nodes.filter(n => n.stage).length + '/' + nodes.length + tr(' learned', ' 已学');
    focus.disabled = !selected;
    focus.setAttribute('aria-pressed', focused);
    frame.classList.toggle('kg-stars', stars && !focused);
    graph.classList.toggle('kg-focused', focused);
    graph.replaceChildren();
    graph.style.width = graph.style.height = '';
    if (focused && selected) {
      mode.textContent = stars ? tr('Show stars', '切换星图') : tr('Show route', '学习路线');
      frame.setAttribute('aria-label', tr('Neighbors', '关联视图'));
      drawFocus();
      return;
    }
    frame.setAttribute('aria-label', stars ? tr('Stars', '星图') : tr('Route', '路线图'));
    if (!visible.length) {
      graph.append(el('p', 'kg-empty', nodes.length ? tr('No matching concepts', '没有匹配的知识点')
        : tr('Initialize this PDF to review suggestions, or add a concept from the current page.', '先初始化 PDF 审核候选，或从当前页直接添加知识点。')));
      return;
    }
    let width = 0, height = 0;
    for (const [i, n] of visible.entries()) {
      const col = stars ? i % cols : rank.get(n.id);
      const row = counts.get(col) || 0;
      counts.set(col, row + 1);
      const x = 97 + col * (stars ? 178 : 220);
      const y = 69 + row * (stars ? 122 : 90) + (stars && col % 2 ? 35 : 0);
      ordered.set(n.id, { x, y });
      width = Math.max(width, x + 97);
      height = Math.max(height, y + 72);
    }
    graph.style.width = width + 'px';
    graph.style.height = height + 'px';
    const lines = svg('svg', { width, height, 'aria-hidden': true });
    const arrow = svg('marker', { id: 'kg-arrow', viewBox: '0 0 10 10', refX: 9, refY: 5,
      markerWidth: 7, markerHeight: 7, orient: 'auto', markerUnits: 'userSpaceOnUse' });
    arrow.append(svg('path', { d: 'M0 0 L10 5 L0 10Z', fill: 'currentColor' }));
    lines.append(arrow);
    for (const e of edges) {
      const a = ordered.get(e.source), b = ordered.get(e.target);
      if (!a || !b || (!stars && e.relation !== 'requires')) continue;
      const dx = stars ? 0 : 78;
      const path = svg('path', { d: 'M' + (a.x + dx) + ' ' + a.y + ' L' + (b.x - dx) + ' ' + b.y,
        stroke: 'currentColor', 'stroke-width': e.weight * 1.3, opacity: 0.24 + e.weight * 0.16 });
      if (!stars) path.setAttribute('marker-end', 'url(#kg-arrow)');
      if (e.relation !== 'requires') path.setAttribute('stroke-dasharray', '5 4');
      lines.append(path);
    }
    graph.append(lines);
    for (const n of visible) {
      const b = button('', () => { selected = n; draw(); showCard(); }, 'kg-node');
      const { x, y } = ordered.get(n.id);
      b.style.left = x + 'px';
      b.style.top = y + 'px';
      b.dataset.stage = n.stage;
      b.dataset.origin = n.origin;
      b.setAttribute('aria-pressed', n.id === selected?.id);
      b.title = n.name + ' · ' + stages[n.stage];
      if (stars) b.append(star(n));
      b.append(el('span', '', n.name));
      if (!stars) b.append(el('small', '', stages[n.stage]));
      graph.append(b);
    }
  }

  function edit(node = {}, seed = {}) {
    details.replaceChildren();
    const form = el('form', 'kg-form');
    details.scrollTop = 0;
    const sample = node.id ? node : seed;
    form.append(el('h3', '', node.id ? tr('Edit concept', '编辑知识点') : tr('New concept', '新知识点')));
    const name = field(form, tr('Name', '名称'), 'name', sample.name);
    name.required = true;
    name.maxLength = 100;
    const type = field(form, tr('Type', '类型'), 'origin', sample.origin || 'concept', types);
    field(form, tr('Aliases, separated by commas', '别名，用逗号分隔'), 'aliases', sample.aliases);
    const summary = field(form, tr('Explanation or external source', '解释或书外来源'), 'summary', sample.summary);
    const page = field(form, tr('PDF page', 'PDF 页码'), 'page', sample.page || bridge.page);
    page.type = 'number';
    page.min = 1;
    page.max = bridge.pageCount;
    const quote = field(form, tr('Evidence from this page', '本页原文依据'), 'quote', sample.quote);
    let bbox = sample.bbox || null;
    const tray = M1State.trayItems.find(t => t.selected !== false);
    const use = button(tr('Use first checked excerpt or crop', '引用首个勾选的文字或截图'), () => {
      page.value = tray.page;
      quote.value = tray.quote || '';
      bbox = tray.bbox || null;
      anchor.textContent = bbox ? tr('Area attached', '已关联截图区域') : '';
    });
    const anchor = el('small', '', bbox ? tr('Area attached', '已关联截图区域') : '');
    page.oninput = () => { bbox = null; anchor.textContent = ''; };
    type.onchange = () => {
      const external = type.value === 'supplement';
      summary.required = external;
      page.required = !external;
      page.disabled = quote.disabled = external;
      use.hidden = external || !tray;
      anchor.hidden = external;
    };
    type.onchange();
    const save = el('button', 'kg-save', tr('Save concept', '保存知识点'));
    save.type = 'submit';
    form.append(use, anchor, save, button(tr('Cancel', '取消'), seed.candidate ? () => inspect() : showCard));
    form.onsubmit = e => {
      e.preventDefault();
      change(node.id ? 'edit' : 'add', { ...Object.fromEntries(new FormData(form)), id: node.id || '', bbox, candidate: seed.candidate || '' });
    };
    details.append(form);
    name.focus();
  }

  async function syncGraph() {
    if (!current()) return data;
    const res = await apiPost('/api/knowledge', { doc: doc.id, fp: doc.fp, op: 'read' });
    if (!current()) return data;
    data = res;
    if (selected) selected = data.nodes.find(n => n.id === selected.id) || data.nodes[0];
    draw();
    return data;
  }

  function inspect(node = null, autoOpenAi = false) {
    inspectBook({ doc, node, data, sync: syncGraph, autoOpenAi, details, current, error, edit, jump, change, showCard, el, button });
  }

  function jump(n) {
    if (!current()) return;
    dialog.close();
    bridge.locateEvidence(n);
  }

  function showCard() {
    details.replaceChildren();
    details.scrollTop = 0;
    const n = selected;
    if (!n) {
      details.append(el('h3', '', tr('Learning progress', '学习进度')),
        el('p', '', tr('An outline means unstudied. Learning fills half the star, review fills it completely. Record later mentions to increase its brightness.',
          '空心表示未学习，学完半填，复习后填满。之后每次确认再次提及，星光增强一档，最多四档。')));
      return;
    }
    details.append(el('small', '', types[n.origin]), el('h2', '', n.name),
      el('p', '', stages[n.stage] + ' · ' + tr('Mentions ', '再次提及 ') + n.mentions));
    const summary = el('div', 'kg-summary');
    renderMdMathInto(summary, n.summary);
    details.append(summary);
    if (n.quote) details.append(el('blockquote', '', n.quote));
    if (n.page) details.append(button(tr('Open page ', '回到第 ') + n.page + tr('', ' 页'), () => jump(n), 'kg-jump'));
    for (const hit of n.evidence || []) {
      const row = el('div', 'kg-connection');
      row.append(button(roleName(hit.role) + ' · p.' + hit.page, () => jump(hit), 'kg-source'),
        el('small', '', hit.quote),
        button(tr('Unpin source', '移除依据'), () => change('unpin', { ...hit, id: n.id }), 'kg-unpin'));
      details.append(row);
    }
    details.append(button(tr('Find in book', '反查课本'), () => inspect(n), 'kg-lookup'));
    details.append(button([tr('Mark learned', '标记学完'), tr('Finish review', '完成复习'), tr('Record mention', '记录再次提及')][n.stage],
      () => change(['learn', 'review', 'mention'][n.stage], { id: n.id }), 'kg-progress'));
    details.append(button(tr('Edit', '编辑'), () => edit(n)), button(tr('Remove', '移除'), e => {
      e.target.replaceWith(button(tr('Confirm removal with links', '确认移除知识点及其连线'), () => change('remove', { id: n.id })));
    }));
    details.append(el('h3', '', tr('Connections', '关系')));
    const names = new Map(data.nodes.map(it => [it.id, it.name]));
    for (const edge of data.edges.filter(e => e.source === n.id || e.target === n.id)) {
      const row = el('div', 'kg-connection');
      const other = edge.source === n.id ? edge.target : edge.source;
      row.append(button(names.get(edge.source) + ' → ' + names.get(edge.target), () => follow(other), 'kg-follow'),
        el('small', '', relations[edge.relation] + ' · ' + edge.weight + '/3 ' + edge.reason),
        button(tr('Unlink', '移除关系'), () => change('unlink', edge)));
      details.append(row);
    }
    names.delete(n.id);
    if (!names.size) return;
    const form = el('form', 'kg-form');
    field(form, tr('This concept is', '当前知识点与目标的关系'), 'relation', 'requires', relations);
    field(form, tr('Target', '目标知识点'), 'target', names.keys().next().value, Object.fromEntries(names));
    field(form, tr('Strength', '联系程度'), 'weight', 2, {1: tr('Weak', '弱'), 2: tr('Medium', '中'), 3: tr('Strong', '强')});
    field(form, tr('Reason', '依据'), 'reason', '');
    form.append(el('button', 'kg-link', tr('Save connection', '保存关系')));
    form.onsubmit = e => {
      e.preventDefault();
      const values = Object.fromEntries(new FormData(form));
      change('link', { ...values, source: n.id, weight: Number(values.weight) });
    };
    details.append(form);
  }

  await change('read');
  if (initialize && current() && !error.textContent) inspect();
}
