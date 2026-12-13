// A local map is scoped to one reader session and one PDF fingerprint.
import { inspectBook, roleName } from './book-index.js';
export { candidates, isBookIndexRunning, lookup } from './book-index.js';
import { apiPost } from './api.js';
import { M1State, tr } from './state.js';
import { on } from './bus.js';
import { renderMdMathInto } from './md-math.js';
import { masteryPanel } from './knowledge-mastery.js';
import {
  directedRelation, edgeTitle, editConnectionForm, relationDash, relationName, relationPicker, relationSentence,
} from './knowledge-links.js';
import { linkAssistant } from './knowledge-link-ai.js';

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
  const input = el(options ? 'select' : ['quote', 'summary', 'reason'].includes(key) ? 'textarea' : 'input');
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
      ['0%', '#a5f3fc', '0.44'],
      ['22%', '#38bdf8', '0.2'],
      ['46%', '#0ea5e9', '0.06'],
      ['72%', '#0ea5e9', '0'],
      ['100%', '#0ea5e9', '0'],
    ]),
    radial('kg-corona-s2', [
      ['0%', '#ffffff', '0.66'],
      ['18%', '#a5f3fc', '0.34'],
      ['42%', '#38bdf8', '0.13'],
      ['66%', '#6366f1', '0.03'],
      ['82%', '#6366f1', '0'],
      ['100%', '#6366f1', '0'],
    ]),
    radial('kg-corona-s3', [
      ['0%', '#fffbeb', '0.78'],
      ['18%', '#fef08a', '0.4'],
      ['40%', '#67e8f9', '0.16'],
      ['64%', '#a78bfa', '0.04'],
      ['82%', '#a78bfa', '0'],
      ['100%', '#a78bfa', '0'],
    ]),
    radial('kg-flare-cyan', [
      ['0%', '#ffffff', '0.85'],
      ['32%', '#bae6fd', '0.52'],
      ['70%', '#38bdf8', '0.16'],
      ['100%', '#38bdf8', '0'],
    ]),
    radial('kg-flare-gold', [
      ['0%', '#fffbeb', '0.92'],
      ['32%', '#fef08a', '0.56'],
      ['70%', '#67e8f9', '0.18'],
      ['100%', '#67e8f9', '0'],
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
  const coreGroup = svg('g', { class: 'kg-star-core-group' });

  if (stage >= 1) {
    const coronaId = stage === 1 ? 'kg-corona-s1' : mentions >= 3 ? 'kg-corona-s3' : 'kg-corona-s2';
    const coronaR = stage === 1 ? 48 : 54 + mentions * 2;
    icon.append(svg('circle', {
      cx, cy, r: coronaR, fill: `url(#${coronaId})`, class: 'kg-star-corona',
    }));

    const flareFill = stage >= 2 && mentions >= 3 ? 'url(#kg-flare-gold)' : 'url(#kg-flare-cyan)';
    const flarePath = 'M60 22 Q61.2 57.2 98 60 Q61.2 62.8 60 98 Q58.8 62.8 22 60 Q58.8 57.2 60 22 Z';
    icon.append(svg('path', {
      d: flarePath, fill: flareFill, class: 'kg-star-flare kg-flare-1',
    }));
    if (stage >= 2) {
      const diagFlare = 'M60 32 Q61 58.2 88 60 Q61 61.8 60 88 Q59 61.8 32 60 Q59 58.2 60 32 Z';
      icon.append(svg('path', {
        d: diagFlare, fill: flareFill, class: 'kg-star-flare kg-flare-2',
      }));
    }

    const rays = svg('g', { class: 'kg-star-rays' });
    const mainReach = stage === 1 ? 36 : 45 + mentions * 3.5;
    const diagReach = stage === 1 ? 23 : 30 + mentions * 2.8;
    const wMain = stage === 1 ? 1.4 : 1.9 + mentions * 0.15;
    const wDiag = stage === 1 ? 0.9 : 1.25;
    const rayFill = stage >= 2 && mentions >= 3 ? '#fef9c3' : '#ccf4ff';
    rays.append(
      svg('path', {
        d: `M${cx} ${cy - mainReach} L${cx + wMain} ${cy} L${cx} ${cy + mainReach} L${cx - wMain} ${cy} Z`,
        fill: rayFill, opacity: stage === 1 ? 0.45 : 0.76 + mentions * 0.05,
      }),
      svg('path', {
        d: `M${cx - mainReach} ${cy} L${cx} ${cy - wMain} L${cx + mainReach} ${cy} L${cx} ${cy + wMain} Z`,
        fill: rayFill, opacity: stage === 1 ? 0.45 : 0.76 + mentions * 0.05,
      }),
    );
    const dOff = diagReach * 0.707;
    const dW = wDiag * 0.707;
    rays.append(
      svg('path', {
        d: `M${(cx - dOff).toFixed(1)} ${(cy - dOff).toFixed(1)} L${(cx + dW).toFixed(1)} ${(cy - dW).toFixed(1)} L${(cx + dOff).toFixed(1)} ${(cy + dOff).toFixed(1)} L${(cx - dW).toFixed(1)} ${(cy + dW).toFixed(1)} Z`,
        fill: '#93e5ff', opacity: stage === 1 ? 0.26 : 0.5 + mentions * 0.05,
      }),
      svg('path', {
        d: `M${(cx + dOff).toFixed(1)} ${(cy - dOff).toFixed(1)} L${(cx + dW).toFixed(1)} ${(cy + dW).toFixed(1)} L${(cx - dOff).toFixed(1)} ${(cy + dOff).toFixed(1)} L${(cx - dW).toFixed(1)} ${(cy - dW).toFixed(1)} Z`,
        fill: '#93e5ff', opacity: stage === 1 ? 0.26 : 0.5 + mentions * 0.05,
      }),
    );
    coreGroup.append(rays);
  }

  coreGroup.append(svg('path', { d: starPath, stroke: 'currentColor', fill: 'none', 'stroke-width': 1.8, 'stroke-linejoin': 'round' }));
  if (stage === 0) {
    coreGroup.append(svg('circle', { cx, cy, r: 2.2, fill: 'currentColor', opacity: 0.45 }));
  } else {
    const fill = svg('path', { d: starPath, fill: 'currentColor' });
    if (stage === 1) fill.style.clipPath = 'inset(50% 0 0)';
    coreGroup.append(fill);
    if (stage >= 2) {
      const core = 'M60 46 Q61.2 57.6 74 60 Q61.2 62.4 60 74 Q58.8 62.4 46 60 Q58.8 57.6 60 46 Z';
      coreGroup.append(svg('path', { d: core, fill: '#ffffff', opacity: 0.94 }));
      coreGroup.append(svg('circle', { cx, cy, r: 3.1, fill: '#ffffff' }));
      const sparkles = [[28, 30], [92, 28], [93, 90], [27, 89]];
      for (let i = 0; i < mentions; i += 1) {
        const [sx, sy] = sparkles[i];
        coreGroup.append(svg('path', {
          d: `M${sx} ${sy - 4.8} L${sx + 1.2} ${sy - 1.2} L${sx + 4.8} ${sy} L${sx + 1.2} ${sy + 1.2} L${sx} ${sy + 4.8} L${sx - 1.2} ${sy + 1.2} L${sx - 4.8} ${sy} L${sx - 1.2} ${sy - 1.2} Z`,
          fill: mentions >= 3 ? '#fef9c3' : '#dcf7ff',
          class: `kg-sparkle kg-sp-${i + 1}`,
        }));
      }
    } else {
      coreGroup.append(svg('circle', { cx, cy, r: 2.2, fill: '#e0f7ff', opacity: 0.9 }));
    }
    const glow = stage === 1 ? 6 : 9 + mentions * 3;
    const glowColor = stage >= 2 && mentions >= 3 ? 'rgba(254, 240, 138, 0.72)' : `rgba(125, 211, 252, ${stage === 1 ? 0.65 : 0.92})`;
    coreGroup.style.filter = `drop-shadow(0 0 ${glow}px ${glowColor})`;
  }
  icon.append(coreGroup);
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
          const dx = coords[j].x - coords[i].x;
          const dy = coords[j].y - coords[i].y;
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
    headers.push({ x, y: 34, stage: colKey + 1, count: items.length });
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

// Route multiple relationships between the same pair along distinct straight
// lanes. Use a canonical normal so reversing an arrow doesn't merge two lines.
function starEdgePath(a, b, lane = 0) {
  const dx = b.x - a.x, dy = b.y - a.y;
  const length = Math.hypot(dx, dy) || 1;
  const gap = Math.min(16, length / 4);
  const ux = dx / length, uy = dy / length;
  const x = -uy * lane, y = ux * lane;
  const start = [a.x + x + ux * gap, a.y + y + uy * gap];
  const end = [b.x + x - ux * gap, b.y + y - uy * gap];
  return `M${start.join(' ')} L${(a.x + b.x) / 2 + x} ${(a.y + b.y) / 2 + y} L${end.join(' ')}`;
}

function edgeLanes(edges) {
  const groups = new Map();
  const offsets = new Map();
  for (const e of edges) {
    const key = [e.source, e.target].sort().join(':');
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(e);
  }
  for (const group of groups.values()) {
    group.forEach((e, i) => offsets.set(e, (i - (group.length - 1) / 2) * (e.source < e.target ? 6 : -6)));
  }
  return offsets;
}

const KG_DOCK_WIDTH_KEY = 'pdf_reader_kg_dock_width_pct';
const KG_STAR_NAMES_KEY = 'pdf_reader_kg_star_names';
const STAR_NAME_MODES = new Set(['always', 'hover', 'hidden']);

function loadStarNameMode() {
  try {
    const mode = window.localStorage?.getItem(KG_STAR_NAMES_KEY);
    if (STAR_NAME_MODES.has(mode)) return mode;
  } catch {}
  return 'always';
}
const KG_DEFAULT_WIDTH_PCT = 46;
const KG_MIN_WIDTH_PCT = 24;
const KG_MAX_WIDTH_PCT = 82;
let activePanel = null;

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

function loadDockWidthPct() {
  try {
    const raw = window.localStorage?.getItem(KG_DOCK_WIDTH_KEY);
    if (raw) {
      const n = Number(raw);
      if (Number.isFinite(n)) return clamp(n, KG_MIN_WIDTH_PCT, KG_MAX_WIDTH_PCT);
    }
  } catch {}
  return KG_DEFAULT_WIDTH_PCT;
}

function saveDockWidthPct(pct) {
  try {
    window.localStorage?.setItem(KG_DOCK_WIDTH_KEY, String(Math.round(pct * 10) / 10));
  } catch {}
}

export function isKnowledgeOpen() {
  return Boolean(activePanel?.isOpen());
}

export function closeKnowledge() {
  activePanel?.close();
}

export function cancelKnowledgeInteraction() {
  return activePanel?.cancelInteraction() || false;
}

export function focusKnowledgeSearch() {
  return activePanel?.focusSearch() || false;
}

export async function openKnowledge(initialize = false) {
  const bridge = window.__pdfReaderBridge;
  const doc = bridge.doc;
  if (!doc || !doc.fp) return bridge.toast(tr('Open a PDF first', '请先打开 PDF'));
  if (activePanel?.isOpen()) {
    if (activePanel.docId === doc.id && activePanel.fp === doc.fp) {
      if (initialize) activePanel.inspect();
      else activePanel.close();
      return;
    }
    activePanel.close({ documentChanged: true });
  }
  const stageEl = document.getElementById('stage');
  let docked = Boolean(stageEl && stageEl.clientWidth >= 640);
  let dockWidthPct = loadDockWidthPct();
  let preferredDockWidthPct = dockWidthPct;
  let ignoreCloses = 0;

  const dialog = el('dialog', 'kg-dialog');
  dialog.id = 'knowledge-map';
  dialog.setAttribute('aria-label', tr('Knowledge map', '知识导图'));
  // Native Enter activation repeats and may hit a different control after
  // choosing a link endpoint or saving a stage change moves focus.
  dialog.addEventListener('keydown', e => {
    if (!e.repeat || e.isComposing) return;
    if ((e.key === 'Enter' && e.target.matches('button, summary, input'))
        || (e.key === ' ' && e.target.matches('button, summary'))) e.preventDefault();
  }, true);
  const resizer = el('div', 'kg-resizer hidden');
  resizer.id = 'kg-resizer';
  resizer.setAttribute('role', 'separator');
  resizer.setAttribute('aria-orientation', 'vertical');
  resizer.setAttribute('aria-label', tr('Resize knowledge map sidebar', '拖动调整知识导图宽度'));
  resizer.tabIndex = 0;

  const controls = el('header', 'kg-controls');
  const bar = el('div', 'kg-bar');
  const actionBar = el('div', 'kg-action-bar');
  actionBar.setAttribute('role', 'group');
  actionBar.setAttribute('aria-label', tr('Map actions', '导图操作'));
  const actionStatus = el('p', 'kg-action-status', '');
  actionStatus.id = 'kg-action-status';
  actionStatus.setAttribute('role', 'status');
  const feedback = el('div', 'kg-action-feedback');
  feedback.hidden = true;
  feedback.append(actionStatus);
  controls.append(bar, actionBar, feedback);

  const body = el('div', 'kg-body');
  const stageWrap = el('div', 'kg-stage-wrap');
  const focusBanner = el('div', 'kg-focus-banner hidden');
  const frame = el('div', 'kg-frame');
  const viewport = el('div', 'kg-viewport');
  const graph = el('div', 'kg-graph');
  const hud = el('div', 'kg-hud');
  const peek = el('aside', 'kg-star-peek');
  peek.hidden = true;
  peek.id = 'kg-star-peek';
  peek.setAttribute('role', 'tooltip');
  const editor = el('dialog', 'kg-editor');
  const editorContent = el('div', 'kg-editor-content');
  const editorStatus = el('div', 'kg-editor-status');
  editorStatus.setAttribute('role', 'status');
  const editorError = el('div', 'kg-editor-error');
  editorError.setAttribute('role', 'alert');
  const editorFooter = el('div', 'kg-editor-footer');
  editor.append(editorStatus, editorError, editorContent, editorFooter);
  const sheetResizer = el('div', 'kg-sheet-resizer');
  sheetResizer.setAttribute('role', 'separator');
  sheetResizer.setAttribute('aria-orientation', 'horizontal');
  sheetResizer.setAttribute('aria-label', tr('Drag up or down to resize details panel', '上下拖动调整详情面板高度'));
  sheetResizer.title = tr('Drag up/down to resize (double-click to reset)', '上下拖动调整高度（双击重置）');
  sheetResizer.tabIndex = 0;
  const details = el('section', 'kg-details');
  const stats = el('span', 'kg-stats');
  const error = el('div', 'kg-error');
  error.setAttribute('role', 'alert');
  viewport.append(graph);
  frame.append(viewport, peek);
  stageWrap.append(focusBanner, frame, hud);
  body.append(stageWrap, sheetResizer, details);
  dialog.append(createStarDefs(), controls, error, body, editor);
  if (stageEl) stageEl.prepend(dialog, resizer);
  else document.body.append(dialog);

  let starMap = null;
  let positionPeek = () => {};
  let refreshStarPreview = () => {};
  let updateStarPointer = () => {};
  let previewLine = null;

  function applyDockWidth(pct) {
    if (!stageEl) return;
    const sw = stageEl.clientWidth || 0;
    let clamped = clamp(pct, KG_MIN_WIDTH_PCT, KG_MAX_WIDTH_PCT);
    if (sw > 0) {
      const drawerEl = document.getElementById('drawer');
      const drawerW = drawerEl && !drawerEl.classList.contains('hidden')
        ? (drawerEl.offsetWidth || 280) : 0;
      const notesEl = document.getElementById('notes-split');
      const notesW = notesEl && !notesEl.classList.contains('hidden') && !stageEl.classList.contains('split-vertical')
        ? (notesEl.offsetWidth || 0) : 0;
      const resizerW = 6;
      const minPdfW = sw >= 540 ? 220 : Math.max(140, Math.round(sw * 0.42));
      const maxDockPx = Math.max(120, sw - drawerW - notesW - resizerW - minPdfW);
      const minDockPx = Math.min(maxDockPx, sw >= 540 ? 290 : Math.round(sw * 0.45));
      const minPct = Math.min(KG_MAX_WIDTH_PCT, Math.max(KG_MIN_WIDTH_PCT, (minDockPx / sw) * 100));
      const maxPct = Math.min(KG_MAX_WIDTH_PCT, (maxDockPx / sw) * 100);
      clamped = maxPct >= minPct ? clamp(clamped, minPct, maxPct) : Math.max(15, maxPct);
    }
    dockWidthPct = clamped;
    stageEl.style.setProperty('--kg-dock-width', `${dockWidthPct.toFixed(1)}%`);
  }

  const stop = on('state:doc', ({ doc: d }) => {
    if (d?.id !== doc.id || d?.fp !== doc.fp) closePanel({ documentChanged: true });
  });
  const stopLayout = on('layout:sidebars', () => {
    if (docked && current()) applyDockWidth(preferredDockWidthPct);
  });
  let frameResize = null;
  let stageResize = null;
  dialog.addEventListener('close', () => {
    if (ignoreCloses > 0) {
      ignoreCloses -= 1;
      return;
    }
    if (editor.open) editor.close();
    linkAI.close();
    document.removeEventListener('pointerdown', closeToolsOutside);
    stop();
    stopLayout();
    frameResize?.disconnect();
    stageResize?.disconnect();
    resizer.remove();
    dialog.remove();
    if (activePanel?.dialog === dialog) {
      stageEl?.classList.remove('kg-dock-open');
      document.body.classList.remove('kg-resizing', 'kg-sheet-resizing');
      document.getElementById('btn-knowledge')?.classList.remove('active');
      activePanel = null;
      if (document.activeElement === document.body && bridge.doc?.id === doc.id && bridge.doc?.fp === doc.fp) {
        document.getElementById('btn-knowledge')?.focus({ preventScroll: true });
      }
    }
  });

  const current = () => dialog.open && bridge.doc?.id === doc.id && bridge.doc?.fp === doc.fp;
  let data = { nodes: [], edges: [], revision: 0 };
  let selected = null;
  let stars = true;
  let starNames = loadStarNameMode();
  let touchedStar = null;
  let isolated = false;
  let focused = false;
  let pendingOperation = null;
  const saveInFlight = () => pendingOperation !== null && pendingOperation !== 'read';
  dialog.addEventListener('cancel', e => {
    if (saveInFlight()) e.preventDefault();
  });
  let canvasSize = { width: 0, height: 0 };
  let view = { x: 0, y: 0, scale: 1 };
  let userMoved = false;
  let detailsOpen = false;
  const savedPositions = new Map();
  let starSize = null;
  let suppressClickId = null;
  let linkSource = '';
  let linkUndo = '';
  let draft = null;
  let leaveResults = null;
  let action = null;
  let statusMessage = '';
  const openEvidence = new Set();
  const linkAI = linkAssistant({
    doc, current, page: () => bridge.page, pageCount: () => bridge.pageCount,
    nodes: () => data.nodes, revision: () => data.revision, jump, setGraph: applyLinkGraph, el, button,
    onSettingsOpen: () => closeMenus(),
    onSettingsClose: () => aiTools.summary.focus({ preventScroll: true }),
  });

  function resetSheetHeight() {
    body.style.removeProperty('--kg-sheet-height');
  }

  function setDetailsOpen(open) {
    detailsOpen = Boolean(open);
    dialog.classList.toggle('kg-details-collapsed', !detailsOpen);
    if (!detailsOpen) resetSheetHeight();
    requestAnimationFrame(() => {
      if (current() && !focused && !userMoved && canvasSize.width) fitView();
    });
  }

  const types = {
    concept: tr('Concept', '概念'),
    method: tr('Method', '方法'),
    author: tr('Author’s thesis', '作者观点'),
    supplement: tr('Supplement', '书外补充'),
  };
  const stages = [tr('Unstudied', '未学'), tr('Learned', '已学'), tr('Reviewed', '已复习')];

  const brand = el('div', 'kg-brand');
  brand.append(brandMark(), el('strong', '', tr('Knowledge map', '知识导图')), stats);

  // Direct segmented switcher: Stars | Route (no buried dropdown).
  const viewSeg = el('div', 'kg-view-seg');
  viewSeg.setAttribute('role', 'group');
  viewSeg.setAttribute('aria-label', tr('Map view', '导图视图'));
  const starsBtn = button(tr('Stars', '星图'), () => {
    if (draft) return;
    resetAction();
    stars = true;
    focused = false;
    userMoved = false;
    draw();
  }, 'kg-mode-btn kg-mode-stars');
  const routeBtn = button(tr('Route', '路线图'), () => {
    if (draft) return;
    resetAction();
    stars = false;
    focused = false;
    userMoved = false;
    draw();
  }, 'kg-mode-btn kg-mode-route');
  viewSeg.append(starsBtn, routeBtn);

  function makeMenu(title, cls) {
    const root = el('details', 'kg-tools ' + cls);
    const summary = el('summary', 'kg-tools-trigger', title);
    const menu = el('div', 'kg-tools-menu');
    root.append(summary, menu);
    summary.addEventListener('click', e => { if (draft) e.preventDefault(); });
    root.addEventListener('focusout', e => {
      if (e.relatedTarget && !root.contains(e.relatedTarget)) root.open = false;
    });
    return { root, summary, menu };
  }

  // Lightweight display/filter menu (display preferences only, zero card mutations).
  const views = makeMenu(tr('Filter', '筛选'), 'kg-view-tools');
  const filterDot = el('span', 'kg-filter-dot');
  filterDot.setAttribute('aria-hidden', 'true');
  views.summary.append(filterDot);
  const filterBtn = button(tr('Unlinked cards only', '仅看未连线卡片'), () => {
    if (draft) return;
    resetAction();
    focused = false;
    isolated = !isolated;
    userMoved = false;
    draw();
    closeMenus(views.summary);
  }, 'kg-isolated');
  function changeStarNames(value) {
    starNames = value;
    touchedStar = null;
    try { window.localStorage?.setItem(KG_STAR_NAMES_KEY, value); } catch {}
    syncStarNames();
  }
  const nameToggle = button('', () => {
    changeStarNames(starNames === 'always' ? 'hidden' : 'always');
  }, 'kg-star-names-toggle');
  const namesGroup = el('div', 'kg-star-name-options');
  namesGroup.setAttribute('role', 'group');
  namesGroup.setAttribute('aria-label', tr('Star names', '知识点星名'));
  const nameChoices = {
    always: tr('Always show', '始终显示'),
    hover: tr('Show on hover', '悬停显示'),
    hidden: tr('Hide names', '隐藏名字'),
  };
  const nameButtons = new Map(Object.entries(nameChoices).map(([value, label]) => [
    value, button(label, () => {
      if (draft) return;
      changeStarNames(value);
      closeMenus(views.summary);
    }, 'kg-star-name-choice'),
  ]));
  namesGroup.append(el('span', 'kg-star-name-heading', tr('Star names', '星名')), ...nameButtons.values());
  views.menu.append(filterBtn, namesGroup);

  function syncStarNames() {
    frame.dataset.starNames = starNames;
    namesGroup.hidden = nameToggle.hidden = !stars || focused;
    nameToggle.textContent = starNames === 'always' ? tr('Hide names', '隐藏星名') : tr('Show names', '显示星名');
    nameToggle.title = tr('Star names · hover for details', '星名 · 悬停查看详情');
    for (const [value, control] of nameButtons) control.setAttribute('aria-pressed', String(value === starNames));
    for (const node of graph.querySelectorAll('.kg-node')) {
      if (!stars) node.title = node.dataset.nodeTitle;
      node.classList.toggle('is-touch-peek', stars && node.dataset.id === touchedStar);
    }
  }

  // Clean AI tools menu (global optional AI settings & full-book generation).
  const aiTools = makeMenu('Agent', 'kg-ai-tools');
  const aiBuildBtn = button(tr('Build map with Agent', 'Agent 生成知识图谱'), () => {
    closeMenus();
    inspect(null, true, aiTools.summary);
  }, 'kg-ai-build-btn');
  aiTools.menu.append(linkAI.label, aiBuildBtn);

  const menus = [views, aiTools];
  function closeMenus(restore) {
    for (const m of menus) m.root.open = false;
    for (const m of dialog.querySelectorAll('details.kg-card-more[open]')) m.open = false;
    restore?.focus({ preventScroll: true });
  }
  function closeToolsOutside(e) {
    if (!palette.hidden && !palette.contains(e.target) && !linkAction.contains(e.target)) dismissPalette();
    for (const m of menus) if (m.root.open && !m.root.contains(e.target)) m.root.open = false;
    for (const m of dialog.querySelectorAll('details.kg-card-more[open]')) {
      if (!m.contains(e.target)) m.open = false;
    }
  }
  document.addEventListener('pointerdown', closeToolsOutside);

  // Direct PDF Initialization button on top bar.
  const initBtn = button(tr('Initialize', '初始化'), () => {
    closeMenus();
    inspect(null, true, initBtn);
  }, 'kg-init-btn');
  initBtn.title = tr('Initialize PDF & build map', 'PDF 初始化与 Agent 建图');

  const dockBtn = button('', () => { setDocked(!docked); dockBtn.focus({ preventScroll: true }); }, 'kg-dock-toggle');
  const closeBtn = button('×', () => closePanel(), 'kg-close');
  closeBtn.title = tr('Close (Esc)', '关闭 (Esc)');
  closeBtn.setAttribute('aria-label', tr('Close', '关闭'));

  const addBtn = button(tr('+ New', '＋ 新建'), () => { resetAction(); edit({}, {}, addBtn); }, 'kg-add');
  addBtn.title = tr('New knowledge card', '新建知识卡片');

  const linkAction = button(tr('Link', '连线'), e => startLink(e.detail === 0), 'kg-action-link kg-connect');
  linkAction.title = tr('Choose a line, then click two stars', '选择线型，再依次点两颗星');
  linkAction.setAttribute('aria-expanded', 'false');
  linkAction.setAttribute('aria-controls', 'kg-relation-picker');
  const palette = relationPicker({ el, svg, button, choose: armLink });
  palette.id = 'kg-relation-picker';
  palette.classList.add('kg-link-palette');
  palette.hidden = true;
  palette.addEventListener('keydown', e => {
    if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) return;
    e.preventDefault();
    const choices = Array.from(palette.children);
    const step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -2, ArrowDown: 2 }[e.key];
    choices[(choices.indexOf(e.target) + step + choices.length) % choices.length].focus();
  });
  let presetSource = null;
  controls.append(palette);

  // Embedded search input in Row 2 (replaces floating canvas search bar).
  const searchWrap = el('div', 'kg-search-wrap');
  const search = el('input', 'kg-search');
  search.type = 'search';
  search.placeholder = tr('Search cards…', '搜索知识点…');
  search.setAttribute('aria-label', tr('Find a concept or alias', '查找知识点或别名'));
  const searchClear = button('×', () => {
    search.value = '';
    searchClear.hidden = true;
    focused = false;
    userMoved = false;
    draw();
    search.focus({ preventScroll: true });
  }, 'kg-search-clear');
  searchClear.hidden = true;
  searchClear.setAttribute('aria-label', tr('Clear search', '清除搜索'));
  search.oninput = () => {
    searchClear.hidden = !search.value;
    focused = false;
    userMoved = false;
    draw();
  };
  searchWrap.append(search, searchClear);

  const undoButton = button(tr('Undo link', '撤销连线'), () => {
    change('undo_link', { token: linkUndo }, linkAction);
  }, 'kg-link-undo');
  undoButton.hidden = true;
  const cancelActionBtn = button(tr('Cancel', '取消'), () => resetAction(true), 'kg-action-cancel');
  cancelActionBtn.hidden = true;
  feedback.append(cancelActionBtn, undoButton);

  const barActions = el('div', 'kg-bar-actions');
  barActions.append(viewSeg, views.root, initBtn);
  if (stageEl) barActions.append(dockBtn);
  barActions.append(closeBtn);
  bar.append(brand, barActions);
  actionBar.append(addBtn, linkAction, nameToggle, searchWrap, aiTools.root);

  // Keep live status text (#kg-action-status) outside lockedRegions so a pending save
  // stays visible and announced while interactive regions are inert.
  const lockedRegions = [bar, actionBar, cancelActionBtn, undoButton, body, palette, editorContent, editorFooter];

  function syncFeedback() {
    const busy = saveInFlight();
    const linking = Boolean(action?.kind === 'link');
    const show = busy || linking || Boolean(linkUndo) || Boolean(statusMessage);
    feedback.hidden = !show;
    cancelActionBtn.hidden = !linking || Boolean(draft);
    undoButton.hidden = !linkUndo || linking;
    if (!busy && !linking) {
      actionStatus.textContent = statusMessage || (linkUndo ? tr('Connection updated.', '连线已更新。') : '');
    }
  }

  function setDraft(next) {
    draft = next && { ...next, revision: data.revision };
    dialog.classList.toggle('kg-has-draft', Boolean(next));
    syncControls();
    syncFeedback();
    if (next) {
      closeMenus();
      dismissPalette();
    } else {
      if (editor.open) editor.close();
      editorContent.replaceChildren();
      editorFooter.replaceChildren();
      editorError.textContent = editorStatus.textContent = '';
    }
    refreshStarPreview();
  }

  // One native modal for new cards, inline card editing, existing edges and
  // delete confirmation. Keep its status visible even while a write is locked.
  function presentEditor(form, title, initial) {
    const actions = form.querySelector('.kg-form-actions');
    if (form.tagName === 'FORM') {
      form.id = 'kg-editor-form';
      actions.querySelector('[type=submit]').setAttribute('form', form.id);
    }
    editorFooter.replaceChildren(actions);
    editor.setAttribute('aria-label', title);
    editorStatus.textContent = editorError.textContent = '';
    editorContent.scrollTop = 0;
    if (!editor.open) editor.showModal();
    initial.focus({ preventScroll: true });
  }
  editor.addEventListener('cancel', e => {
    e.preventDefault();
    e.stopPropagation();
    if (!saveInFlight()) cancelInteraction();
  });

  function syncControls() {
    const hasDraft = Boolean(draft);
    graph.inert = hasDraft;
    search.disabled = addBtn.disabled = initBtn.disabled = starsBtn.disabled = routeBtn.disabled = filterBtn.disabled = hasDraft;
    searchClear.disabled = hasDraft;
    nameToggle.disabled = linkAction.disabled = hasDraft;
    linkAction.setAttribute('aria-pressed', String(action?.kind === 'link'));
    linkAI.label.disabled = aiBuildBtn.disabled = undoButton.disabled = hasDraft;
    starsBtn.setAttribute('aria-pressed', String(stars && !focused));
    routeBtn.setAttribute('aria-pressed', String(!stars && !focused));
    filterDot.hidden = !isolated;
    for (const { summary } of menus) {
      if (hasDraft) {
        summary.setAttribute('aria-disabled', 'true');
        summary.tabIndex = -1;
      } else {
        summary.removeAttribute('aria-disabled');
        summary.removeAttribute('tabindex');
      }
    }
  }

  function syncTargets() {
    const linking = action?.kind === 'link';
    if (linking) dialog.dataset.action = 'link';
    else delete dialog.dataset.action;
    graph.classList.toggle('kg-action-selecting', linking);
    for (const b of graph.querySelectorAll('button[data-id]')) {
      const accepts = linking && data.nodes.length >= 2 && b.dataset.id !== linkSource;
      b.toggleAttribute('data-action-target', accepts);
      b.toggleAttribute('data-link-source', linking && b.dataset.id === linkSource);
      if (linking && !accepts) {
        b.setAttribute('aria-disabled', 'true');
        b.tabIndex = -1;
      } else {
        b.removeAttribute('aria-disabled');
        b.removeAttribute('tabindex');
      }
      describeTarget(b);
    }
    syncFeedback();
  }

  function describeTarget(b) {
    const description = [];
    if (b.hasAttribute('data-action-target') && actionStatus.textContent) description.push(actionStatus.id);
    if (b.classList.contains('is-peeked') && !peek.hidden) description.push(peek.id);
    if (description.length) b.setAttribute('aria-describedby', description.join(' '));
    else b.removeAttribute('aria-describedby');
  }

  function resetAction(restore = false, message = '') {
    const origin = action?.origin;
    dismissPalette();
    action = null;
    linkSource = '';
    previewLine?.remove();
    previewLine = null;
    error.textContent = '';
    statusMessage = message || '';
    actionStatus.textContent = statusMessage;
    syncControls();
    syncTargets();
    if (restore) origin?.focus({ preventScroll: true });
  }

  function dismissPalette() {
    palette.hidden = true;
    presetSource = null;
    linkAction.setAttribute('aria-expanded', 'false');
  }

  function startLink(keyboard, fromCard = null) {
    closeMenus();
    if (pendingOperation) return;
    if (action || !palette.hidden) {
      resetAction();
      linkAction.focus({ preventScroll: true });
      return;
    }
    if (draft && !fromCard) return;
    if (fromCard) setDraft(null);
    const needsCards = data.nodes.length < 2;
    resetAction(false, needsCards ? tr('Add at least two cards to link them.', '至少需要两张卡片才能连线。') : '');
    for (const option of palette.children) option.disabled = needsCards;
    presetSource = fromCard;
    palette.hidden = false;
    linkAction.setAttribute('aria-expanded', 'true');
    if (!needsCards && (keyboard || fromCard)) palette.querySelector('button').focus({ preventScroll: true });
  }

  function armLink(relation, keyboard) {
    if (pendingOperation || draft || !current() || palette.hidden || data.nodes.length < 2) return;
    const source = presetSource;
    dismissPalette();
    action = { kind: 'link', origin: linkAction, relation };
    statusMessage = '';
    // The route view only displays prerequisites. Always draw on the canvas
    // that can show all four line types, even when invoked from a card.
    const redraw = !stars || focused || isolated || search.value || detailsOpen;
    stars = true;
    focused = isolated = false;
    if (redraw) {
      search.value = '';
      searchClear.hidden = true;
      details.replaceChildren();
      leaveResults = null;
      setDetailsOpen(false);
      userMoved = false;
      draw();
    }
    selected = null;
    updateSelection();
    actionStatus.textContent = relationName(relation) + ' · ' + tr('Click the first star.', '点选起点。');
    if (source) chooseSource(source, keyboard);
    else {
      syncTargets();
      (keyboard ? graph.querySelector('[data-action-target]') : linkAction)?.focus({ preventScroll: true });
    }
  }

  function chooseSource(n, keyboard) {
    selected = n;
    linkSource = n.id;
    updateSelection();
    const name = relationName(action.relation);
    actionStatus.textContent = tr(`${name} from “${n.name}” · click the other star.`, `${name} · 已选「${n.name}」，请点终点。`);
    syncTargets();
    if (keyboard) graph.querySelector('[data-action-target]')?.focus({ preventScroll: true });
  }

  function previewConnection(point) {
    const source = starMap?.byId.get(linkSource);
    if (!action || !source || !point || point === source || pendingOperation) {
      previewLine?.remove();
      previewLine = null;
      return;
    }
    if (!previewLine) {
      const { relation } = action;
      previewLine = svg('path', {
        fill: 'none', class: 'kg-drawing-line', stroke: relationStroke(relation),
        'stroke-width': 1.5, 'stroke-linecap': 'round',
      });
      if (directedRelation(relation)) previewLine.setAttribute('marker-mid', 'url(#kg-star-arrow)');
      if (relationDash(relation)) previewLine.setAttribute('stroke-dasharray', relationDash(relation));
      graph.querySelector(':scope > svg').append(previewLine);
    }
    previewLine.setAttribute('d', starEdgePath(source, point));
  }

  function linkTarget(node) {
    if (!action || pendingOperation || !linkSource || linkSource === node.id) return;
    const { relation } = action;
    const duplicate = data.edges.some(e => e.relation === relation && (
      (e.source === linkSource && e.target === node.id)
      || (!directedRelation(relation) && e.target === linkSource && e.source === node.id)));
    if (duplicate) {
      error.textContent = tr('Already connected. Choose another star, or edit this link from the card.',
        '这条连线已存在，请选择另一颗星，或在卡片中编辑已有连线。');
      return;
    }
    previewConnection(null);
    change('link', { source: linkSource, target: node.id, relation, weight: 2 }, linkAction);
  }

  function restoreTarget(origin, selector = '') {
    if (origin?.isConnected && !origin.closest('dialog:not([open])')) return origin.focus({ preventScroll: true });
    const fallback = selector && dialog.querySelector(selector);
    (fallback || [...graph.querySelectorAll('button[data-id]')].find(b => b.dataset.id === selected?.id) || addBtn)
      .focus({ preventScroll: true });
  }

  function openLinkEditor(original) {
    const source = data.nodes.find(x => x.id === original.source);
    const target = data.nodes.find(x => x.id === original.target);
    if (!source || !target) return;
    const cancel = () => {
      if (selected) edit(selected, {}, null);
      else setDraft(null);
    };
    setDraft({ kind: 'link-edit', cancel });
    const form = editConnectionForm({ original, source, target, el, svg, field, button, change, cancel });
    editorContent.replaceChildren(form);
    presentEditor(form, tr('Edit connection', '编辑已有连线'), form.querySelector('[aria-pressed=true]'));
  }

  function updateSelection() {
    for (const b of graph.querySelectorAll('.kg-node')) {
      b.setAttribute('aria-pressed', String(b.dataset.id === selected?.id));
    }
    syncControls();
  }

  function focusSearch() {
    if (!current() || saveInFlight() || !data.nodes.length || draft) return false;
    dismissPalette();
    if (focused) {
      focused = false;
      userMoved = false;
      draw();
    }
    search.focus({ preventScroll: true });
    return true;
  }

  function cancelInteraction() {
    if (!current()) return false;
    // Consume Escape/K without closing while a write is in flight.
    if (saveInFlight()) return true;
    if (!palette.hidden) {
      dismissPalette();
      linkAction.focus({ preventScroll: true });
      return true;
    }
    const openTopMenu = menus.find(m => m.root.open);
    if (openTopMenu) closeMenus(openTopMenu.summary);
    else {
      const openCardMenu = dialog.querySelector('details.kg-card-more[open]');
      if (openCardMenu) {
        openCardMenu.open = false;
        openCardMenu.querySelector('summary')?.focus({ preventScroll: true });
      } else if (draft) draft.cancel();
      else if (action || linkSource) resetAction(true);
      else if (leaveResults && details.querySelector('.kg-results')) leaveResults();
      else if (focused) {
        focused = false;
        userMoved = false;
        draw();
        showCard();
      } else return false;
    }
    return true;
  }

  function closePanel({ documentChanged = false } = {}) {
    if (!documentChanged && saveInFlight()) return;
    if (editor.open) editor.close();
    dialog.close();
  }

  function setDocked(nextDocked) {
    if (saveInFlight() || draft) return;
    const target = Boolean(nextDocked && stageEl);
    if (dialog.open) {
      ignoreCloses += 1;
      dialog.close();
    }
    docked = target;
    dialog.classList.toggle('kg-docked', docked);
    resizer.classList.toggle('hidden', !docked);
    stageEl?.classList.toggle('kg-dock-open', docked);
    if (docked) {
      bridge?.showBar?.();
      if ((stageEl?.clientWidth || 0) < 980) {
        bridge?.closeDrawer?.();
        if (window.__pdfReaderM1?.isNotesSplitOpen?.()) window.__pdfReaderM1.closeNotesSplit();
      }
      applyDockWidth(dockWidthPct);
      dialog.show();
    } else {
      dialog.showModal();
    }
    dockBtn.textContent = docked ? '⤢' : '◧';
    dockBtn.title = docked ? tr('Expand to full overlay', '放大为全屏视图') : tr('Dock to left sidebar', '停靠到左边栏');
    dockBtn.setAttribute('aria-label', dockBtn.title);
    requestAnimationFrame(() => {
      if (current() && !focused && !userMoved && canvasSize.width) fitView();
    });
  }

  // Left-sidebar resizer (drag, double-click reset, keyboard arrows).
  let resizing = false;
  resizer.addEventListener('pointerdown', e => {
    if (!docked || e.button !== 0 || !stageEl) return;
    e.preventDefault();
    resizing = true;
    document.body.classList.add('kg-resizing');
    try { resizer.setPointerCapture(e.pointerId); } catch {}
  });
  resizer.addEventListener('pointermove', e => {
    if (!resizing || !stageEl) return;
    const rect = stageEl.getBoundingClientRect();
    if (rect.width <= 0) return;
    const pct = ((e.clientX - rect.left) / rect.width) * 100;
    applyDockWidth(pct);
  });
  const endDockResize = e => {
    if (!resizing) return;
    resizing = false;
    document.body.classList.remove('kg-resizing');
    try {
      if (e?.pointerId !== undefined) resizer.releasePointerCapture(e.pointerId);
    } catch {}
    preferredDockWidthPct = dockWidthPct;
    saveDockWidthPct(dockWidthPct);
  };
  resizer.addEventListener('pointerup', endDockResize);
  resizer.addEventListener('pointercancel', endDockResize);
  resizer.addEventListener('dblclick', () => {
    if (!docked) return;
    applyDockWidth(KG_DEFAULT_WIDTH_PCT);
    preferredDockWidthPct = dockWidthPct;
    saveDockWidthPct(dockWidthPct);
  });
  resizer.addEventListener('keydown', e => {
    if (!docked) return;
    if (e.key === 'ArrowRight') {
      e.preventDefault();
      applyDockWidth(dockWidthPct + 2);
      preferredDockWidthPct = dockWidthPct;
      saveDockWidthPct(dockWidthPct);
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault();
      applyDockWidth(dockWidthPct - 2);
      preferredDockWidthPct = dockWidthPct;
      saveDockWidthPct(dockWidthPct);
    } else if (e.key === 'Home') {
      e.preventDefault();
      applyDockWidth(KG_DEFAULT_WIDTH_PCT);
      preferredDockWidthPct = dockWidthPct;
      saveDockWidthPct(dockWidthPct);
    }
  });

  // Vertical sheet resizer (shown ONLY in stacked narrow/docked layouts; never silently closes details).
  let sheetDrag = null;
  const applySheetHeight = px => {
    const bh = body.clientHeight || 0;
    const stacked = getComputedStyle(body).display === 'flex';
    const reserve = stacked ? Math.min(110, bh * 0.3) : 0;
    const maxH = Math.max(0, bh - sheetResizer.offsetHeight - reserve);
    const minH = Math.min(96, maxH * 0.65);
    const clamped = Math.max(minH, Math.min(maxH, Math.round(px)));
    body.style.setProperty('--kg-sheet-height', `${clamped}px`);
  };
  sheetResizer.addEventListener('pointerdown', e => {
    if (sheetDrag || e.button !== 0 || !detailsOpen) return;
    e.preventDefault();
    const curH = details.getBoundingClientRect().height;
    sheetDrag = { id: e.pointerId, startY: e.clientY, startH: curH };
    document.body.classList.add('kg-sheet-resizing');
    try { sheetResizer.setPointerCapture(e.pointerId); } catch {}
  });
  sheetResizer.addEventListener('pointermove', e => {
    if (!sheetDrag || e.pointerId !== sheetDrag.id) return;
    const nextH = sheetDrag.startH + (sheetDrag.startY - e.clientY);
    applySheetHeight(nextH);
  });
  const endSheetDrag = e => {
    if (!sheetDrag || (e && e.pointerId !== undefined && e.pointerId !== sheetDrag.id)) return;
    sheetDrag = null;
    document.body.classList.remove('kg-sheet-resizing');
    try { if (e?.pointerId !== undefined) sheetResizer.releasePointerCapture(e.pointerId); } catch {}
  };
  sheetResizer.addEventListener('pointerup', endSheetDrag);
  sheetResizer.addEventListener('pointercancel', endSheetDrag);
  sheetResizer.addEventListener('lostpointercapture', endSheetDrag);
  sheetResizer.addEventListener('dblclick', () => resetSheetHeight());
  sheetResizer.addEventListener('keydown', e => {
    if (!detailsOpen) return;
    const cur = details.getBoundingClientRect().height;
    if (e.key === 'ArrowUp') { e.preventDefault(); applySheetHeight(cur + 36); }
    else if (e.key === 'ArrowDown') { e.preventDefault(); applySheetHeight(cur - 36); }
    else if (e.key === 'Home') { e.preventDefault(); resetSheetHeight(); }
  });

  setDocked(docked);
  setDetailsOpen(false);
  document.getElementById('btn-knowledge')?.classList.add('active');
  activePanel = {
    dialog,
    docId: doc.id,
    fp: doc.fp,
    isOpen: () => dialog.open,
    close: closePanel,
    cancelInteraction,
    focusSearch,
    inspect: () => inspect(null, true, initBtn),
  };

  // Slim 3-button zoom / fit HUD (eliminates duplicate Fit button).
  const zoomOutBtn = button('−', () => zoomAt(view.scale / 1.2), 'kg-hud-btn');
  zoomOutBtn.title = tr('Zoom out', '缩小');
  zoomOutBtn.setAttribute('aria-label', zoomOutBtn.title);
  const zoomLabel = button('100%', () => fitView(), 'kg-hud-scale');
  zoomLabel.title = tr('Reset zoom & center', '重置缩放并居中');
  const zoomInBtn = button('+', () => zoomAt(view.scale * 1.2), 'kg-hud-btn');
  zoomInBtn.title = tr('Zoom in', '放大');
  zoomInBtn.setAttribute('aria-label', zoomInBtn.title);
  hud.append(zoomOutBtn, zoomLabel, zoomInBtn);

  function applyTransform() {
    if (focused || !canvasSize.width) {
      viewport.style.transform = '';
      hud.classList.add('hidden');
      return;
    }
    hud.classList.remove('hidden');
    viewport.style.transform = `translate(${view.x.toFixed(1)}px, ${view.y.toFixed(1)}px) scale(${view.scale.toFixed(3)})`;
    zoomLabel.textContent = `${Math.round(view.scale * 100)}%`;
    positionPeek();
  }

  function fitView() {
    if (focused || !canvasSize.width || !canvasSize.height) return applyTransform();
    const fw = frame.clientWidth;
    const fh = frame.clientHeight;
    if (fw < 80 || fh < 80) return;
    let minX = 0, maxX = canvasSize.width, minY = 0, maxY = canvasSize.height;
    if (stars && starMap?.nodes?.length) {
      minX = Infinity; maxX = -Infinity; minY = Infinity; maxY = -Infinity;
      for (const n of starMap.nodes) {
        if (n.x < minX) minX = n.x;
        if (n.x > maxX) maxX = n.x;
        if (n.y < minY) minY = n.y;
        if (n.y > maxY) maxY = n.y;
      }
      const sparse = starMap.nodes.length <= 2;
      const padX = sparse ? 84 : 112;
      const padY = sparse ? 68 : 92;
      minX -= padX; maxX += padX; minY -= padY; maxY += padY;
    }
    const bw = Math.max(200, maxX - minX);
    const bh = Math.max(170, maxY - minY);
    const scale = Math.max(0.45, Math.min(1.08, Math.min((fw - 28) / bw, (fh - 28) / bh)));
    view.scale = scale;
    view.x = (fw - bw * scale) / 2 - minX * scale;
    view.y = (fh - bh * scale) / 2 - minY * scale;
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

  // Drag-to-pan on empty canvas space + two-finger pan (zoom via HUD buttons).
  // Tapping empty space no longer silently dismisses details.
  let drag = null;
  frame.addEventListener('pointerdown', e => {
    if (focused || e.button !== 0 || e.target.closest('.kg-node, button, input, select')) return;
    drag = { id: e.pointerId, sx: e.clientX, sy: e.clientY, vx: view.x, vy: view.y };
    frame.classList.add('is-dragging');
    try { frame.setPointerCapture(e.pointerId); } catch {}
  });
  function starAt(e) {
    const target = document.elementFromPoint(e.clientX, e.clientY)?.closest('.kg-node');
    return target && graph.contains(target) ? starMap?.byId.get(target.dataset.id) : null;
  }
  frame.addEventListener('pointerleave', e => updateStarPointer(e, true));
  frame.addEventListener('pointermove', e => {
    if (!drag) updateStarPointer(e);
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
  frame.addEventListener('wheel', e => {
    if (focused || !canvasSize.width) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.ctrlKey || e.metaKey) return;
    const modeScale = e.deltaMode === 1 ? 20 : e.deltaMode === 2 ? 240 : 1;
    view.x -= e.deltaX * modeScale;
    view.y -= e.deltaY * modeScale;
    userMoved = true;
    applyTransform();
  }, { passive: false });
  const blockGestureZoom = e => {
    if (focused || !canvasSize.width) return;
    e.preventDefault();
  };
  frame.addEventListener('gesturestart', blockGestureZoom, { passive: false });
  frame.addEventListener('gesturechange', blockGestureZoom, { passive: false });
  if (typeof ResizeObserver !== 'undefined') {
    frameResize = new ResizeObserver(() => {
      if (!focused && !userMoved && canvasSize.width) fitView();
    });
    frameResize.observe(frame);
    if (stageEl) {
      stageResize = new ResizeObserver(() => {
        if (docked && current()) applyDockWidth(preferredDockWidthPct);
      });
      stageResize.observe(stageEl);
    }
  }

  function applyLinkGraph(snapshot) {
    if (!current() || !snapshot || snapshot.revision < data.revision) return;
    const id = selected?.id || snapshot.selected;
    data = snapshot;
    linkUndo = snapshot.link_undo || '';
    selected = data.nodes.find(n => n.id === id) || null;
    draw();
    if (draft?.kind === 'edit' && !draft.dirty && selected) edit(selected, {}, null);
    else if (!draft && detailsOpen && !details.querySelector('.kg-results')) showCard();
    syncFeedback();
  }

  async function change(op, fields = {}, returnFocus = null, opts = {}) {
    if (pendingOperation || !current() || (op === 'accept_graph' && draft)) return;
    pendingOperation = op;
    const oldMessage = actionStatus.textContent;
    const waiting = saveInFlight()
      ? tr('Saving… This change has been submitted and cannot be canceled.', '正在保存…更改已提交，不能取消。')
      : '';
    if (waiting) {
      actionStatus.textContent = waiting;
      feedback.hidden = false;
      if (editor.open) editorStatus.textContent = waiting;
    }
    dialog.toggleAttribute('data-save-pending', Boolean(waiting));
    const previous = selected?.id;
    const editingCard = draft?.kind === 'edit' && Boolean(selected);
    const refreshEditor = editingCard && ['learn', 'review', 'mention', 'review_rollback', 'unpin'].includes(op);
    editorError.textContent = '';
    let afterSaveFocus;
    error.textContent = '';
    for (const region of lockedRegions) region.inert = true;
    try {
      const res = await apiPost('/api/knowledge', {
        ...fields, doc: doc.id, fp: doc.fp,
        revision: opts.reviewedRevision ?? draft?.revision ?? data.revision, op, delta: true,
      });
      if (!current()) return;
      if (res.revision < data.revision) return;
      if (res.revision !== data.revision || op === 'undo_link') linkUndo = res.link_undo || '';
      if (res.changed_node) {
        const index = data.nodes.findIndex(n => n.id === res.selected);
        if (index < 0) data.nodes.push(res.changed_node);
        else data.nodes[index] = res.changed_node;
        data.revision = res.revision;
      } else if (res.unchanged_graph) data.revision = res.revision;
      else data = res;
      if (op === 'skip' || op === 'restore') return true;
      const keepCard = ['link', 'replace_link', 'unlink', 'undo_link'].includes(op);
      selected = data.nodes.find(n => n.id === (keepCard ? previous : res.selected)) || null;
      if (op === 'add' || op === 'accept_graph' || (op === 'link' && search.value)) {
        isolated = focused = false;
        search.value = '';
        searchClear.hidden = true;
        userMoved = false;
      }
      if (!selected) focused = false;
      if (!refreshEditor || !selected) setDraft(null);
      const card = selected?.name || '';
      const outcome = {
        add: tr(`Card added: ${card}`, `已新建：${card}`),
        edit: tr(`Saved: ${card}`, `已保存：${card}`),
        learn: tr(`Marked as learned: ${card}`, `已标记学完：${card}`),
        review: tr(`Marked as reviewed: ${card}`, `已标记已复习：${card}`),
        mention: tr(`Mention recorded: ${card}`, `已记录提及：${card}`),
        review_rollback: tr(`${card}: back to ${stages[selected?.stage]}`, `${card}：已回退到${stages[selected?.stage]}`),
        link: tr('Connection saved.', '已保存连线。'),
        replace_link: tr('Connection updated.', '已更新连线。'),
        unlink: tr('Connection removed.', '已移除连线。'),
        undo_link: tr('Link change undone.', '已撤销连线修改。'),
        remove: tr('Card deleted.', '已删除卡片。'),
      }[op];
      resetAction(false, outcome);
      draw();
      if (refreshEditor && selected) {
        edit(selected, {}, null);
        statusMessage = editorStatus.textContent = outcome || '';
        afterSaveFocus = (opts.focusSelector && editor.querySelector(opts.focusSelector)) || editor.querySelector('.kg-stage-advance');
      } else if (['add', 'edit', 'remove', 'link', 'replace_link', 'unlink', 'undo_link'].includes(op)) {
        // A creation never expands a sheet over the drawing surface.
        clearDetails();
        afterSaveFocus = returnFocus?.isConnected ? returnFocus
          : [...graph.querySelectorAll('.kg-node')].find(b => b.dataset.id === selected?.id) || addBtn;
      } else {
        showCard();
        afterSaveFocus = opts.focusSelector ? details.querySelector(opts.focusSelector) : returnFocus;
      }
      return true;
    } catch (err) {
      (editor.open ? editorError : error).textContent = err.message;
      afterSaveFocus = editor.open ? editorFooter.querySelector('.kg-save, .kg-link, .kg-danger-btn') : returnFocus;
      return false;
    } finally {
      pendingOperation = null;
      dialog.removeAttribute('data-save-pending');
      for (const region of lockedRegions) region.inert = false;
      if (waiting && actionStatus.textContent === waiting) actionStatus.textContent = oldMessage;
      if (waiting && editorStatus.textContent === waiting) editorStatus.textContent = '';
      syncFeedback();
      if (current() && afterSaveFocus && afterSaveFocus.isConnected) afterSaveFocus.focus({ preventScroll: true });
    }
  }

  function follow(id) {
    const node = data.nodes.find(n => n.id === id);
    if (!node || pendingOperation || draft?.dirty) return;
    if (draft) setDraft(null);
    selected = node;
    search.value = '';
    searchClear.hidden = true;
    isolated = false;
    draw();
    if (focused) showCard();
    else edit(node, {}, null);
  }

  function renderFocusBanner() {
    if (!focused || !selected) {
      focusBanner.classList.add('hidden');
      focusBanner.replaceChildren();
      return;
    }
    focusBanner.classList.remove('hidden');
    const exitLabel = stars ? tr('← Back to Stars', '← 返回星图') : tr('← Back to Route', '← 返回路线图');
    const exitBtn = button(exitLabel, () => {
      focused = false;
      userMoved = false;
      draw();
      showCard();
    }, 'kg-focus-exit');
    focusBanner.replaceChildren(
      exitBtn,
      el('span', 'kg-focus-title', tr(`Neighbors of ${selected.name}`, `关联视图：${selected.name}`)),
    );
  }

  function drawFocus() {
    starMap = null;
    canvasSize = { width: 0, height: 0 };
    renderFocusBanner();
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
      syncTargets();
      return;
    }
    const columns = el('div', 'kg-neighbors');
    for (const [i, nodes] of groups.entries()) {
      if (!nodes.length) continue;
      const group = el('section');
      group.append(el('h3', '', labels[i] + ' · ' + nodes.length));
      for (const n of nodes) {
        const b = button('', () => follow(n.id), 'kg-neighbor');
        b.dataset.id = n.id;
        b.dataset.stage = n.stage;
        b.dataset.page = n.page;
        const kinds = around.get(n.id).links.map(link => {
          if (link.relation === 'requires') return link.incoming
            ? tr('Prerequisite', '先修') : tr('Next concept', '后续');
          if (link.relation === 'applies') return link.incoming
            ? tr('Method used by center', '中心知识点所用方法') : tr('Where center is used', '中心知识点的用途');
          return link.relation === 'related' ? tr('Related', '相关') : tr('Contrast', '对比');
        });
        b.append(el('strong', '', n.name), el('small', '', kinds.join(' · ') + ' · ' + stages[n.stage]));
        group.append(b);
      }
      columns.append(group);
    }
    graph.append(columns);
    frame.scrollTop = 0;
    applyTransform();
    syncTargets();
  }

  function draw() {
    const { nodes, edges } = data;
    const connected = new Set(edges.flatMap(e => [e.source, e.target]));
    const term = search.value.trim().toLowerCase();
    const visible = nodes.filter(n => (!isolated || !connected.has(n.id))
      && (n.name + ' ' + n.aliases).toLowerCase().includes(term));
    if (selected && !visible.includes(selected) && !draft && !action && !isolated && !term) {
      selected = null;
      showCard();
    }
    if (savedPositions.size) {
      const ids = new Set(nodes.map(n => n.id));
      for (const id of savedPositions.keys()) if (!ids.has(id)) savedPositions.delete(id);
    }
    filterBtn.setAttribute('aria-pressed', String(isolated));
    stats.textContent = nodes.length ? `${nodes.filter(n => n.stage).length}/${nodes.length}` : '';
    stats.title = nodes.filter(n => n.stage).length + '/' + nodes.length + tr(' learned', ' 已学');
    syncControls();
    frame.classList.toggle('kg-stars', stars && !focused);
    frame.classList.toggle('kg-route', !stars && !focused);
    graph.classList.toggle('kg-focused', focused);
    graph.classList.remove('kg-has-hover');
    previewConnection(null);
    peek.hidden = true;
    positionPeek = () => {};
    refreshStarPreview = () => {};
    updateStarPointer = () => {};
    frame.classList.remove('is-node-dragging');
    graph.replaceChildren();
    syncStarNames();
    graph.style.width = graph.style.height = '';

    if (focused && selected) {
      frame.setAttribute('aria-label', tr('Neighbors', '关联视图'));
      drawFocus();
      return;
    }
    renderFocusBanner();
    frame.setAttribute('aria-label', stars ? tr('Stars', '星图') : tr('Route', '路线图'));
    if (!visible.length) {
      starMap = null;
      canvasSize = { width: 0, height: 0 };
      const empty = el('div', 'kg-empty-wrap');
      empty.append(brandMark());
      if (nodes.length) {
        empty.append(
          el('p', 'kg-empty', tr('No matching cards.', '没有匹配的知识点。')),
          button(tr('Reset filter', '清除筛选'), () => {
            search.value = '';
            searchClear.hidden = true;
            isolated = false;
            userMoved = false;
            draw();
          }, 'kg-empty-reset'),
        );
      } else {
        empty.append(
          el('strong', 'kg-empty-title', tr('Build your book knowledge map', '建立本书的知识导图')),
          el('p', 'kg-empty', tr('Index the PDF locally, ask your Agent to build a map, or create a card by hand.',
            '可以先在本地建立索引，交给 Agent 生成图谱，或手动新建第一张卡片。')),
        );
        const cta = el('div', 'kg-empty-actions');
        const emptyInit = button(tr('Initialize PDF', '初始化 PDF'), () => inspect(null, true, initBtn), 'kg-empty-init');
        const emptyAdd = button(tr('+ New card', '＋ 手动新建卡片'), () => edit({}, {}, addBtn), 'kg-empty-add');
        cta.append(emptyInit, emptyAdd);
        empty.append(cta);
      }
      graph.append(empty);
      applyTransform();
      syncTargets();
      return;
    }

    starMap = null;
    // Reuse coordinates on filter, metadata and relation changes. In particular
    // don't re-run the initial quadratic spacing pass on every keypress.
    let layout;
    if (!stars) layout = routeLayout(visible, ranks(nodes, edges));
    else if (starSize && visible.every(n => savedPositions.has(n.id))) {
      layout = { ...starSize, positions: new Map() };
    } else {
      layout = constellationLayout(visible, edges, ranks(nodes, edges));
      starSize = { width: layout.width, height: layout.height };
    }
    const { positions: ordered, width, height } = layout;
    if (stars) {
      // Layout is computed once for each new star. A diagram is not a spring
      // simulation: neither drawing an edge nor moving a star tugs its peers.
      const extending = savedPositions.size > 0;
      const points = visible.map(n => {
        let pos = savedPositions.get(n.id);
        if (!pos) {
          const base = ordered.get(n.id);
          pos = { ...base };
          if (extending && savedPositions.size <= 240) {
            for (let i = 1; i <= 40; i++) {
              if (![...savedPositions.values()].some(p => Math.abs(p.x - pos.x) < 160 && Math.abs(p.y - pos.y) < 110)) break;
              const angle = i * 2.4;
              pos = { x: base.x + Math.cos(angle) * Math.sqrt(i) * 120, y: base.y + Math.sin(angle) * Math.sqrt(i) * 120 };
            }
          }
          savedPositions.set(n.id, pos);
        }
        return { id: n.id, ...pos, edges: [] };
      });
      starMap = { nodes: points, byId: new Map(points.map(n => [n.id, n])), dragging: null };
      for (const sn of points) ordered.set(sn.id, sn);
    }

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
      markerWidth: 10, markerHeight: 10, orient: 'auto', markerUnits: 'userSpaceOnUse',
    });
    starArrow.append(svg('path', { d: 'M1 1.5 L8.5 5 L1 8.5 L3 5 Z', fill: '#7dd3fc' }));
    defs.append(starArrow);
    lines.append(defs);

    const nodeById = new Map(visible.map(n => [n.id, n]));
    const edgeEls = [];
    const lanes = edgeLanes(edges);
    for (const e of edges) {
      const a = ordered.get(e.source), b = ordered.get(e.target);
      if (!a || !b || (!stars && e.relation !== 'requires')) continue;
      let d;
      if (stars) {
        d = starEdgePath(a, b, lanes.get(e));
      } else {
        const x1 = a.x + 86, x2 = b.x - 86;
        const ctrl = Math.max(36, Math.abs(x2 - x1) * 0.44);
        d = `M${x1} ${a.y} C${x1 + ctrl} ${a.y}, ${x2 - ctrl} ${b.y}, ${x2} ${b.y}`;
      }
      const stroke = stars ? relationStroke(e.relation) : 'currentColor';
      const path = svg('path', {
        d,
        fill: 'none',
        class: `kg-edge kg-edge-${e.relation}`,
        stroke,
        'stroke-width': 0.82 + (e.weight || 2) * 0.20,
        'stroke-linecap': 'round',
        opacity: 0.46 + (e.weight || 2) * 0.08,
      });
      path.dataset.source = e.source;
      path.dataset.target = e.target;
      if (!stars) path.setAttribute('marker-end', 'url(#kg-arrow)');
      else if (directedRelation(e.relation)) path.setAttribute('marker-mid', 'url(#kg-star-arrow)');
      const dash = relationDash(e.relation);
      if (dash) path.setAttribute('stroke-dasharray', dash);
      const annotation = svg('title');
      annotation.textContent = relationSentence(e.relation, nodeById.get(e.source).name, nodeById.get(e.target).name);
      path.append(annotation);
      lines.append(path);
      edgeEls.push(path);
      if (stars) {
        const edge = { a, b, path, lane: lanes.get(e) };
        a.edges.push(edge);
        b.edges.push(edge);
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

    let pointerStar = null;
    let pointerPoint = null;
    let keyboardStar = null;
    let previewInput = 'pointer';
    let previewStar = null;
    positionPeek = () => {
      if (peek.hidden || !previewStar) return;
      const nodeEl = nodeEls.get(previewStar);
      const box = nodeEl.getBoundingClientRect();
      const bounds = frame.getBoundingClientRect();
      const x = box.left - bounds.left + box.width / 2;
      const top = box.top - bounds.top, bottom = box.bottom - bounds.top;
      const above = top - peek.offsetHeight - 4;
      peek.style.left = clamp(x - peek.offsetWidth / 2, 6, bounds.width - peek.offsetWidth - 6) + 'px';
      peek.style.top = clamp(above >= 6 ? above : bottom + 4, 6, bounds.height - peek.offsetHeight - 6) + 'px';
    };
    function syncStarPreview() {
      const id = draft ? null : starMap?.dragging?.id || (previewInput === 'keyboard' ? keyboardStar : pointerStar);
      if (linkSource || previewLine) {
        const node = starMap?.byId.get(id);
        previewConnection(!draft && (node || (previewInput === 'pointer' && pointerPoint)));
      }
      const hovered = nodeById.get(id);
      const showPeek = Boolean(stars && hovered && !starMap?.dragging);
      if (id === previewStar && showPeek === !peek.hidden) return;
      previewStar = id;
      if (id && touchedStar) {
        nodeEls.get(touchedStar)?.classList.remove('is-touch-peek');
        touchedStar = null;
      }
      const lit = id ? adjacent.get(id) : null;
      graph.classList.toggle('kg-has-hover', Boolean(lit));
      peek.hidden = !showPeek;
      if (!peek.hidden) {
        const meta = [types[hovered.origin], stages[hovered.stage]];
        if (hovered.page) meta.push(tr(`p.${hovered.page}`, `第 ${hovered.page} 页`));
        meta.push(tr(`${lit.size - 1} neighbors`, `关联 ${lit.size - 1} 个知识点`));
        peek.replaceChildren(el('strong', '', hovered.name), el('small', '', meta.join(' · ')));
        const excerpt = hovered.summary || hovered.quote || hovered.aliases;
        if (excerpt) peek.append(el('p', '', excerpt.slice(0, 250)));
        positionPeek();
      }
      for (const [nid, nodeEl] of nodeEls) {
        nodeEl.classList.toggle('is-lit', Boolean(lit?.has(nid)));
        nodeEl.classList.toggle('is-peeked', nid === id);
        describeTarget(nodeEl);
      }
      for (const edgeEl of edgeEls) {
        edgeEl.classList.toggle('is-lit', Boolean(id && (edgeEl.dataset.source === id || edgeEl.dataset.target === id)));
      }
    }
    refreshStarPreview = syncStarPreview;
    updateStarPointer = (event, left = false) => {
      if (left) {
        pointerStar = pointerPoint = null;
      } else {
        if (event.pointerType === 'touch' && !linkSource) return;
        previewInput = 'pointer';
        // While drawing from a dragged star the pointer is captured by the
        // source. Hit-test so both the snap and the card preview use the target.
        pointerStar = (linkSource ? starAt(event)?.id : event.target.closest('.kg-node')?.dataset.id) || null;
        if (linkSource && !pointerStar) {
          const rect = frame.getBoundingClientRect();
          pointerPoint = {
            x: (event.clientX - rect.left - view.x) / view.scale,
            y: (event.clientY - rect.top - view.y) / view.scale,
          };
        } else pointerPoint = null;
      }
      syncStarPreview();
    };

    function moveStar(sn, x, y) {
      sn.x = x;
      sn.y = y;
      savedPositions.set(sn.id, { x, y });
      sn.el.style.setProperty('--kg-x', `${x.toFixed(1)}px`);
      sn.el.style.setProperty('--kg-y', `${y.toFixed(1)}px`);
      for (const { path, a, b, lane } of sn.edges) path.setAttribute('d', starEdgePath(a, b, lane));
    }

    function selectNode(n, origin, keyboard) {
      if (pendingOperation || draft) return;
      if (action?.kind === 'link') {
        // If the mouse moved since focus landed here, don't let a keyboard
        // activation silently write to a star other than the one being shown.
        if (keyboard && previewStar && previewStar !== n.id) {
          previewInput = 'keyboard';
          keyboardStar = n.id;
          syncStarPreview();
          return;
        }
        if (linkSource) linkTarget(n);
        else chooseSource(n, keyboard);
        return;
      }
      selected = n;
      updateSelection();
      edit(n, {}, origin);
    }

    for (const n of visible) {
      let usedTouch = false;
      const b = button('', e => {
        if (suppressClickId === n.id) {
          suppressClickId = null;
          return;
        }
        if (stars && starNames === 'hover' && (e.pointerType === 'touch' || usedTouch)) {
          touchedStar = n.id;
          syncStarNames();
        }
        usedTouch = false;
        selectNode(n, b, e.detail === 0);
      }, 'kg-node');
      b.addEventListener('pointerdown', e => { usedTouch = e.pointerType === 'touch'; });
      b.addEventListener('pointercancel', () => { usedTouch = false; });
      const pos = ordered.get(n.id);
      if (stars && starMap) {
        const sn = starMap.byId.get(n.id);
        sn.el = b;
        b.style.setProperty('--kg-x', `${sn.x.toFixed(1)}px`);
        b.style.setProperty('--kg-y', `${sn.y.toFixed(1)}px`);
      } else {
        b.style.left = pos.x + 'px';
        b.style.top = pos.y + 'px';
      }
      b.dataset.id = n.id;
      b.dataset.stage = n.stage;
      b.dataset.page = n.page;
      b.dataset.mentions = Math.min(n.mentions || 0, 4);
      b.dataset.origin = n.origin;
      b.setAttribute('aria-pressed', String(n.id === selected?.id));
      b.dataset.nodeTitle = `${n.name} · ${types[n.origin] || n.origin} · ${stages[n.stage]}`;
      b.setAttribute('aria-label', n.name);
      b.setAttribute('aria-description', `${types[n.origin] || n.origin} · ${stages[n.stage]}`);
      if (stars) b.append(star(n, 74));
      b.append(el('span', 'kg-node-label', n.name));
      if (!stars) b.append(el('small', 'kg-node-sub', stages[n.stage]));
      b.addEventListener('pointerenter', e => {
        if (e.pointerType === 'touch' || previewInput === 'keyboard') return;
        pointerStar = n.id;
        syncStarPreview();
      });
      const leave = e => {
        if (e.pointerType === 'touch' || pointerStar !== n.id) return;
        pointerStar = pointerPoint = null;
        syncStarPreview();
      };
      b.addEventListener('pointerleave', leave);
      b.addEventListener('pointercancel', leave);
      b.addEventListener('focus', () => {
        if (!b.matches(':focus-visible')) return;
        previewInput = 'keyboard';
        keyboardStar = n.id;
        syncStarPreview();
      });
      b.addEventListener('blur', () => {
        if (keyboardStar !== n.id) return;
        keyboardStar = null;
        syncStarPreview();
      });

      if (stars && starMap) {
        const sn = starMap.byId.get(n.id);
        let nodeDrag = null;
        b.addEventListener('pointerdown', e => {
          if (e.button !== 0 || !e.isPrimary || !starMap || draft || pendingOperation || linkSource) return;
          e.stopPropagation();
          nodeDrag = {
            pointerId: e.pointerId, x: e.clientX, y: e.clientY,
            baseX: sn.x, baseY: sn.y, drawing: action, moved: false,
          };
          try { b.setPointerCapture(e.pointerId); } catch {}
        });
        b.addEventListener('pointermove', e => {
          if (!nodeDrag || e.pointerId !== nodeDrag.pointerId || !starMap || action !== nodeDrag.drawing) return;
          const dx = e.clientX - nodeDrag.x, dy = e.clientY - nodeDrag.y;
          if (!nodeDrag.moved && Math.hypot(dx, dy) >= 5) {
            nodeDrag.moved = true;
            if (nodeDrag.drawing) {
              chooseSource(n, false);
              return;
            }
            starMap.dragging = sn;
            b.classList.add('is-dragging-node');
            frame.classList.add('is-node-dragging');
            syncStarPreview();
          }
          if (!nodeDrag.moved || nodeDrag.drawing) return;
          userMoved = true;
          moveStar(sn, nodeDrag.baseX + dx / view.scale, nodeDrag.baseY + dy / view.scale);
        });
        const finishNodeDrag = e => {
          if (!nodeDrag || e.pointerId !== nodeDrag.pointerId) return;
          const gesture = nodeDrag;
          nodeDrag = null;
          try { b.releasePointerCapture(e.pointerId); } catch {}
          if (!gesture.moved) return;
          suppressClickId = n.id;
          setTimeout(() => { if (suppressClickId === n.id) suppressClickId = null; }, 50);
          if (gesture.drawing) {
            if (action !== gesture.drawing) return;
            if (e.type !== 'pointerup') return resetAction(true);
            const target = starAt(e);
            if (target) linkTarget(target);
            return;
          }
          if (e.type !== 'pointerup') moveStar(sn, gesture.baseX, gesture.baseY);
          if (starMap?.dragging === sn) starMap.dragging = null;
          if (e.type !== 'pointerup' || !b.contains(document.elementFromPoint(e.clientX, e.clientY))) pointerStar = null;
          previewStar = undefined;
          syncStarPreview();
          b.classList.remove('is-dragging-node');
          frame.classList.remove('is-node-dragging');
        };
        b.addEventListener('pointerup', finishNodeDrag);
        b.addEventListener('pointercancel', finishNodeDrag);
        b.addEventListener('lostpointercapture', finishNodeDrag);
      }

      graph.append(b);
      nodeEls.set(n.id, b);
    }
    syncStarNames();

    if (!userMoved) fitView();
    else applyTransform();
    syncTargets();
  }

  function clearDetails() {
    leaveResults = null;
    details.replaceChildren();
    setDetailsOpen(false);
  }

  function edit(node = {}, seed = {}, origin = document.activeElement, reopenMastery = false) {
    resetAction();
    if (!seed.candidate) clearDetails();
    const sample = node.id ? node : seed;
    const cancel = () => {
      setDraft(null);
      if (focused) showCard();
      restoreTarget(origin);
    };
    setDraft({ kind: node.id ? 'edit' : 'create', cancel });
    const form = el('form', 'kg-form kg-edit-form');
    const heading = node.id ? tr('Edit card', '编辑卡片') : tr('New card', '新建卡片');
    if (!node.id) form.append(el('h2', 'kg-form-title', heading));
    const name = field(form, tr('Title', '标题'), 'name', sample.name);
    name.required = true;
    name.maxLength = 100;
    name.placeholder = tr('e.g. Gradient descent', '例如：梯度下降');
    const extras = el('details', 'kg-disclosure kg-edit-options');
    extras.open = Boolean(seed.candidate);
    extras.append(el('summary', '', node.id
      ? tr('Type, aliases and source', '类型、别名与原文')
      : seed.candidate ? tr('Card details', '卡片详情') : tr('Add details (optional)', '补充详情（可选）')));
    const metaRow = el('div', 'kg-form-grid');
    const type = field(metaRow, tr('Type', '类型'), 'origin', sample.origin || 'concept', types);
    const page = field(metaRow, tr('PDF page', 'PDF 页码'), 'page', sample.page || bridge.page);
    page.type = 'number';
    page.min = 1;
    page.max = bridge.pageCount;
    extras.append(metaRow);
    field(extras, tr('Aliases, separated by commas', '别名（逗号分隔）'), 'aliases', sample.aliases).maxLength = 500;
    const summary = field(node.id ? form : extras, tr('Explanation or external source', '解释或书外来源'), 'summary', sample.summary);
    const quote = field(extras, tr('Evidence from this page', '本页原文依据'), 'quote', sample.quote);
    summary.maxLength = 4000;
    quote.maxLength = 1000;
    let bbox = sample.bbox || null;
    const tray = M1State.trayItems.find(t => t.selected !== false);
    const use = button(tr('Use first checked excerpt or crop', '引用首个勾选的文字或截图'), () => {
      page.value = tray.page;
      quote.value = tray.quote || '';
      bbox = tray.bbox || null;
      anchor.textContent = bbox ? tr('Area attached', '已关联截图区域') : '';
      showLocation();
      trackEdits();
    }, 'kg-ghost-btn');
    const anchor = el('small', 'kg-anchor-note', bbox ? tr('Area attached', '已关联截图区域') : '');
    const location = el('p', 'kg-draft-help');
    function showLocation() {
      location.textContent = type.value === 'supplement' ? tr('External supplement · no PDF page', '书外补充 · 不关联 PDF 页')
        : tr(`Linked to PDF page ${page.value || '—'}`, `关联到 PDF 第 ${page.value || '—'} 页`);
    }
    page.oninput = () => { bbox = null; anchor.textContent = ''; showLocation(); };
    type.onchange = () => {
      const external = type.value === 'supplement';
      summary.required = external;
      page.required = !external;
      page.disabled = quote.disabled = external;
      use.hidden = external || !tray;
      anchor.hidden = external;
      showLocation();
    };
    type.onchange();
    const saveLabel = tr('Save card', '保存卡片');
    const save = el('button', 'kg-save', saveLabel);
    save.type = 'submit';
    const actions = el('div', 'kg-form-actions');
    const cancelBtn = button(tr('Cancel', '取消'), cancel, 'kg-ghost-btn');
    actions.append(cancelBtn, save);
    extras.append(use, anchor);
    form.append(location, extras, actions);
    form.addEventListener('invalid', e => {
      if (extras.contains(e.target)) extras.open = true;
    }, true);
    form.onsubmit = e => {
      e.preventDefault();
      if (node.id && snapshot() === initial) return cancel();
      if (!name.value.trim()) {
        name.setCustomValidity(tr('Enter a card title.', '请输入卡片标题。'));
        return name.reportValidity();
      }
      change(node.id ? 'edit' : 'add',
        { ...Object.fromEntries(new FormData(form)), id: node.id || '', bbox, candidate: seed.candidate || '' }, origin);
    };
    name.oninput = () => name.setCustomValidity('');
    editorContent.replaceChildren();
    if (node.id) renderCard(node, editorContent, form, reopenMastery);
    else editorContent.append(form);
    const snapshot = () => JSON.stringify([Object.fromEntries(new FormData(form)), bbox]);
    const initial = snapshot();
    const entry = draft;
    function trackEdits() {
      if (!node.id || draft !== entry || !form.isConnected) return;
      const dirty = snapshot() !== initial;
      draft.dirty = dirty;
      save.textContent = dirty ? saveLabel : tr('Close', '关闭');
      save.formNoValidate = !dirty;
      cancelBtn.hidden = !dirty;
      // A progress change, a jump or an Agent result must never silently
      // replace a user's unsaved edits with a new card snapshot.
      for (const part of editorContent.children) {
        if (part !== form) part.inert = dirty;
      }
      editorStatus.textContent = dirty ? tr('Save or cancel edits before other actions.', '请先保存或取消编辑，再进行其他操作。') : '';
    }
    form.addEventListener('input', trackEdits);
    form.addEventListener('change', trackEdits);
    trackEdits();
    presentEditor(form, heading, name);
  }

  function confirmRemoval(node) {
    const cancel = () => {
      edit(node, {}, null);
      editor.querySelector('.kg-card-more-trigger').focus({ preventScroll: true });
    };
    setDraft({ kind: 'remove', cancel });
    const confirm = el('section', 'kg-form kg-remove-confirm');
    const heading = tr(`Delete “${node.name}”?`, `删除「${node.name}」？`);
    confirm.append(
      el('h2', 'kg-form-title', heading),
      el('p', 'kg-draft-help', tr('This removes the card, its progress, and its connections.', '卡片、学习进度和相关连线都会删除。')),
    );
    const buttons = el('div', 'kg-form-actions');
    const back = button(tr('Cancel', '取消'), cancel, 'kg-ghost-btn');
    buttons.append(back, button(tr('Delete card', '确认删除'), () => change('remove', { id: node.id }, addBtn), 'kg-danger-btn'));
    confirm.append(buttons);
    editorContent.replaceChildren(confirm);
    presentEditor(confirm, heading, back);
  }

  async function syncGraph() {
    if (!current()) return data;
    const res = await apiPost('/api/knowledge', { doc: doc.id, fp: doc.fp, op: 'read' });
    if (!current() || res.revision < data.revision) return data;
    if (res.revision !== data.revision) linkUndo = '';
    data = res;
    if (selected) selected = data.nodes.find(n => n.id === selected.id) || null;
    draw();
    return data;
  }

  function inspect(node = null, autoOpenAi = false, origin = null) {
    if (saveInFlight() || draft?.dirty) return;
    setDraft(null);
    resetAction();
    resetSheetHeight();
    setDetailsOpen(true);
    const back = () => {
      showCard();
      restoreTarget(origin, node ? '.kg-card-more-trigger' : '');
    };
    leaveResults = back;
    inspectBook({
      doc, node, data, sync: syncGraph, autoOpenAi, details, current, error, edit, jump, change, el, button,
      showCard: back,
    });
    if (origin) {
      const results = details.querySelector('.kg-results');
      if (results) {
        results.tabIndex = -1;
        results.focus({ preventScroll: true });
      }
    }
  }

  function jump(n) {
    if (!current() || saveInFlight() || draft?.dirty) return;
    if (draft) setDraft(null);
    if (!docked) dialog.close();
    bridge.locateEvidence(n);
  }

  function cardIcon(kind) {
    const ico = svg('svg', { class: 'kg-card-ico', viewBox: '0 0 24 24', 'aria-hidden': 'true' });
    if (kind === 'chevron') {
      ico.append(svg('path', { d: 'm6 9 6 6 6-6' }));
    } else if (kind === 'jump') {
      ico.append(svg('path', { d: 'M7 17 17 7' }), svg('path', { d: 'M9 7h8v8' }));
    }
    return ico;
  }

  function showCard(reopenMastery = false) {
    leaveResults = null;
    resetSheetHeight();
    details.replaceChildren();
    details.scrollTop = 0;
    const n = selected;
    if (!n) {
      setDetailsOpen(false);
      return;
    }
    setDetailsOpen(true);
    renderCard(n, details, null, reopenMastery);
  }

  function renderCard(n, container, editForm, reopenMastery) {
    const head = el('div', 'kg-card-head');
    const headRow = el('div', 'kg-card-head-row');
    const titleGroup = el('div', 'kg-card-title-group');
    const badge = el('span', 'kg-origin-pill', types[n.origin] || n.origin);
    badge.dataset.origin = n.origin;
    titleGroup.append(el('h2', '', n.name), badge);

    const tuckBtn = button('', () => {
      setDetailsOpen(false);
      [...graph.querySelectorAll('button[data-id]')].find(b => b.dataset.id === n.id)?.focus({ preventScroll: true });
    }, 'kg-tuck-details');
    tuckBtn.append(cardIcon('chevron'));
    tuckBtn.title = tr('Collapse details', '收起卡片详情');
    tuckBtn.setAttribute('aria-label', tuckBtn.title);
    headRow.append(titleGroup);
    if (!editForm) headRow.append(tuckBtn);

    const stageRow = el('div', 'kg-stage-row');
    const dots = el('div', 'kg-stage-dots');
    dots.dataset.stage = n.stage;
    dots.setAttribute('aria-hidden', 'true');
    dots.append(el('span'), el('span'), el('span'));
    const stageMeta = el('p', 'kg-stage-meta', stages[n.stage] + ' · ' + tr('Mentions ', '再次提及 ') + n.mentions);
    stageRow.append(dots, stageMeta);

    head.append(headRow, stageRow);
    container.append(head);

    // Button-centric card action bar: direct 1-click progress + common actions, zero verb-first detours!
    const cardActions = el('div', 'kg-card-actions');
    const stageOp = n.stage === 0 ? 'learn' : n.stage === 1 ? 'review' : 'mention';
    const stageLabel = n.stage === 0
      ? tr('✓ Mark learned', '✓ 标记学完')
      : n.stage === 1
        ? tr('★ Mark reviewed', '★ 标记已复习')
        : tr('+ Mention', '＋ 再次提及');
    const stageBtn = button(stageLabel, () => {
      change(stageOp, { id: n.id }, null, { focusSelector: '.kg-stage-advance' });
    }, `kg-stage-advance kg-card-${stageOp}`);
    const progressActions = el('div', 'kg-stage-actions');
    progressActions.append(stageBtn);
    if (n.stage > 0) {
      const rollback = button(tr('Step back', '回退一级'), () => {
        change('review_rollback', { id: n.id, expected_stage: n.stage }, null, { focusSelector: '.kg-stage-rollback' });
      }, 'kg-stage-rollback');
      rollback.title = tr(`Back to ${stages[n.stage - 1]}`, `回退到${stages[n.stage - 1]}`);
      progressActions.append(rollback);
    }
    cardActions.append(progressActions);

    const cardTools = el('div', 'kg-card-tools');
    const cardLinkBtn = button(tr('Link from here', '从此星连线'), e => startLink(e.detail === 0, n), 'kg-card-link');
    cardLinkBtn.disabled = data.nodes.length < 2;
    if (cardLinkBtn.disabled) cardLinkBtn.title = tr('Add at least two cards to link them.', '至少需要两张卡片才能连线。');
    cardTools.append(cardLinkBtn);

    if (n.page > 0) {
      const cardJumpBtn = button('', () => jump(n), 'kg-card-jump kg-jump');
      cardJumpBtn.append(el('span', '', tr(`p.${n.page}`, `原文 p.${n.page}`)), cardIcon('jump'));
      cardJumpBtn.title = tr(`Open source page ${n.page}`, `跳回原文第 ${n.page} 页`);
      cardTools.append(cardJumpBtn);
    }

    const cardEditBtn = button(tr('Edit', '编辑'), () => edit(n, {}, cardEditBtn), 'kg-card-edit');
    if (!editForm) cardTools.append(cardEditBtn);

    // Compact secondary menu on the card: Lookup, Focus neighbors, AI self-check, Delete.
    const cardMore = el('details', 'kg-card-more');
    const cardMoreSummary = el('summary', 'kg-card-more-trigger', '⋯');
    cardMoreSummary.title = tr('More card actions', '更多卡片操作');
    cardMoreSummary.setAttribute('aria-label', cardMoreSummary.title);
    const cardMoreMenu = el('div', 'kg-card-more-menu');
    const lookupBtn = button(tr('Find evidence in book', '反查书中依据'), () => {
      cardMore.open = false;
      inspect(n, false, cardMoreSummary);
    }, 'kg-card-lookup kg-lookup');
    const focusCardBtn = button(focused ? tr('Exit neighbors view', '退出关联视图') : tr('Show neighbors', '仅看关联'), () => {
      cardMore.open = false;
      if (draft) setDraft(null);
      focused = !focused;
      isolated = false;
      search.value = '';
      searchClear.hidden = true;
      userMoved = false;
      draw();
      showCard();
    }, 'kg-card-focus kg-focus');
    let masteryEl = null;
    const masteryBtn = button(tr('Agent self-check', 'Agent 自测'), () => {
      cardMore.open = false;
      if (masteryEl) {
        masteryEl.open = true;
        masteryEl.scrollIntoView?.({ block: 'nearest' });
        masteryEl.querySelector('summary')?.focus({ preventScroll: true });
      }
    }, 'kg-card-mastery');
    const removeBtn = button(tr('Delete card…', '删除卡片…'), () => {
      cardMore.open = false;
      confirmRemoval(n);
    }, 'kg-card-remove');
    cardMoreMenu.append(lookupBtn, focusCardBtn, masteryBtn, removeBtn);
    cardMore.append(cardMoreSummary, cardMoreMenu);
    cardMore.addEventListener('focusout', e => {
      if (e.relatedTarget && !cardMore.contains(e.relatedTarget)) cardMore.open = false;
    });
    cardTools.append(cardMore);

    cardActions.append(cardTools);
    container.append(cardActions);

    if (editForm) container.append(editForm);
    if (!editForm && n.aliases) container.append(el('p', 'kg-draft-help kg-card-aliases', tr(`Aliases: ${n.aliases}`, `别名：${n.aliases}`)));
    if (n.summary) {
      const summary = el('div', 'kg-summary');
      renderMdMathInto(summary, n.summary);
      // Keep the rendered math/Markdown preview, not a duplicate text field.
      if (!editForm || summary.textContent.trim() !== n.summary.trim()) container.append(summary);
    }
    if (!editForm && n.quote) {
      const sourceCard = el('div', 'kg-quote-card');
      sourceCard.append(el('blockquote', '', n.quote));
      container.append(sourceCard);
    }

    if (n.evidence?.length) {
      const evidence = el('details', 'kg-disclosure kg-card-evidence');
      evidence.open = openEvidence.has(n.id) || n.evidence.length <= 2;
      evidence.append(el('summary', '', tr('Pinned evidence', '已存依据') + ` · ${n.evidence.length}`));
      evidence.addEventListener('toggle', () => {
        if (!evidence.isConnected) return;
        if (evidence.open) openEvidence.add(n.id);
        else openEvidence.delete(n.id);
      });
      for (const hit of n.evidence) {
        const row = el('div', 'kg-connection kg-evidence-row');
        const top = el('div', 'kg-conn-top');
        const unpin = button('×', () => change('unpin', { ...hit, id: n.id }), 'kg-unpin kg-icon-x');
        unpin.title = tr('Unpin source', '移除依据');
        unpin.setAttribute('aria-label', unpin.title);
        top.append(button(roleName(hit.role) + ' · p.' + hit.page, () => jump(hit), 'kg-source'), unpin);
        row.append(top, el('small', '', hit.quote));
        evidence.append(row);
      }
      container.append(evidence);
    }

    const relatedEdges = data.edges.filter(e => e.source === n.id || e.target === n.id);
    const names = new Map(data.nodes.map(it => [it.id, it.name]));
    if (relatedEdges.length) {
      container.append(el('h3', 'kg-sec-title', tr('Connections', '关联关系') + ` · ${relatedEdges.length}`));
      for (const edge of relatedEdges) {
        const row = el('div', 'kg-connection');
        const other = edge.source === n.id ? edge.target : edge.source;
        const top = el('div', 'kg-conn-top');
        const a = names.get(edge.source), b = names.get(edge.target);
        const editConnection = button(tr('Edit link', '编辑连线'), () => openLinkEditor(edge), 'kg-connection-edit');
        const unlinkBtn = button('×', () => change('unlink', edge), 'kg-icon-x');
        unlinkBtn.title = tr('Unlink', '移除关系');
        unlinkBtn.setAttribute('aria-label', unlinkBtn.title);
        top.append(
          button(edgeTitle(edge.relation, a, b), () => follow(other), 'kg-follow'),
          editConnection,
          unlinkBtn,
        );
        const meta = el('small', 'kg-conn-meta',
          `${relationSentence(edge.relation, a, b)} · ${weightDots(edge.weight)}${edge.reason ? ' · ' + edge.reason : ''}`);
        row.append(top, meta);
        container.append(row);
      }
    }

    linkAI.mount(n, container);

    // Optional AI self-check: mounted collapsed (zero requests until opened).
    masteryEl = masteryPanel({
      doc, node: n, current: () => current() && selected?.id === n.id, expanded: reopenMastery,
      async onChange() {
        await syncGraph();
        if (!current() || action || selected?.id !== n.id || !container.isConnected) return;
        if (draft?.kind === 'edit' && !draft.dirty) edit(selected, {}, null, true);
        else if (!draft && detailsOpen) showCard(true);
      },
    });
    container.append(masteryEl);
  }

  await change('read');
  if (initialize && current() && !error.textContent) inspect(null, true, initBtn);
}
