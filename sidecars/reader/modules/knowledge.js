// A local map is scoped to one reader session and one PDF fingerprint.
import { inspectBook, roleName } from './book-index.js';
export { candidates, lookup } from './book-index.js';
import { apiPost } from './api.js';
import { M1State, tr } from './state.js';
import { on } from './bus.js';
import { renderMdMathInto } from './md-math.js';

function el(tag, cls = '', text = '') {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text) node.textContent = text;
  return node;
}

function button(text, click, cls = '') {
  const b = el('button', cls, text);
  b.type = 'button';
  b.addEventListener('click', click);
  return b;
}

function field(parent, label, key, value, options) {
  const wrap = el('label', 'kg-field');
  wrap.append(el('span', 'kg-field-label', label));
  const input = el(options ? 'select' : ['quote', 'summary'].includes(key) ? 'textarea' : 'input');
  input.name = key;
  if (options) for (const [id, text] of Object.entries(options)) input.add(new Option(text, id));
  input.value = value ?? '';
  wrap.append(input);
  parent.append(wrap);
  return input;
}

function svg(tag, attrs = {}) {
  const shape = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [name, value] of Object.entries(attrs)) shape.setAttribute(name, String(value));
  return shape;
}

function createStarDefs() {
  const host = svg('svg', { class: 'kg-defs', width: 0, height: 0, 'aria-hidden': 'true' });
  const defs = svg('defs');
  const radial = (id, stops) => {
    const g = svg('radialGradient', { id, cx: '50%', cy: '50%', r: '50%' });
    for (const [offset, color, opacity] of stops) {
      g.append(svg('stop', { offset, 'stop-color': color, 'stop-opacity': opacity }));
    }
    return g;
  };
  defs.append(
    radial('kg-corona-s1', [
      ['0%', '#a5f3fc', '0.52'],
      ['38%', '#38bdf8', '0.24'],
      ['72%', '#0ea5e9', '0.07'],
      ['100%', '#0ea5e9', '0'],
    ]),
    radial('kg-corona-s2', [
      ['0%', '#ffffff', '0.78'],
      ['24%', '#a5f3fc', '0.48'],
      ['56%', '#38bdf8', '0.2'],
      ['84%', '#6366f1', '0.05'],
      ['100%', '#6366f1', '0'],
    ]),
    radial('kg-corona-s3', [
      ['0%', '#fffbeb', '0.9'],
      ['22%', '#bae6fd', '0.58'],
      ['52%', '#67e8f9', '0.26'],
      ['80%', '#a78bfa', '0.09'],
      ['100%', '#a78bfa', '0'],
    ]),
  );
  host.append(defs);
  return host;
}

function star(node, size = 72) {
  const mentions = Math.min(node.mentions || 0, 4);
  const stage = Number(node.stage || 0);
  const icon = svg('svg', {
    viewBox: '0 0 120 120', width: size, height: size,
    class: `kg-star-svg kg-star-s${stage}`, 'aria-hidden': 'true',
  });
  const cx = 60, cy = 60;
  const starPath = 'M60 36 Q62.3 55.7 84 60 Q62.3 64.3 60 84 Q57.7 64.3 36 60 Q57.7 55.7 60 36 Z';

  if (stage >= 1) {
    const coronaId = stage === 1 ? 'kg-corona-s1' : mentions >= 3 ? 'kg-corona-s3' : 'kg-corona-s2';
    const coronaR = stage === 1 ? 38 : 46 + mentions * 3;
    icon.append(svg('circle', {
      cx, cy, r: coronaR, fill: `url(#${coronaId})`, class: 'kg-star-corona',
    }));

    // Outward-radiating light pulse ring(s)
    const ringColor = stage >= 2 && mentions >= 3 ? '#fef08a' : '#7dd3fc';
    icon.append(svg('circle', {
      cx, cy, r: 16, fill: 'none', stroke: ringColor, 'stroke-width': stage >= 2 ? 1.4 : 1.1,
      class: 'kg-star-ring kg-ring-1',
    }));
    if (stage >= 2) {
      icon.append(svg('circle', {
        cx, cy, r: 16, fill: 'none', stroke: '#bae6fd', 'stroke-width': 1,
        class: 'kg-star-ring kg-ring-2',
      }));
    }

    // Tapered outward starlight diffraction rays
    const rays = svg('g', { class: 'kg-star-rays' });
    const mainReach = stage === 1 ? 36 : 44 + mentions * 3.5;
    const diagReach = stage === 1 ? 23 : 30 + mentions * 2.8;
    const wMain = stage === 1 ? 1.4 : 1.9 + mentions * 0.15;
    const wDiag = stage === 1 ? 0.9 : 1.25;
    const rayFill = stage >= 2 && mentions >= 3 ? '#fef9c3' : '#ccf4ff';
    // Cardinal N/S and E/W tapered flare spikes
    rays.append(
      svg('path', {
        d: `M${cx} ${cy - mainReach} L${cx + wMain} ${cy} L${cx} ${cy + mainReach} L${cx - wMain} ${cy} Z`,
        fill: rayFill, opacity: stage === 1 ? 0.42 : 0.72 + mentions * 0.05,
      }),
      svg('path', {
        d: `M${cx - mainReach} ${cy} L${cx} ${cy - wMain} L${cx + mainReach} ${cy} L${cx} ${cy + wMain} Z`,
        fill: rayFill, opacity: stage === 1 ? 0.42 : 0.72 + mentions * 0.05,
      }),
    );
    // Diagonal 45° secondary radiating rays
    const dOff = diagReach * 0.707;
    const dW = wDiag * 0.707;
    rays.append(
      svg('path', {
        d: `M${(cx - dOff).toFixed(1)} ${(cy - dOff).toFixed(1)} L${(cx + dW).toFixed(1)} ${(cy - dW).toFixed(1)} L${(cx + dOff).toFixed(1)} ${(cy + dOff).toFixed(1)} L${(cx - dW).toFixed(1)} ${(cy + dW).toFixed(1)} Z`,
        fill: '#93e5ff', opacity: stage === 1 ? 0.24 : 0.46 + mentions * 0.05,
      }),
      svg('path', {
        d: `M${(cx + dOff).toFixed(1)} ${(cy - dOff).toFixed(1)} L${(cx + dW).toFixed(1)} ${(cy + dW).toFixed(1)} L${(cx - dOff).toFixed(1)} ${(cy + dOff).toFixed(1)} L${(cx - dW).toFixed(1)} ${(cy - dW).toFixed(1)} Z`,
        fill: '#93e5ff', opacity: stage === 1 ? 0.24 : 0.46 + mentions * 0.05,
      }),
    );
    icon.append(rays);
  }

  if (node.origin === 'supplement') {
    icon.append(svg('circle', {
      cx, cy, r: 28, fill: 'none', stroke: '#fbbf24',
      'stroke-width': 1.2, 'stroke-dasharray': '3.5 4', opacity: 0.62,
    }));
  }

  icon.append(svg('path', { d: starPath, stroke: 'currentColor', fill: 'none', 'stroke-width': 1.8, 'stroke-linejoin': 'round' }));
  if (stage === 0) {
    icon.append(svg('circle', { cx, cy, r: 2.2, fill: 'currentColor', opacity: 0.45 }));
  } else {
    const fill = svg('path', { d: starPath, fill: 'currentColor' });
    if (stage === 1) fill.style.clipPath = 'inset(50% 0 0)';
    icon.append(fill);
    if (stage >= 2) {
      const core = 'M60 46 Q61.2 57.6 74 60 Q61.2 62.4 60 74 Q58.8 62.4 46 60 Q58.8 57.6 60 46 Z';
      icon.append(svg('path', { d: core, fill: '#ffffff', opacity: 0.92 }));
      icon.append(svg('circle', { cx, cy, r: 3.1, fill: '#ffffff' }));
      const sparkles = [[28, 30], [92, 28], [93, 90], [27, 89]];
      for (let i = 0; i < mentions; i += 1) {
        const [sx, sy] = sparkles[i];
        icon.append(svg('path', {
          d: `M${sx} ${sy - 4.8} L${sx + 1.2} ${sy - 1.2} L${sx + 4.8} ${sy} L${sx + 1.2} ${sy + 1.2} L${sx} ${sy + 4.8} L${sx - 1.2} ${sy + 1.2} L${sx - 4.8} ${sy} L${sx - 1.2} ${sy - 1.2} Z`,
          fill: mentions >= 3 ? '#fef9c3' : '#dcf7ff',
          class: `kg-sparkle kg-sp-${i + 1}`,
        }));
      }
    } else {
      icon.append(svg('circle', { cx, cy, r: 2.2, fill: '#e0f7ff', opacity: 0.9 }));
    }
    const glow = stage === 1 ? 6 : 10 + mentions * 3.5;
    const glowColor = stage >= 2 && mentions >= 3 ? 'rgba(254, 240, 138, 0.72)' : `rgba(125, 211, 252, ${stage === 1 ? 0.68 : 0.94})`;
    icon.style.filter = `drop-shadow(0 0 ${glow}px ${glowColor})`;
  }
  return icon;
}

function brandMark() {
  const icon = svg('svg', { viewBox: '0 0 24 24', width: 16, height: 16, class: 'kg-brand-ico', 'aria-hidden': 'true' });
  icon.append(svg('path', {
    d: 'M12 2 Q13.2 10.8 22 12 Q13.2 13.2 12 22 Q10.8 13.2 2 12 Q10.8 10.8 12 2 Z',
    fill: 'currentColor',
  }));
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

// Deterministic organic constellation layout for Star view.
function constellationLayout(visible, edges, rank) {
  const n = visible.length;
  const positions = new Map();
  if (!n) return { positions, width: 0, height: 0 };
  if (n === 1) {
    positions.set(visible[0].id, { x: 260, y: 185 });
    return { positions, width: 520, height: 370 };
  }
  if (n === 2) {
    positions.set(visible[0].id, { x: 185, y: 168 });
    positions.set(visible[1].id, { x: 435, y: 212 });
    return { positions, width: 620, height: 380 };
  }
  const indexOf = new Map(visible.map((node, i) => [node.id, i]));
  const degree = new Array(n).fill(0);
  const pairs = [];
  for (const e of edges) {
    const a = indexOf.get(e.source), b = indexOf.get(e.target);
    if (a === undefined || b === undefined || a === b) continue;
    degree[a] += 1;
    degree[b] += 1;
    pairs.push([a, b, e.weight || 2, e.relation === 'requires']);
  }
  const golden = Math.PI * (3 - Math.sqrt(5));
  const coords = visible.map((node, i) => {
    const connected = degree[i] > 0;
    const radius = (connected ? 85 : 155) + Math.sqrt(i + 0.6) * (connected ? 92 : 108);
    const angle = i * golden + (rank.get(node.id) || 0) * 0.42;
    return { x: Math.cos(angle) * radius * 1.24, y: Math.sin(angle) * radius * 0.86 };
  });
  if (n <= 240) {
    const minDist = 178;
    const iterations = n <= 60 ? 55 : 28;
    for (let iter = 0; iter < iterations; iter += 1) {
      const fx = new Array(n).fill(0);
      const fy = new Array(n).fill(0);
      for (let i = 0; i < n; i += 1) {
        for (let j = i + 1; j < n; j += 1) {
          let dx = coords[j].x - coords[i].x;
          let dy = coords[j].y - coords[i].y;
          const dist = Math.hypot(dx, dy) || 0.5;
          if (dist < minDist * 1.65) {
            const push = ((minDist * minDist) / (dist * dist)) * 18;
            const ux = dx / dist, uy = dy / dist;
            fx[i] -= ux * push; fy[i] -= uy * push;
            fx[j] += ux * push; fy[j] += uy * push;
          }
        }
      }
      for (const [a, b, weight, req] of pairs) {
        const dx = coords[b].x - coords[a].x;
        const dy = coords[b].y - coords[a].y;
        const dist = Math.hypot(dx, dy) || 1;
        const ideal = 205 - (weight - 1) * 14;
        const pull = (dist - ideal) * (0.045 + weight * 0.012);
        const ux = dx / dist, uy = dy / dist;
        fx[a] += ux * pull; fy[a] += uy * pull;
        fx[b] -= ux * pull; fy[b] -= uy * pull;
        if (req && dx < 60) {
          fx[a] -= 6;
          fx[b] += 6;
        }
      }
      for (let i = 0; i < n; i += 1) {
        fx[i] -= coords[i].x * 0.014;
        fy[i] -= coords[i].y * 0.018;
        const step = Math.hypot(fx[i], fy[i]);
        const cap = 26 * (1 - iter / (iterations + 12));
        if (step > cap && step > 0) {
          coords[i].x += (fx[i] / step) * cap;
          coords[i].y += (fy[i] / step) * cap;
        } else {
          coords[i].x += fx[i];
          coords[i].y += fy[i];
        }
      }
    }
  }
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const c of coords) {
    if (c.x < minX) minX = c.x;
    if (c.x > maxX) maxX = c.x;
    if (c.y < minY) minY = c.y;
    if (c.y > maxY) maxY = c.y;
  }
  const padX = 128, padY = 104;
  visible.forEach((node, i) => {
    positions.set(node.id, { x: Math.round(coords[i].x - minX + padX), y: Math.round(coords[i].y - minY + padY) });
  });
  return {
    positions,
    width: Math.max(540, Math.round(maxX - minX + padX * 2)),
    height: Math.max(380, Math.round(maxY - minY + padY * 2)),
  };
}

function routeLayout(visible, rank) {
  const columns = new Map();
  for (const n of visible) {
    const col = rank.get(n.id) || 0;
    if (!columns.has(col)) columns.set(col, []);
    columns.get(col).push(n);
  }
  const sortedCols = [...columns.keys()].sort((a, b) => a - b);
  const maxRows = Math.max(1, ...sortedCols.map(c => columns.get(c).length));
  const rowGap = 94, colGap = 248, topPad = 88, sidePad = 128;
  const totalHeight = Math.max(360, topPad + maxRows * rowGap + 56);
  const positions = new Map();
  const headers = [];
  sortedCols.forEach((colKey, idx) => {
    const items = columns.get(colKey);
    const x = sidePad + idx * colGap;
    const colHeight = (items.length - 1) * rowGap;
    const startY = topPad + Math.max(0, (totalHeight - topPad - 56 - colHeight) / 2);
    headers.push({ x, y: 34, stage: idx + 1, count: items.length });
    items.forEach((n, row) => {
      positions.set(n.id, { x, y: Math.round(startY + row * rowGap) });
    });
  });
  return {
    positions,
    headers,
    width: Math.max(520, sidePad * 2 + Math.max(0, sortedCols.length - 1) * colGap),
    height: totalHeight,
  };
}

function relationStroke(relation) {
  return {
    requires: '#64d2ff',
    applies: '#34d399',
    contrasts: '#fbbf24',
    related: '#94a3b8',
  }[relation] || '#94a3b8';
}

function weightDots(weight) {
  const w = Math.max(1, Math.min(3, Number(weight) || 2));
  return '●'.repeat(w) + '○'.repeat(3 - w);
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
  const stageWrap = el('div', 'kg-stage-wrap');
  const frame = el('div', 'kg-frame');
  const viewport = el('div', 'kg-viewport');
  const graph = el('div', 'kg-graph');
  const hud = el('div', 'kg-hud');
  const legend = el('div', 'kg-legend');
  const details = el('section', 'kg-details');
  const stats = el('span', 'kg-stats');
  const error = el('div', 'kg-error');
  error.setAttribute('role', 'alert');
  viewport.append(graph);
  frame.append(viewport);
  stageWrap.append(frame, legend, hud);
  body.append(stageWrap, details);
  dialog.append(createStarDefs(), bar, error, body);
  document.body.append(dialog);
  const stop = on('state:doc', ({ doc: d }) => {
    if (d?.id !== doc.id || d?.fp !== doc.fp) dialog.close();
  });
  let frameResize = null;
  dialog.addEventListener('close', () => {
    stop();
    frameResize?.disconnect();
    dialog.remove();
  }, { once: true });
  dialog.showModal();
  const current = () => dialog.open && bridge.doc?.id === doc.id && bridge.doc?.fp === doc.fp;
  let data = { nodes: [], edges: [], revision: 0 };
  let selected = null;
  let stars = true;
  let isolated = false;
  let focused = false;
  let busy = false;
  let canvasSize = { width: 0, height: 0 };
  let view = { x: 0, y: 0, scale: 1 };
  let userMoved = false;

  const types = {
    concept: tr('Concept', '概念'),
    method: tr('Method', '方法'),
    author: tr('Author’s thesis', '作者观点'),
    supplement: tr('Supplement', '书外补充'),
  };
  const relations = {
    requires: tr('Prerequisite for', '是其先修'),
    applies: tr('Applies', '应用'),
    related: tr('Related', '相关'),
    contrasts: tr('Contrasts', '对比'),
  };
  const stages = [tr('Unstudied', '未学'), tr('Learned', '已学'), tr('Reviewed', '已复习')];

  const brand = el('div', 'kg-brand');
  brand.append(brandMark(), el('strong', '', tr('Knowledge map', '知识导图')), stats);
  const search = el('input', 'kg-search');
  search.placeholder = tr('Search concepts…', '搜索知识点或别名…');
  search.setAttribute('aria-label', tr('Find a concept or alias', '查找知识点或别名'));
  search.oninput = () => { focused = false; userMoved = false; draw(); };

  const mode = button('', () => {
    if (!focused) stars = !stars;
    focused = false;
    userMoved = false;
    draw();
  }, 'kg-mode');
  const focus = button(tr('Neighbors', '关联'), () => {
    focused = !focused;
    isolated = false;
    search.value = '';
    userMoved = false;
    draw();
    showCard();
  }, 'kg-focus');
  const filter = button(tr('Isolated', '孤立点'), () => {
    focused = false;
    isolated = !isolated;
    userMoved = false;
    draw();
  }, 'kg-isolated');
  const scanBtn = button(tr('Initialize', '初始化'), () => inspect(), 'kg-scan');
  scanBtn.title = tr('Initialize PDF', 'PDF 初始化');
  const addBtn = button(tr('+ Concept', '＋ 知识点'), () => edit(), 'kg-add');
  const closeBtn = button('×', () => dialog.close(), 'kg-close');
  closeBtn.title = tr('Close (Esc)', '关闭 (Esc)');
  closeBtn.setAttribute('aria-label', tr('Close', '关闭'));

  const barTools = el('div', 'kg-bar-tools');
  barTools.append(search, mode, focus, filter, scanBtn, addBtn, closeBtn);
  bar.append(brand, barTools);

  // Floating zoom / fit HUD for Star & Route canvas
  const zoomOutBtn = button('−', () => zoomAt(view.scale / 1.2), 'kg-hud-btn');
  zoomOutBtn.title = tr('Zoom out', '缩小');
  const zoomLabel = button('100%', () => fitView(), 'kg-hud-scale');
  zoomLabel.title = tr('Fit to view', '适配视口');
  const zoomInBtn = button('+', () => zoomAt(view.scale * 1.2), 'kg-hud-btn');
  zoomInBtn.title = tr('Zoom in', '放大');
  const fitBtn = button(tr('Fit', '居中'), () => fitView(), 'kg-hud-btn kg-hud-fit');
  hud.append(zoomOutBtn, zoomLabel, zoomInBtn, fitBtn);

  function applyTransform() {
    if (focused || !canvasSize.width) {
      viewport.style.transform = '';
      hud.classList.add('hidden');
      return;
    }
    hud.classList.remove('hidden');
    viewport.style.transform = `translate(${Math.round(view.x)}px, ${Math.round(view.y)}px) scale(${view.scale.toFixed(3)})`;
    zoomLabel.textContent = `${Math.round(view.scale * 100)}%`;
  }

  function fitView() {
    if (focused || !canvasSize.width || !canvasSize.height) return applyTransform();
    const fw = frame.clientWidth || 720;
    const fh = frame.clientHeight || 520;
    const scale = Math.max(0.48, Math.min(1.12, Math.min((fw - 44) / canvasSize.width, (fh - 56) / canvasSize.height)));
    view.scale = scale;
    view.x = (fw - canvasSize.width * scale) / 2;
    view.y = (fh - canvasSize.height * scale) / 2;
    userMoved = false;
    applyTransform();
  }

  function zoomAt(nextScale, clientX, clientY) {
    if (focused || !canvasSize.width) return;
    const clamped = Math.max(0.45, Math.min(1.85, nextScale));
    const rect = frame.getBoundingClientRect();
    const cx = clientX !== undefined ? clientX - rect.left : rect.width / 2;
    const cy = clientY !== undefined ? clientY - rect.top : rect.height / 2;
    const ratio = clamped / view.scale;
    view.x = cx - (cx - view.x) * ratio;
    view.y = cy - (cy - view.y) * ratio;
    view.scale = clamped;
    userMoved = true;
    applyTransform();
  }

  // Drag-to-pan on empty canvas space + wheel zoom + double-click fit
  let drag = null;
  frame.addEventListener('pointerdown', e => {
    if (focused || e.button !== 0 || e.target.closest('.kg-node, button, input, select')) return;
    drag = { id: e.pointerId, sx: e.clientX, sy: e.clientY, vx: view.x, vy: view.y };
    frame.classList.add('is-dragging');
    try { frame.setPointerCapture(e.pointerId); } catch {}
  });
  frame.addEventListener('pointermove', e => {
    if (!drag || e.pointerId !== drag.id) return;
    view.x = drag.vx + (e.clientX - drag.sx);
    view.y = drag.vy + (e.clientY - drag.sy);
    userMoved = true;
    applyTransform();
  });
  const endDrag = e => {
    if (!drag || e.pointerId !== drag.id) return;
    drag = null;
    frame.classList.remove('is-dragging');
  };
  frame.addEventListener('pointerup', endDrag);
  frame.addEventListener('pointercancel', endDrag);
  frame.addEventListener('dblclick', e => {
    if (!focused && !e.target.closest('.kg-node')) fitView();
  });
  frame.addEventListener('wheel', e => {
    if (focused || !canvasSize.width) return;
    e.preventDefault();
    const factor = e.deltaY < 0 ? 1.1 : 1 / 1.1;
    zoomAt(view.scale * factor, e.clientX, e.clientY);
  }, { passive: false });
  if (typeof ResizeObserver !== 'undefined') {
    frameResize = new ResizeObserver(() => {
      if (!focused && !userMoved && canvasSize.width) fitView();
    });
    frameResize.observe(frame);
  }

  function renderLegend() {
    legend.replaceChildren();
    if (focused || !canvasSize.width) {
      legend.classList.add('hidden');
      return;
    }
    legend.classList.remove('hidden');
    if (stars) {
      for (const [cls, label] of [
        ['st-0', tr('Unstudied', '未学')],
        ['st-1', tr('Learned', '已学')],
        ['st-2', tr('Reviewed', '已复习')],
      ]) {
        const item = el('span', 'kg-leg-item');
        item.append(el('i', `kg-leg-dot ${cls}`), el('span', '', label));
        legend.append(item);
      }
    } else {
      legend.append(el('span', 'kg-leg-item', tr('Left → Right: Prerequisite learning path', '从左到右：按先修依赖排列的学习路线')));
    }
  }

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
      if (op === 'add' || op === 'accept_graph') { isolated = focused = false; search.value = ''; userMoved = false; }
      if (!selected) focused = false;
      draw();
      showCard();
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
  }

  function drawFocus() {
    canvasSize = { width: 0, height: 0 };
    const around = neighborhood(data.edges, selected.id);
    const groups = [[], [], []];
    for (const n of data.nodes) {
      const neighbor = around.get(n.id);
      if (neighbor) groups[neighbor.side + 1].push(n);
    }
    const labels = [tr('Prerequisites', '先修知识'), tr('Related', '其他关联'), tr('Next concepts', '后续知识')];
    const center = el('div', 'kg-hub');
    center.dataset.stage = selected.stage;
    center.append(star(selected, 56), el('strong', '', selected.name), el('small', '', stages[selected.stage]));
    graph.append(center);
    if (!around.size) {
      graph.append(el('p', 'kg-empty', tr('No confirmed connections yet.', '尚未确认与其他知识点的关系。')));
      applyTransform();
      renderLegend();
      return;
    }
    const columns = el('div', 'kg-neighbors');
    for (const [i, nodes] of groups.entries()) {
      if (!nodes.length) continue;
      const group = el('section');
      group.append(el('h3', '', labels[i] + ' · ' + nodes.length));
      for (const n of nodes) {
        const b = button('', () => follow(n.id), 'kg-neighbor');
        b.dataset.stage = n.stage;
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
    applyTransform();
    renderLegend();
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
    mode.textContent = stars ? tr('Route', '切换路线') : tr('Stars', '切换星图');
    mode.setAttribute('aria-pressed', 'false');
    filter.setAttribute('aria-pressed', String(isolated));
    stats.textContent = nodes.filter(n => n.stage).length + '/' + nodes.length + tr(' learned', ' 已学');
    focus.disabled = !selected;
    focus.setAttribute('aria-pressed', String(focused));
    frame.classList.toggle('kg-stars', stars && !focused);
    frame.classList.toggle('kg-route', !stars && !focused);
    graph.classList.toggle('kg-focused', focused);
    graph.classList.remove('kg-has-hover');
    graph.replaceChildren();
    graph.style.width = graph.style.height = '';

    if (focused && selected) {
      mode.textContent = stars ? tr('Stars', '返回星图') : tr('Route', '返回路线');
      frame.setAttribute('aria-label', tr('Neighbors', '关联视图'));
      drawFocus();
      return;
    }
    frame.setAttribute('aria-label', stars ? tr('Stars', '星图') : tr('Route', '路线图'));
    if (!visible.length) {
      canvasSize = { width: 0, height: 0 };
      const empty = el('div', 'kg-empty-wrap');
      empty.append(brandMark(), el('p', 'kg-empty', nodes.length
        ? tr('No matching concepts', '没有匹配的知识点')
        : tr('Initialize this PDF to review suggestions, or add a concept from the current page.', '点击「初始化」自动梳理全书候选，或点击「＋ 知识点」从当前页添加。')));
      graph.append(empty);
      applyTransform();
      renderLegend();
      return;
    }

    const layout = stars ? constellationLayout(visible, edges, rank) : routeLayout(visible, rank);
    const { positions: ordered, width, height } = layout;
    canvasSize = { width, height };
    graph.style.width = width + 'px';
    graph.style.height = height + 'px';

    if (!stars && layout.headers) {
      for (const h of layout.headers) {
        const cap = el('div', 'kg-stage-col-head', tr(`Stage ${h.stage}`, `第 ${h.stage} 阶段`));
        cap.style.left = h.x + 'px';
        cap.style.top = h.y + 'px';
        graph.append(cap);
      }
    }

    const lines = svg('svg', { width, height, 'aria-hidden': 'true' });
    const defs = svg('defs');
    const arrow = svg('marker', {
      id: 'kg-arrow', viewBox: '0 0 10 10', refX: 8.5, refY: 5,
      markerWidth: 7, markerHeight: 7, orient: 'auto', markerUnits: 'userSpaceOnUse',
    });
    arrow.append(svg('path', { d: 'M1 1.5 L9 5 L1 8.5 L2.8 5 Z', fill: 'currentColor' }));
    defs.append(arrow);
    const starArrow = svg('marker', {
      id: 'kg-star-arrow', viewBox: '0 0 10 10', refX: 5, refY: 5,
      markerWidth: 6.5, markerHeight: 6.5, orient: 'auto', markerUnits: 'userSpaceOnUse',
    });
    starArrow.append(svg('path', { d: 'M1 1.5 L8.5 5 L1 8.5 L3 5 Z', fill: '#7dd3fc' }));
    defs.append(starArrow);
    lines.append(defs);

    const nodeById = new Map(visible.map(n => [n.id, n]));
    const edgeEls = [];
    for (const [idx, e] of edges.entries()) {
      const a = ordered.get(e.source), b = ordered.get(e.target);
      if (!a || !b || (!stars && e.relation !== 'requires')) continue;
      let d;
      if (stars) {
        const dx = b.x - a.x, dy = b.y - a.y;
        const dist = Math.hypot(dx, dy) || 1;
        const curve = Math.min(44, dist * 0.14) * (idx % 2 ? 1 : -1);
        const mx = (a.x + b.x) / 2 - (dy / dist) * curve;
        const my = (a.y + b.y) / 2 + (dx / dist) * curve;
        if (e.relation === 'requires') {
          const midX = 0.25 * a.x + 0.5 * mx + 0.25 * b.x;
          const midY = 0.25 * a.y + 0.5 * my + 0.25 * b.y;
          const c1x = (a.x + mx) / 2, c1y = (a.y + my) / 2;
          const c2x = (mx + b.x) / 2, c2y = (my + b.y) / 2;
          d = `M${a.x} ${a.y} Q${c1x.toFixed(1)} ${c1y.toFixed(1)} ${midX.toFixed(1)} ${midY.toFixed(1)} Q${c2x.toFixed(1)} ${c2y.toFixed(1)} ${b.x} ${b.y}`;
        } else {
          d = `M${a.x} ${a.y} Q${mx.toFixed(1)} ${my.toFixed(1)} ${b.x} ${b.y}`;
        }
      } else {
        const x1 = a.x + 86, x2 = b.x - 86;
        const ctrl = Math.max(36, Math.abs(x2 - x1) * 0.44);
        d = `M${x1} ${a.y} C${x1 + ctrl} ${a.y}, ${x2 - ctrl} ${b.y}, ${x2} ${b.y}`;
      }
      const stroke = stars ? relationStroke(e.relation) : 'currentColor';
      const litEndpoints = (nodeById.get(e.source)?.stage || 0) > 0 || (nodeById.get(e.target)?.stage || 0) > 0;
      if (stars) {
        const aura = svg('path', {
          d, fill: 'none', class: 'kg-edge-glow',
          stroke, 'stroke-width': 4.5 + (e.weight || 2) * 1.4,
          'stroke-linecap': 'round', opacity: litEndpoints ? 0.16 : 0.08,
        });
        aura.dataset.source = e.source;
        aura.dataset.target = e.target;
        lines.append(aura);
        edgeEls.push(aura);
      }
      const path = svg('path', {
        d,
        fill: 'none',
        class: `kg-edge kg-edge-${e.relation}`,
        stroke,
        'stroke-width': (stars ? 1.2 : 1.35) + (e.weight || 2) * 0.55,
        'stroke-linecap': 'round',
        opacity: (stars ? 0.34 : 0.28) + (e.weight || 2) * 0.17,
      });
      path.dataset.source = e.source;
      path.dataset.target = e.target;
      if (!stars) path.setAttribute('marker-end', 'url(#kg-arrow)');
      else if (e.relation === 'requires') path.setAttribute('marker-mid', 'url(#kg-star-arrow)');
      if (e.relation !== 'requires') path.setAttribute('stroke-dasharray', e.relation === 'related' ? '3 5' : '6 4');
      lines.append(path);
      edgeEls.push(path);
      if (stars && e.relation === 'requires' && litEndpoints) {
        const flow = svg('path', {
          d, fill: 'none', class: 'kg-edge-flow',
          stroke: '#e0f7ff', 'stroke-width': 1.6, 'stroke-linecap': 'round',
          'stroke-dasharray': '7 29', opacity: 0.65,
        });
        flow.dataset.source = e.source;
        flow.dataset.target = e.target;
        lines.append(flow);
        edgeEls.push(flow);
      }
    }
    graph.append(lines);

    const nodeEls = new Map();
    const adjacent = new Map(visible.map(n => [n.id, new Set([n.id])]));
    for (const e of edges) {
      if (adjacent.has(e.source) && adjacent.has(e.target)) {
        adjacent.get(e.source).add(e.target);
        adjacent.get(e.target).add(e.source);
      }
    }

    function setHover(id) {
      graph.classList.toggle('kg-has-hover', Boolean(id));
      const lit = id ? adjacent.get(id) : null;
      for (const [nid, nodeEl] of nodeEls.entries()) {
        nodeEl.classList.toggle('is-lit', Boolean(lit && lit.has(nid)));
      }
      for (const edgeEl of edgeEls) {
        edgeEl.classList.toggle('is-lit', Boolean(id && (edgeEl.dataset.source === id || edgeEl.dataset.target === id)));
      }
    }

    for (const n of visible) {
      const b = button('', () => { selected = n; draw(); showCard(); }, 'kg-node');
      const { x, y } = ordered.get(n.id);
      b.style.left = x + 'px';
      b.style.top = y + 'px';
      b.dataset.stage = n.stage;
      b.dataset.mentions = Math.min(n.mentions || 0, 4);
      b.dataset.origin = n.origin;
      b.setAttribute('aria-pressed', String(n.id === selected?.id));
      b.title = `${n.name} · ${types[n.origin] || n.origin} · ${stages[n.stage]}`;
      if (stars) b.append(star(n, 74));
      b.append(el('span', 'kg-node-label', n.name));
      if (!stars) b.append(el('small', 'kg-node-sub', stages[n.stage]));
      b.addEventListener('mouseenter', () => setHover(n.id));
      b.addEventListener('mouseleave', () => setHover(null));
      graph.append(b);
      nodeEls.set(n.id, b);
    }

    if (!userMoved) fitView();
    else applyTransform();
    renderLegend();
  }

  function edit(node = {}, seed = {}) {
    details.replaceChildren();
    const form = el('form', 'kg-form kg-edit-form');
    details.scrollTop = 0;
    const sample = node.id ? node : seed;
    form.append(el('h3', 'kg-sec-title', node.id ? tr('Edit concept', '编辑知识点') : tr('New concept', '新知识点')));
    const name = field(form, tr('Name', '名称'), 'name', sample.name);
    name.required = true;
    name.maxLength = 100;
    const type = field(form, tr('Type', '类型'), 'origin', sample.origin || 'concept', types);
    field(form, tr('Aliases, separated by commas', '别名（逗号分隔）'), 'aliases', sample.aliases);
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
    }, 'kg-ghost-btn');
    const anchor = el('small', 'kg-anchor-note', bbox ? tr('Area attached', '已关联截图区域') : '');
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
    const actions = el('div', 'kg-form-actions');
    actions.append(button(tr('Cancel', '取消'), seed.candidate ? () => inspect() : showCard, 'kg-ghost-btn'), save);
    form.append(use, anchor, actions);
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

  function inspect(node = null) {
    inspectBook({ doc, node, data, sync: syncGraph, details, current, error, edit, jump, change, showCard, el, button });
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
      const emptyCard = el('div', 'kg-inspector-empty');
      emptyCard.append(
        brandMark(),
        el('h3', '', tr('Constellation Guide', '星图使用说明')),
        el('p', '', tr(
          'An outline star means unstudied. Learning fills half the star, review fills it completely. Record later mentions to brighten its glow.',
          '空心星表示未学习，标记学完后半亮，完成复习后全亮。之后每次记录再次提及，星辉递增一档（最多四档）。',
        )),
      );
      details.append(emptyCard);
      return;
    }

    const head = el('div', 'kg-card-head');
    const badge = el('span', 'kg-origin-pill', types[n.origin] || n.origin);
    badge.dataset.origin = n.origin;
    head.append(badge, el('h2', '', n.name));
    const stageMeta = el('p', 'kg-stage-meta', stages[n.stage] + ' · ' + tr('Mentions ', '再次提及 ') + n.mentions);
    const barTrack = el('div', 'kg-stage-bar');
    barTrack.dataset.stage = n.stage;
    barTrack.append(el('span'), el('span'), el('span'));
    head.append(stageMeta, barTrack);
    details.append(head);

    const actionRow = el('div', 'kg-card-actions');
    actionRow.append(
      button([tr('Mark learned', '标记学完'), tr('Finish review', '完成复习'), tr('Record mention', '记录再次提及')][n.stage],
        () => change(['learn', 'review', 'mention'][n.stage], { id: n.id }), 'kg-progress'),
      button(tr('Find in book', '反查'), () => inspect(n), 'kg-lookup'),
      button(tr('Edit', '编辑'), () => edit(n), 'kg-secondary-btn'),
      button(tr('Remove', '移除'), e => {
        e.target.replaceWith(button(tr('Confirm removal with links', '确认移除知识点及其连线'),
          () => change('remove', { id: n.id }), 'kg-danger-btn'));
      }, 'kg-danger-ghost'),
    );
    details.append(actionRow);

    if (n.summary) {
      const summary = el('div', 'kg-summary');
      renderMdMathInto(summary, n.summary);
      details.append(summary);
    } else {
      details.append(el('div', 'kg-summary'));
    }

    if (n.quote) {
      const sourceCard = el('div', 'kg-quote-card');
      sourceCard.append(el('blockquote', '', n.quote));
      if (n.page) sourceCard.append(button(tr('Open page ', '回到第 ') + n.page + tr('', ' 页'), () => jump(n), 'kg-jump'));
      details.append(sourceCard);
    } else if (n.page) {
      const pageRow = el('div', 'kg-page-row');
      pageRow.append(button(tr('Open page ', '回到第 ') + n.page + tr('', ' 页'), () => jump(n), 'kg-jump'));
      details.append(pageRow);
    }

    if (n.evidence?.length) {
      details.append(el('h3', 'kg-sec-title', tr('Pinned evidence', '已存依据') + ` · ${n.evidence.length}`));
      for (const hit of n.evidence) {
        const row = el('div', 'kg-connection kg-evidence-row');
        const top = el('div', 'kg-conn-top');
        top.append(
          button(roleName(hit.role) + ' · p.' + hit.page, () => jump(hit), 'kg-source'),
          button('×', () => change('unpin', { ...hit, id: n.id }), 'kg-unpin kg-icon-x'),
        );
        top.lastChild.title = tr('Unpin source', '移除依据');
        row.append(top, el('small', '', hit.quote));
        details.append(row);
      }
    }

    const relatedEdges = data.edges.filter(e => e.source === n.id || e.target === n.id);
    details.append(el('h3', 'kg-sec-title', tr('Connections', '关联关系') + (relatedEdges.length ? ` · ${relatedEdges.length}` : '')));
    const names = new Map(data.nodes.map(it => [it.id, it.name]));
    for (const edge of relatedEdges) {
      const row = el('div', 'kg-connection');
      const other = edge.source === n.id ? edge.target : edge.source;
      const top = el('div', 'kg-conn-top');
      top.append(
        button(names.get(edge.source) + ' → ' + names.get(edge.target), () => follow(other), 'kg-follow'),
        button('×', () => change('unlink', edge), 'kg-icon-x'),
      );
      top.lastChild.title = tr('Unlink', '移除关系');
      const meta = el('small', 'kg-conn-meta',
        `${relations[edge.relation]} · ${weightDots(edge.weight)}${edge.reason ? ' · ' + edge.reason : ''}`);
      row.append(top, meta);
      details.append(row);
    }

    names.delete(n.id);
    if (!names.size) return;
    const form = el('form', 'kg-form kg-link-form');
    form.append(el('div', 'kg-link-form-head', tr('Add connection', '建立新关系')));
    const pair = el('div', 'kg-form-grid');
    field(pair, tr('Relation', '关系类型'), 'relation', 'requires', relations);
    field(pair, tr('Strength', '强度'), 'weight', 2, { 1: tr('Weak', '弱'), 2: tr('Medium', '中'), 3: tr('Strong', '强') });
    form.append(pair);
    field(form, tr('Target', '目标知识点'), 'target', names.keys().next().value, Object.fromEntries(names));
    const reasonInput = field(form, tr('Reason', '关系依据'), 'reason', '');
    reasonInput.placeholder = tr('Optional note or proof…', '选填：推导或关联说明…');
    const submitBtn = el('button', 'kg-link', tr('Save connection', '保存关系'));
    submitBtn.type = 'submit';
    form.append(submitBtn);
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
