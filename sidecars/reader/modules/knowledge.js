// A local map is scoped to one reader session and one PDF fingerprint.
import { inspectBook, roleName } from './book-index.js';
export { candidates, lookup } from './book-index.js';
import { apiPost } from './api.js';
import { M1State, tr } from './state.js';
import { on } from './bus.js';
import { renderMdMathInto } from './md-math.js';
import { masteryPanel } from './knowledge-mastery.js';
import { bindConnectionPort, connectionForm, directedRelation, edgeTitle, relationSentence } from './knowledge-links.js';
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
    // Seamless edgeless atmospheric starlight halo (fades to 0 well before radius edge)
    const coronaId = stage === 1 ? 'kg-corona-s1' : mentions >= 3 ? 'kg-corona-s3' : 'kg-corona-s2';
    const coronaR = stage === 1 ? 48 : 54 + mentions * 2;
    icon.append(svg('circle', {
      cx, cy, r: coronaR, fill: `url(#${coronaId})`, class: 'kg-star-corona',
    }));

    // Star-shaped outward-radiating light flare waves (no circular stroke rings!)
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

    // Tapered outward starlight diffraction rays
    const rays = svg('g', { class: 'kg-star-rays' });
    const mainReach = stage === 1 ? 36 : 45 + mentions * 3.5;
    const diagReach = stage === 1 ? 23 : 30 + mentions * 2.8;
    const wMain = stage === 1 ? 1.4 : 1.9 + mentions * 0.15;
    const wDiag = stage === 1 ? 0.9 : 1.25;
    const rayFill = stage >= 2 && mentions >= 3 ? '#fef9c3' : '#ccf4ff';
    // Cardinal N/S and E/W tapered flare spikes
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
    // Diagonal 45° secondary radiating rays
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

function starEdgePath(a, b, idx, relation) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const dist = Math.hypot(dx, dy) || 1;
  const curve = Math.min(44, dist * 0.14) * (idx % 2 ? 1 : -1);
  const mx = (a.x + b.x) / 2 - (dy / dist) * curve;
  const my = (a.y + b.y) / 2 + (dx / dist) * curve;
  if (directedRelation(relation)) {
    const midX = 0.25 * a.x + 0.5 * mx + 0.25 * b.x;
    const midY = 0.25 * a.y + 0.5 * my + 0.25 * b.y;
    const c1x = (a.x + mx) / 2;
    const c1y = (a.y + my) / 2;
    const c2x = (mx + b.x) / 2;
    const c2y = (my + b.y) / 2;
    return `M${a.x.toFixed(1)} ${a.y.toFixed(1)} Q${c1x.toFixed(1)} ${c1y.toFixed(1)} ${midX.toFixed(1)} ${midY.toFixed(1)} Q${c2x.toFixed(1)} ${c2y.toFixed(1)} ${b.x.toFixed(1)} ${b.y.toFixed(1)}`;
  }
  return `M${a.x.toFixed(1)} ${a.y.toFixed(1)} Q${mx.toFixed(1)} ${my.toFixed(1)} ${b.x.toFixed(1)} ${b.y.toFixed(1)}`;
}

const KG_DOCK_WIDTH_KEY = 'pdf_reader_kg_dock_width_pct';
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
    activePanel.close();
  }
  const stageEl = document.getElementById('stage');
  let docked = Boolean(stageEl);
  let dockWidthPct = loadDockWidthPct();
  let preferredDockWidthPct = dockWidthPct;
  let ignoreCloses = 0;

  const dialog = el('dialog', 'kg-dialog');
  dialog.id = 'knowledge-map';
  dialog.setAttribute('aria-label', tr('Knowledge map', '知识导图'));
  const resizer = el('div', 'kg-resizer hidden');
  resizer.id = 'kg-resizer';
  resizer.setAttribute('role', 'separator');
  resizer.setAttribute('aria-orientation', 'vertical');
  resizer.setAttribute('aria-label', tr('Resize knowledge map sidebar', '拖动调整知识导图宽度'));
  resizer.tabIndex = 0;

  const bar = el('header', 'kg-bar');
  const body = el('div', 'kg-body');
  const stageWrap = el('div', 'kg-stage-wrap');
  const frame = el('div', 'kg-frame');
  const viewport = el('div', 'kg-viewport');
  const graph = el('div', 'kg-graph');
  const canvasBar = el('div', 'kg-canvas-bar');
  const hud = el('div', 'kg-hud');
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
  frame.append(viewport);
  stageWrap.append(frame, canvasBar, hud);
  body.append(stageWrap, sheetResizer, details);
  dialog.append(createStarDefs(), bar, error, body);
  if (stageEl) stageEl.prepend(dialog, resizer);
  else document.body.append(dialog);

  let sim = null;
  function stopSim() {
    if (sim?.raf) {
      cancelAnimationFrame(sim.raf);
      sim.raf = 0;
    }
  }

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
    if (d?.id !== doc.id || d?.fp !== doc.fp) dialog.close();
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
    stopSim();
    linkAI.close();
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
    }
  });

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
  let detailsOpen = true;
  const savedPositions = new Map();
  let suppressClickId = null;
  let linkSource = '';
  let linkUndo = '';
  const linkAI = linkAssistant({ doc, current, page: () => bridge.page, pageCount: () => bridge.pageCount,
    nodes: () => data.nodes, jump, setGraph: applyLinkGraph, el, button });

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
  const search = el('input', 'kg-search');
  search.placeholder = tr('Search…', '搜索知识点…');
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
  const filter = button(tr('Isolated', '孤立'), () => {
    focused = false;
    isolated = !isolated;
    userMoved = false;
    draw();
  }, 'kg-isolated');
  const linkButton = button(tr('Connect', '连线'), () => {
    if (linkSource) return cancelLinkMode();
    if (!selected) return;
    const source = selected.id;
    focused = isolated = false;
    search.value = '';
    draw();
    startLinkMode(source);
    [...graph.querySelectorAll('.kg-node')].find(n => n.dataset.id !== source)?.focus({ preventScroll: true });
  }, 'kg-connect');
  linkButton.setAttribute('aria-pressed', 'false');
  linkButton.title = tr('Select another card to connect it', '选择另一张卡片连线');
  const undoButton = button('↶', () => change('undo_link', { token: linkUndo }), 'kg-link-undo');
  undoButton.title = tr('Undo last connection edit', '撤销最近的连线修改');
  undoButton.setAttribute('aria-label', undoButton.title);
  undoButton.hidden = true;
  const hint = el('small', 'kg-link-hint');
  hint.setAttribute('role', 'status');
  hint.hidden = true;
  const addBtn = button(tr('+ Add', '＋ 知识点'), () => edit(), 'kg-add');
  addBtn.title = tr('New concept', '新增知识点');
  const dockBtn = button('', () => setDocked(!docked), 'kg-dock-toggle');
  const closeBtn = button('×', () => dialog.close(), 'kg-close');
  closeBtn.title = tr('Close (Esc)', '关闭 (Esc)');
  closeBtn.setAttribute('aria-label', tr('Close', '关闭'));

  const filterChips = el('div', 'kg-filter-chips');
  filterChips.append(focus, filter, linkButton, undoButton);
  canvasBar.append(search, filterChips, hint);

  const barActions = el('div', 'kg-bar-actions');
  barActions.append(mode, addBtn, linkAI.label);
  if (stageEl) barActions.append(dockBtn);
  barActions.append(closeBtn);
  bar.append(brand, barActions);

  function startLinkMode(source) {
    linkSource = source;
    const n = data.nodes.find(n => n.id === source);
    linkButton.setAttribute('aria-pressed', 'true');
    graph.classList.add('kg-linking');
    hint.textContent = tr(`Choose a target for ${n?.name || ''}. Esc cancels.`, `为 ${n?.name || ''} 选择目标，Esc 取消。`);
    hint.hidden = false;
  }

  function cancelLinkMode() {
    linkSource = '';
    linkButton.setAttribute('aria-pressed', 'false');
    graph.classList.remove('kg-linking');
    hint.hidden = true;
  }

  function linkTarget(id) {
    const source = data.nodes.find(n => n.id === linkSource);
    if (!source || source.id === id || !data.nodes.some(n => n.id === id)) return;
    openLinkEditor(source, id);
  }

  function openLinkEditor(source, target, original = null) {
    cancelLinkMode();
    setDetailsOpen(true);
    details.replaceChildren(connectionForm({
      source, target, original, canvas: true, nodes: data.nodes, el, field, button, change, cancel: showCard,
    }));
    details.scrollTop = 0;
    details.querySelector('[name=relation]')?.focus();
  }

  dialog.addEventListener('keydown', e => {
    if (e.key !== 'Escape' || (!linkSource && !details.querySelector('.kg-link-preview'))) return;
    e.preventDefault();
    e.stopPropagation();
    cancelLinkMode();
    showCard();
    linkButton.focus();
  });

  function setDocked(nextDocked) {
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

  // Left-sidebar resizer (drag, double-click reset, keyboard arrows)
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

  // Vertical sheet pull-handle for stacked/docked details & edit form (drag up to expand, drag down to shrink/collapse)
  let sheetDrag = null;
  const applySheetHeight = px => {
    const bh = body.clientHeight || 0;
    const stacked = getComputedStyle(body).display === 'flex';
    const reserve = stacked ? Math.min(110, bh * 0.3) : 0;
    const maxH = Math.max(0, bh - sheetResizer.offsetHeight - reserve);
    const minH = Math.min(84, maxH * 0.65);
    const clamped = Math.max(minH, Math.min(maxH, Math.round(px)));
    body.style.setProperty('--kg-sheet-height', `${clamped}px`);
  };
  sheetResizer.addEventListener('pointerdown', e => {
    if (sheetDrag || e.button !== 0 || !detailsOpen) return;
    e.preventDefault();
    const curH = details.getBoundingClientRect().height;
    sheetDrag = { id: e.pointerId, startY: e.clientY, startH: curH, lastH: curH };
    document.body.classList.add('kg-sheet-resizing');
    try { sheetResizer.setPointerCapture(e.pointerId); } catch {}
  });
  sheetResizer.addEventListener('pointermove', e => {
    if (!sheetDrag || e.pointerId !== sheetDrag.id) return;
    const nextH = sheetDrag.startH + (sheetDrag.startY - e.clientY);
    sheetDrag.lastH = nextH;
    applySheetHeight(nextH);
  });
  const endSheetDrag = e => {
    if (!sheetDrag || (e && e.pointerId !== undefined && e.pointerId !== sheetDrag.id)) return;
    const finalH = sheetDrag.lastH;
    sheetDrag = null;
    document.body.classList.remove('kg-sheet-resizing');
    try { if (e?.pointerId !== undefined) sheetResizer.releasePointerCapture(e.pointerId); } catch {}
    if (e.type === 'pointerup' && finalH < 64 && !details.querySelector('.kg-edit-form, .kg-results')) {
      setDetailsOpen(false);
    }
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
  document.getElementById('btn-knowledge')?.classList.add('active');
  activePanel = {
    dialog,
    docId: doc.id,
    fp: doc.fp,
    isOpen: () => dialog.open,
    close: () => dialog.close(),
    inspect: () => inspect(),
  };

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
    viewport.style.transform = `translate(${view.x.toFixed(1)}px, ${view.y.toFixed(1)}px) scale(${view.scale.toFixed(3)})`;
    zoomLabel.textContent = `${Math.round(view.scale * 100)}%`;
  }

  function fitView() {
    if (focused || !canvasSize.width || !canvasSize.height) return applyTransform();
    const fw = frame.clientWidth;
    const fh = frame.clientHeight;
    if (fw < 80 || fh < 80) return;
    let minX = 0, maxX = canvasSize.width, minY = 0, maxY = canvasSize.height;
    if (stars && sim?.nodes?.length) {
      minX = Infinity; maxX = -Infinity; minY = Infinity; maxY = -Infinity;
      for (const n of sim.nodes) {
        if (n.x < minX) minX = n.x;
        if (n.x > maxX) maxX = n.x;
        if (n.y < minY) minY = n.y;
        if (n.y > maxY) maxY = n.y;
      }
      const sparse = sim.nodes.length <= 2;
      const padX = sparse ? 84 : 112;
      const padY = sparse ? 68 : 92;
      minX -= padX; maxX += padX; minY -= padY; maxY += padY;
    }
    const bw = Math.max(200, maxX - minX);
    const bh = Math.max(170, maxY - minY);
    const topSafe = 46;
    const scale = Math.max(0.45, Math.min(1.08, Math.min((fw - 28) / bw, (fh - topSafe - 24) / bh)));
    view.scale = scale;
    view.x = (fw - bw * scale) / 2 - minX * scale;
    view.y = topSafe + (fh - topSafe - bh * scale) / 2 - minY * scale;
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

  // Drag-to-pan on empty canvas space + tap empty space to tuck details + two-finger pan (zoom strictly via bottom HUD)
  let drag = null;
  frame.addEventListener('pointerdown', e => {
    if (focused || e.button !== 0 || e.target.closest('.kg-node, button, input, select')) return;
    drag = { id: e.pointerId, sx: e.clientX, sy: e.clientY, vx: view.x, vy: view.y, moved: false };
    frame.classList.add('is-dragging');
    try { frame.setPointerCapture(e.pointerId); } catch {}
  });
  frame.addEventListener('pointermove', e => {
    if (!drag || e.pointerId !== drag.id) return;
    const dx = e.clientX - drag.sx;
    const dy = e.clientY - drag.sy;
    if (!drag.moved && Math.hypot(dx, dy) >= 4) drag.moved = true;
    view.x = drag.vx + dx;
    view.y = drag.vy + dy;
    userMoved = true;
    applyTransform();
  });
  const endDrag = e => {
    if (!drag || e.pointerId !== drag.id) return;
    const wasTap = !drag.moved;
    drag = null;
    frame.classList.remove('is-dragging');
    if (e.type === 'pointerup' && wasTap && detailsOpen && !details.querySelector('.kg-edit-form, .kg-results')) {
      setDetailsOpen(false);
    }
  };
  frame.addEventListener('pointerup', endDrag);
  frame.addEventListener('pointercancel', endDrag);
  frame.addEventListener('wheel', e => {
    if (focused || !canvasSize.width) return;
    e.preventDefault();
    e.stopPropagation();
    // Zooming is intentionally restricted to the bottom HUD buttons (− / + / Fit).
    // Ignore trackpad pinch (ctrlKey/metaKey) while using two-finger scroll for smooth 2D panning.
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

  function renderLegend() {
    canvasBar.classList.toggle('hidden', !data.nodes.length);
    search.classList.toggle('hidden', focused);
    linkButton.disabled = !selected || data.nodes.length < 2;
    undoButton.hidden = !linkUndo;
  }

  function applyLinkGraph(snapshot) {
    if (!current() || !snapshot || snapshot.revision < data.revision) return;
    const id = selected?.id || snapshot.selected;
    data = snapshot;
    linkUndo = snapshot.link_undo || '';
    selected = data.nodes.find(n => n.id === id) || data.nodes[0];
    if (details.querySelector('.kg-edit-form, .kg-link-preview, .kg-results')) {
      // Do not discard a draft just because another request finished.
      undoButton.hidden = !linkUndo;
      return;
    }
    draw();
    showCard();
  }

  async function change(op, fields = {}) {
    if (busy || !current()) return;
    busy = true;
    error.textContent = '';
    body.inert = true;
    bar.inert = true;
    try {
      const link_grant = op === 'add' ? linkAI.grant : null;
      const res = await apiPost('/api/knowledge', { ...fields, ...(link_grant ? { link_grant } : {}),
        doc: doc.id, fp: doc.fp, revision: data.revision, op, delta: true });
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
      selected = data.nodes.find(n => n.id === res.selected) || data.nodes[0];
      if (op === 'add' || op === 'accept_graph') { isolated = focused = false; search.value = ''; userMoved = false; }
      if (!selected) focused = false;
      draw();
      showCard();
      if (res.link_ai_request) void linkAI.afterSave(res);
    } catch (err) {
      error.textContent = err.message;
    } finally {
      bar.inert = body.inert = false;
      busy = false;
    }
  }

  function follow(id) {
    if (linkSource) return linkTarget(id);
    selected = data.nodes.find(n => n.id === id);
    search.value = '';
    isolated = false;
    draw();
    showCard();
  }

  function drawFocus() {
    stopSim();
    sim = null;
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
    renderLegend();
  }

  function draw() {
    const { nodes, edges } = data;
    const connected = new Set(edges.flatMap(e => [e.source, e.target]));
    const term = search.value.trim().toLowerCase();
    const visible = nodes.filter(n => (!isolated || !connected.has(n.id))
      && (n.name + ' ' + n.aliases).toLowerCase().includes(term));
    if (!visible.includes(selected) && !linkSource && !details.querySelector('.kg-form [name=name]')) {
      selected = visible[0];
      showCard();
    }
    const rank = ranks(nodes, edges);
    mode.textContent = stars ? tr('Route', '路线') : tr('Stars', '星图');
    mode.setAttribute('aria-pressed', 'false');
    filter.setAttribute('aria-pressed', String(isolated));
    stats.textContent = nodes.length ? `${nodes.filter(n => n.stage).length}/${nodes.length}` : '';
    stats.title = nodes.filter(n => n.stage).length + '/' + nodes.length + tr(' learned', ' 已学');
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
      stopSim();
      sim = null;
      canvasSize = { width: 0, height: 0 };
      const empty = el('div', 'kg-empty-wrap');
      empty.append(brandMark(), el('p', 'kg-empty', nodes.length
        ? tr('No matching concepts', '没有匹配的知识点')
        : tr('Add a concept with +, or use ··· → Initialize PDF to scan the book.', '点右上角「＋ 知识点」添加，或从顶部 ··· 菜单进入「PDF 初始化」。')));
      graph.append(empty);
      applyTransform();
      renderLegend();
      return;
    }

    stopSim();
    sim = null;
    const layout = stars ? constellationLayout(visible, edges, rank) : routeLayout(visible, rank);
    const { positions: ordered, width, height } = layout;
    if (stars) {
      // Preserve dragged positions across redraws; seed brand-new nodes near a neighbor or baseline.
      const simNodes = visible.map(n => {
        let pos = savedPositions.get(n.id);
        if (!pos) {
          const linked = edges.find(e => (e.source === n.id && savedPositions.has(e.target))
            || (e.target === n.id && savedPositions.has(e.source)));
          if (linked) {
            const peer = savedPositions.get(linked.source === n.id ? linked.target : linked.source);
            const base = ordered.get(n.id);
            const ang = Math.atan2(base.y - height / 2, base.x - width / 2);
            pos = { x: peer.x + Math.cos(ang) * 185, y: peer.y + Math.sin(ang) * 155 };
          } else {
            pos = { ...ordered.get(n.id) };
          }
          savedPositions.set(n.id, pos);
        }
        return { id: n.id, x: pos.x, y: pos.y, vx: 0, vy: 0, pinned: false, el: null };
      });
      const byId = new Map(simNodes.map(n => [n.id, n]));
      sim = { nodes: simNodes, byId, edges: [], alpha: 0, raf: 0, lastTime: 0, dragging: null };
      for (const sn of simNodes) ordered.set(sn.id, sn);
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
        d = starEdgePath(a, b, idx, e.relation);
      } else {
        const x1 = a.x + 86, x2 = b.x - 86;
        const ctrl = Math.max(36, Math.abs(x2 - x1) * 0.44);
        d = `M${x1} ${a.y} C${x1 + ctrl} ${a.y}, ${x2 - ctrl} ${b.y}, ${x2} ${b.y}`;
      }
      const stroke = stars ? relationStroke(e.relation) : 'currentColor';
      const litEndpoints = (nodeById.get(e.source)?.stage || 0) > 0 || (nodeById.get(e.target)?.stage || 0) > 0;
      const boundEls = [];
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
        boundEls.push(aura);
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
      else if (directedRelation(e.relation)) path.setAttribute('marker-mid', 'url(#kg-star-arrow)');
      if (e.relation !== 'requires') path.setAttribute('stroke-dasharray',
        { related: '2 5', contrasts: '8 3 2 3', applies: '7 4' }[e.relation] || '6 4');
      const annotation = svg('title');
      annotation.textContent = relationSentence(e.relation, nodeById.get(e.source).name, nodeById.get(e.target).name);
      path.append(annotation);
      lines.append(path);
      edgeEls.push(path);
      boundEls.push(path);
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
        boundEls.push(flow);
      }
      if (stars && sim) {
        sim.edges.push({ a, b, idx, relation: e.relation, weight: e.weight || 2, els: boundEls });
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
      if (sim?.dragging && id !== sim.dragging.id) return;
      graph.classList.toggle('kg-has-hover', Boolean(id));
      const lit = id ? adjacent.get(id) : null;
      for (const [nid, nodeEl] of nodeEls.entries()) {
        nodeEl.classList.toggle('is-lit', Boolean(lit && lit.has(nid)));
      }
      for (const edgeEl of edgeEls) {
        edgeEl.classList.toggle('is-lit', Boolean(id && (edgeEl.dataset.source === id || edgeEl.dataset.target === id)));
      }
    }

    function updateStarDOM() {
      if (!sim) return;
      for (const sn of sim.nodes) {
        if (!sn.el) continue;
        sn.el.style.setProperty('--kg-x', `${sn.x.toFixed(1)}px`);
        sn.el.style.setProperty('--kg-y', `${sn.y.toFixed(1)}px`);
      }
      for (const se of sim.edges) {
        const d = starEdgePath(se.a, se.b, se.idx, se.relation);
        for (const edgeEl of se.els) edgeEl.setAttribute('d', d);
      }
    }

    function wakeSim(heat = 0.85) {
      if (!sim || !stars || focused) return;
      sim.alpha = Math.max(sim.alpha, heat);
      if (sim.raf) return;
      const activeSim = sim;
      activeSim.lastTime = performance.now();
      const reducedMotion = Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches);
      const tick = now => {
        if (sim !== activeSim || !current()) {
          activeSim.raf = 0;
          return;
        }
        const dt = Math.min(2, Math.max(0.5, (now - activeSim.lastTime) / 16.67));
        activeSim.lastTime = now;
        const sNodes = activeSim.nodes;
        const nCount = sNodes.length;
        const alpha = activeSim.alpha;

        // 1. Pairwise soft repulsion keeps stars airy & clears space when dragging through a cluster.
        if (nCount >= 2 && nCount <= 180) {
          const cutoff2 = 320 * 320;
          for (let i = 0; i < nCount; i += 1) {
            const na = sNodes[i];
            for (let j = i + 1; j < nCount; j += 1) {
              const nb = sNodes[j];
              const dx = nb.x - na.x;
              const dy = nb.y - na.y;
              const d2 = dx * dx + dy * dy;
              if (d2 < cutoff2) {
                const dist = Math.sqrt(d2) || 0.5;
                const force = (4800 / (d2 + 260)) * alpha * dt;
                const fx = (dx / dist) * force;
                const fy = (dy / dist) * force;
                if (!na.pinned) { na.vx -= fx; na.vy -= fy; }
                if (!nb.pinned) { nb.vx += fx; nb.vy += fy; }
              }
            }
          }
        }

        // 2. Elastic edge springs (Hooke's law) so linked stars follow organically like Obsidian.
        for (const se of activeSim.edges) {
          const dx = se.b.x - se.a.x;
          const dy = se.b.y - se.a.y;
          const dist = Math.hypot(dx, dy) || 0.5;
          const ideal = 195 - (se.weight - 1) * 18;
          const k = (0.055 + se.weight * 0.018) * alpha * dt;
          const pull = (dist - ideal) * k;
          const fx = (dx / dist) * pull;
          const fy = (dy / dist) * pull;
          if (!se.a.pinned) { se.a.vx += fx; se.a.vy += fy; }
          if (!se.b.pinned) { se.b.vx -= fx; se.b.vy -= fy; }
        }

        // 3. Soft live-centroid gravity keeps disconnected stars nearby without rubber-banding drags back.
        if (nCount >= 2) {
          let cx = 0, cy = 0;
          for (const sn of sNodes) { cx += sn.x; cy += sn.y; }
          cx /= nCount; cy /= nCount;
          const cg = 0.0024 * alpha * dt;
          for (const sn of sNodes) {
            if (sn.pinned) continue;
            sn.vx += (cx - sn.x) * cg;
            sn.vy += (cy - sn.y) * cg;
          }
        }

        // 4. Critically damped integration.
        const damp = Math.pow(reducedMotion ? 0.65 : 0.82, dt);
        let maxSpeed = 0;
        for (const sn of sNodes) {
          if (sn.pinned) {
            sn.vx = 0;
            sn.vy = 0;
            savedPositions.set(sn.id, { x: sn.x, y: sn.y });
            continue;
          }
          sn.vx *= damp;
          sn.vy *= damp;
          const speed = Math.hypot(sn.vx, sn.vy);
          if (speed > 32) {
            sn.vx = (sn.vx / speed) * 32;
            sn.vy = (sn.vy / speed) * 32;
          }
          sn.x += sn.vx * dt;
          sn.y += sn.vy * dt;
          if (speed > maxSpeed) maxSpeed = speed;
          savedPositions.set(sn.id, { x: sn.x, y: sn.y });
        }

        updateStarDOM();

        if (activeSim.dragging) {
          activeSim.alpha = Math.max(activeSim.alpha * Math.pow(0.99, dt), 0.55);
          activeSim.raf = requestAnimationFrame(tick);
        } else {
          activeSim.alpha *= Math.pow(reducedMotion ? 0.84 : 0.955, dt);
          if (activeSim.alpha > 0.015 || maxSpeed > 0.14) {
            activeSim.raf = requestAnimationFrame(tick);
          } else {
            activeSim.alpha = 0;
            activeSim.raf = 0;
          }
        }
      };
      activeSim.raf = requestAnimationFrame(tick);
    }

    function selectNode(n) {
      if (linkSource) return linkTarget(n.id);
      selected = n;
      focus.disabled = !selected;
      for (const [nid, nodeEl] of nodeEls.entries()) {
        nodeEl.setAttribute('aria-pressed', String(nid === selected?.id));
      }
      setDetailsOpen(true);
      for (const port of graph.querySelectorAll('.kg-link-port')) port.remove();
      addPort(nodeEls.get(n.id), n);
      showCard();
    }

    function addPort(b, n) {
      if (!b || data.nodes.length < 2) return;
      const port = el('span', 'kg-link-port');
      port.title = tr('Drag to another knowledge card', '拖到另一个知识点建立关系');
      port.setAttribute('aria-hidden', 'true');
      b.append(port);
      bindConnectionPort(port, { frame, source: n, select: linkTarget, begin: startLinkMode, cancel: cancelLinkMode, svg });
    }

    for (const n of visible) {
      const b = button('', () => {
        if (suppressClickId === n.id) {
          suppressClickId = null;
          return;
        }
        selectNode(n);
      }, 'kg-node');
      const pos = ordered.get(n.id);
      if (stars && sim) {
        const sn = sim.byId.get(n.id);
        sn.el = b;
        b.style.setProperty('--kg-x', `${sn.x.toFixed(1)}px`);
        b.style.setProperty('--kg-y', `${sn.y.toFixed(1)}px`);
      } else {
        b.style.left = pos.x + 'px';
        b.style.top = pos.y + 'px';
      }
      b.dataset.id = n.id;
      b.dataset.stage = n.stage;
      b.dataset.mentions = Math.min(n.mentions || 0, 4);
      b.dataset.origin = n.origin;
      b.setAttribute('aria-pressed', String(n.id === selected?.id));
      b.title = `${n.name} · ${types[n.origin] || n.origin} · ${stages[n.stage]}`;
      if (stars) b.append(star(n, 74));
      b.append(el('span', 'kg-node-label', n.name));
      if (!stars) b.append(el('small', 'kg-node-sub', stages[n.stage]));
      if (n.id === selected?.id) addPort(b, n);
      b.addEventListener('mouseenter', () => setHover(n.id));
      b.addEventListener('mouseleave', () => setHover(null));

      if (stars && sim) {
        const sn = sim.byId.get(n.id);
        let nodeDrag = null;
        b.addEventListener('pointerdown', e => {
          if (e.button !== 0 || !sim || linkSource) return;
          e.stopPropagation();
          const rect = frame.getBoundingClientRect();
          const gx = (e.clientX - rect.left - view.x) / view.scale;
          const gy = (e.clientY - rect.top - view.y) / view.scale;
          nodeDrag = {
            pointerId: e.pointerId,
            startClientX: e.clientX,
            startClientY: e.clientY,
            grabDx: sn.x - gx,
            grabDy: sn.y - gy,
            vx: 0,
            vy: 0,
            moved: false,
          };
          try { b.setPointerCapture(e.pointerId); } catch {}
        });
        b.addEventListener('pointermove', e => {
          if (!nodeDrag || e.pointerId !== nodeDrag.pointerId || !sim) return;
          const dist = Math.hypot(e.clientX - nodeDrag.startClientX, e.clientY - nodeDrag.startClientY);
          if (!nodeDrag.moved && dist >= 4.5) {
            nodeDrag.moved = true;
            sn.pinned = true;
            sim.dragging = sn;
            b.classList.add('is-dragging-node');
            frame.classList.add('is-node-dragging');
            setHover(n.id);
          }
          if (!nodeDrag.moved) return;
          const rect = frame.getBoundingClientRect();
          const gx = (e.clientX - rect.left - view.x) / view.scale;
          const gy = (e.clientY - rect.top - view.y) / view.scale;
          const nx = gx + nodeDrag.grabDx;
          const ny = gy + nodeDrag.grabDy;
          nodeDrag.vx = clamp(nx - sn.x, -14, 14);
          nodeDrag.vy = clamp(ny - sn.y, -14, 14);
          sn.x = nx;
          sn.y = ny;
          sn.vx = 0;
          sn.vy = 0;
          savedPositions.set(sn.id, { x: sn.x, y: sn.y });
          userMoved = true;
          updateStarDOM();
          wakeSim(0.9);
        });
        const finishNodeDrag = e => {
          if (!nodeDrag || e.pointerId !== nodeDrag.pointerId) return;
          const wasMoved = nodeDrag.moved;
          const releaseVx = nodeDrag.vx;
          const releaseVy = nodeDrag.vy;
          nodeDrag = null;
          try { b.releasePointerCapture(e.pointerId); } catch {}
          if (wasMoved) {
            sn.pinned = false;
            sn.vx = releaseVx * 0.32;
            sn.vy = releaseVy * 0.32;
            if (sim?.dragging === sn) sim.dragging = null;
            b.classList.remove('is-dragging-node');
            frame.classList.remove('is-node-dragging');
            suppressClickId = n.id;
            setTimeout(() => { if (suppressClickId === n.id) suppressClickId = null; }, 50);
            wakeSim(0.55);
          }
        };
        b.addEventListener('pointerup', finishNodeDrag);
        b.addEventListener('pointercancel', finishNodeDrag);
      }

      graph.append(b);
      nodeEls.set(n.id, b);
    }

    if (!userMoved) fitView();
    else applyTransform();
    renderLegend();
  }

  function edit(node = {}, seed = {}) {
    cancelLinkMode();
    resetSheetHeight();
    setDetailsOpen(true);
    details.replaceChildren();
    const form = el('form', 'kg-form kg-edit-form');
    details.scrollTop = 0;
    const sample = node.id ? node : seed;
    const cancelEdit = seed.candidate ? () => inspect() : showCard;
    const formHead = el('div', 'kg-form-head');
    formHead.append(el('h3', 'kg-sec-title', node.id ? tr('Edit concept', '编辑知识点') : tr('New concept', '新知识点')));
    if (seed.candidate) {
      formHead.append(button(tr('Back to results', '返回结果'), cancelEdit, 'kg-ghost-btn'));
    }
    form.append(formHead);
    const name = field(form, tr('Name', '名称'), 'name', sample.name);
    name.required = true;
    name.maxLength = 100;
    const metaRow = el('div', 'kg-form-grid');
    const type = field(metaRow, tr('Type', '类型'), 'origin', sample.origin || 'concept', types);
    const page = field(metaRow, tr('PDF page', 'PDF 页码'), 'page', sample.page || bridge.page);
    page.type = 'number';
    page.min = 1;
    page.max = bridge.pageCount;
    form.append(metaRow);
    field(form, tr('Aliases, separated by commas', '别名（逗号分隔）'), 'aliases', sample.aliases);
    const summary = field(form, tr('Explanation or external source', '解释或书外来源'), 'summary', sample.summary);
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
    actions.append(button(tr('Cancel', '取消'), cancelEdit, 'kg-ghost-btn'), save);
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
    if (res.revision !== data.revision) linkUndo = '';
    data = res;
    if (selected) selected = data.nodes.find(n => n.id === selected.id) || data.nodes[0];
    draw();
    return data;
  }

  function inspect(node = null, autoOpenAi = false) {
    cancelLinkMode();
    resetSheetHeight();
    setDetailsOpen(true);
    inspectBook({ doc, node, data, sync: syncGraph, autoOpenAi, details, current, error, edit, jump, change, showCard, el, button });
  }

  function jump(n) {
    if (!current()) return;
    if (!docked) dialog.close();
    bridge.locateEvidence(n);
  }

  function cardIcon(kind) {
    const ico = svg('svg', { class: 'kg-card-ico', viewBox: '0 0 24 24', 'aria-hidden': 'true' });
    if (kind === 'chevron') {
      ico.append(svg('path', { d: 'm6 9 6 6 6-6' }));
    } else if (kind === 'search') {
      ico.append(svg('circle', { cx: '11', cy: '11', r: '7' }), svg('path', { d: 'm20 20-3.5-3.5' }));
    } else if (kind === 'edit') {
      ico.append(
        svg('path', { d: 'M12 20h9' }),
        svg('path', { d: 'M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z' }),
      );
    } else if (kind === 'jump') {
      ico.append(svg('path', { d: 'M7 17 17 7' }), svg('path', { d: 'M9 7h8v8' }));
    }
    return ico;
  }

  function showCard(reopenMastery = false) {
    resetSheetHeight();
    details.replaceChildren();
    details.scrollTop = 0;
    const n = selected;
    if (!n) {
      setDetailsOpen(false);
      return;
    }
    setDetailsOpen(true);

    const head = el('div', 'kg-card-head');
    const headRow = el('div', 'kg-card-head-row');
    const titleGroup = el('div', 'kg-card-title-group');
    const badge = el('span', 'kg-origin-pill', types[n.origin] || n.origin);
    badge.dataset.origin = n.origin;
    titleGroup.append(el('h2', '', n.name), badge);

    const headRight = el('div', 'kg-card-head-right');
    if (n.page && !n.quote) {
      const jumpBtn = button('', () => jump(n), 'kg-jump kg-jump-inline');
      jumpBtn.append(el('span', '', tr(`p.${n.page}`, `第 ${n.page} 页`)), cardIcon('jump'));
      jumpBtn.title = tr(`Open page ${n.page}`, `回到第 ${n.page} 页`);
      headRight.append(jumpBtn);
    }
    const tuckBtn = button('', () => setDetailsOpen(false), 'kg-tuck-details');
    tuckBtn.append(cardIcon('chevron'));
    tuckBtn.title = tr('Collapse details', '收起详情以全屏浏览星图');
    tuckBtn.setAttribute('aria-label', tuckBtn.title);
    headRight.append(tuckBtn);
    headRow.append(titleGroup, headRight);

    const stageRow = el('div', 'kg-stage-row');
    const dots = el('div', 'kg-stage-dots');
    dots.dataset.stage = n.stage;
    dots.setAttribute('aria-hidden', 'true');
    dots.append(el('span'), el('span'), el('span'));
    const stageMeta = el('p', 'kg-stage-meta', stages[n.stage] + ' · ' + tr('Mentions ', '再次提及 ') + n.mentions);
    stageRow.append(dots, stageMeta);

    head.append(headRow, stageRow);
    details.append(head);

    const actionRow = el('div', 'kg-card-actions');
    const lookupBtn = button('', () => inspect(n), 'kg-lookup');
    lookupBtn.append(cardIcon('search'), el('span', '', tr('Find in book', '反查')));
    const editBtn = button('', () => edit(n), 'kg-secondary-btn');
    editBtn.append(cardIcon('edit'), el('span', '', tr('Edit', '编辑')));
    actionRow.append(
      button([tr('Mark learned', '标记学完'), tr('Finish review', '完成复习'), tr('Record mention', '＋ 提及')][n.stage],
        () => change(['learn', 'review', 'mention'][n.stage], { id: n.id }), 'kg-progress'),
      lookupBtn,
      editBtn,
      button(tr('Remove', '移除'), e => {
        e.currentTarget.replaceWith(button(tr('Confirm removal', '确认移除'),
          () => change('remove', { id: n.id }), 'kg-danger-btn'));
      }, 'kg-danger-ghost'),
    );
    details.append(actionRow);
    details.append(masteryPanel({
      doc, node: n, current: () => current() && selected?.id === n.id, expanded: reopenMastery === true,
      async onChange() {
        await syncGraph();
        if (current() && selected?.id === n.id) showCard(true);
      },
    }));

    if (n.summary) {
      const summary = el('div', 'kg-summary');
      renderMdMathInto(summary, n.summary);
      details.append(summary);
    }

    if (n.quote) {
      const sourceCard = el('div', 'kg-quote-card');
      sourceCard.append(el('blockquote', '', n.quote));
      if (n.page) {
        const jumpBtn = button('', () => jump(n), 'kg-jump');
        jumpBtn.append(el('span', '', tr(`Open page ${n.page}`, `第 ${n.page} 页`)), cardIcon('jump'));
        sourceCard.append(jumpBtn);
      }
      details.append(sourceCard);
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
    const names = new Map(data.nodes.map(it => [it.id, it.name]));
    if (relatedEdges.length) {
      details.append(el('h3', 'kg-sec-title', tr('Connections', '关联关系') + ` · ${relatedEdges.length}`));
    }
    for (const edge of relatedEdges) {
      const row = el('div', 'kg-connection');
      const other = edge.source === n.id ? edge.target : edge.source;
      const top = el('div', 'kg-conn-top');
      const a = names.get(edge.source), b = names.get(edge.target);
      const editConnection = button(tr('Edit connection', '编辑关系'), () => {
        const source = data.nodes.find(x => x.id === edge.source);
        if (source) openLinkEditor(source, edge.target, edge);
      }, 'kg-connection-edit');
      top.append(
        button(edgeTitle(edge.relation, a, b), () => follow(other), 'kg-follow'),
        editConnection,
        button('×', () => change('unlink', edge), 'kg-icon-x'),
      );
      top.lastChild.title = tr('Unlink', '移除关系');
      top.lastChild.setAttribute('aria-label', top.lastChild.title);
      const meta = el('small', 'kg-conn-meta',
        `${relationSentence(edge.relation, a, b)} · ${weightDots(edge.weight)}${edge.reason ? ' · ' + edge.reason : ''}`);
      row.append(top, meta);
      details.append(row);
    }

    linkAI.mount(n, details);
    if (names.size > 1) details.append(connectionForm({
      source: n, nodes: data.nodes, el, field, button, change,
    }));
  }

  await change('read');
  if (initialize && current() && !error.textContent) inspect();
}
