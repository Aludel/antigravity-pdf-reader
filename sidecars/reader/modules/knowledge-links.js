import { tr } from './state.js';

export const directedRelation = relation => relation === 'requires' || relation === 'applies';

export function relationLabels() {
  return {
    requires: tr('Prerequisite · foundation to later topic', '先修 · 基础指向后续'),
    applies: tr('Application · method to use case', '应用 · 方法指向用途'),
    related: tr('Related · no arrow', '相关 · 无方向'),
    contrasts: tr('Contrast · no arrow', '对比 · 无方向'),
  };
}

export function relationSentence(relation, source, target) {
  switch (relation) {
    case 'requires': return tr(`${source} is a prerequisite for ${target}`, `${source} 是 ${target} 的先修`);
    case 'applies': return tr(`${target} uses ${source}`, `${target} 使用 ${source}`);
    case 'related': return tr(`${source} is related to ${target}`, `${source} 与 ${target} 相关`);
    case 'contrasts': return tr(`${source} contrasts with ${target}`, `${source} 与 ${target} 对比`);
    default: return '';
  }
}

export function edgeTitle(relation, source, target) {
  return `${source} ${directedRelation(relation) ? '→' : '—'} ${target}`;
}

export function connectionForm({ source, nodes, target = '', original = null, canvas = false,
  el, field, button, change, cancel }) {
  const names = new Map(nodes.map(n => [n.id, n.name]));
  const targets = nodes.filter(n => n.id !== source.id);
  const form = el('form', 'kg-form kg-link-form' + (canvas ? ' kg-link-preview' : ''));
  form.append(el('div', 'kg-link-form-head', original
    ? tr('Edit connection', '编辑关系') : tr('Add connection', '建立新关系')));
  if (!targets.length) return form;

  const pair = el('div', 'kg-form-grid');
  const rel = field(pair, tr('Relation', '关系类型'), 'relation', original?.relation || (canvas ? '' : 'requires'),
    { ...(canvas && !original ? { '': tr('Choose a relation', '选择关系类型') } : {}), ...relationLabels() });
  rel.required = true;
  const strength = field(pair, tr('Strength', '强度'), 'weight', original?.weight || 2,
    { 1: tr('Weak', '弱'), 2: tr('Medium', '中'), 3: tr('Strong', '强') });
  form.append(pair);

  const search = field(form, tr('Find target by name', '搜索目标知识点'), 'link_search', '');
  const selector = field(form, tr('Target', '目标知识点'), 'target', target || targets[0].id,
    Object.fromEntries(targets.map(n => [n.id, n.name])));
  selector.required = true;
  const reason = field(form, tr('Reason', '关系依据'), 'reason', original?.reason || '');
  // Keep existing multi-line proof text intact when editing direction or weight.
  const note = el('textarea');
  note.name = 'reason';
  note.value = original?.reason || '';
  note.rows = 2;
  note.maxLength = 1600;
  note.placeholder = tr('Optional note or proof…', '选填：推导或关联说明…');
  reason.replaceWith(note);

  let flipped = false;
  const direction = el('p', 'kg-link-direction');
  direction.setAttribute('role', 'status');
  const reverse = button(tr('Reverse direction', '反转方向'), () => { flipped = !flipped; preview(); }, 'kg-link-reverse');
  const submit = el('button', 'kg-link', tr('Save connection', '保存关系'));
  submit.type = 'submit';
  const actions = el('div', 'kg-form-actions');
  if (canvas) actions.append(button(tr('Cancel', '取消'), cancel, 'kg-ghost-btn'));
  actions.append(reverse, submit);
  form.append(direction, actions);
  function endpoints() {
    return flipped && directedRelation(rel.value) ? [selector.value, source.id] : [source.id, selector.value];
  }
  function preview() {
    reverse.hidden = !directedRelation(rel.value);
    reverse.setAttribute('aria-pressed', String(flipped && !reverse.hidden));
    const [a, b] = endpoints();
    direction.textContent = b && a && selector.value
      ? relationSentence(rel.value, names.get(a), names.get(b)) || edgeTitle('', names.get(a), names.get(b)) : '';
    submit.disabled = !rel.value || !selector.value;
  }
  search.oninput = () => {
    const previous = selector.value;
    const q = search.value.normalize('NFKC').trim().toLowerCase();
    selector.replaceChildren(...targets.filter(n => (n.name + ' ' + n.aliases).normalize('NFKC').toLowerCase().includes(q))
      .map(n => new Option(n.name, n.id)));
    if ([...selector.options].some(o => o.value === previous)) selector.value = previous;
    preview();
  };
  rel.onchange = () => { flipped = false; preview(); };
  selector.onchange = preview;
  form.onsubmit = e => {
    e.preventDefault();
    if (submit.disabled) return;
    const [a, b] = endpoints();
    change(original ? 'replace_link' : 'link', {
      source: a, target: b, relation: rel.value, weight: Number(strength.value), reason: note.value,
      ...(original ? { original } : {}),
    });
  };
  preview();
  return form;
}

export function bindConnectionPort(port, { frame, source, select, begin, cancel, svg }) {
  let held = null;
  const overlay = svg('svg', { class: 'kg-link-guide', 'aria-hidden': 'true' });
  const guide = svg('line', {});
  overlay.append(guide);
  let target = null;
  function update(e) {
    const bounds = frame.getBoundingClientRect();
    const hit = document.elementFromPoint(e.clientX, e.clientY)?.closest('.kg-node');
    target?.classList.remove('kg-link-target');
    target = hit && frame.contains(hit) && hit.dataset.id !== source.id ? hit : null;
    target?.classList.add('kg-link-target');
    const end = target?.getBoundingClientRect();
    guide.setAttribute('x1', held.x - bounds.left);
    guide.setAttribute('y1', held.y - bounds.top);
    guide.setAttribute('x2', (end ? end.left + end.width / 2 : e.clientX) - bounds.left);
    guide.setAttribute('y2', (end ? end.top + end.height / 2 : e.clientY) - bounds.top);
  }
  port.addEventListener('pointerdown', e => {
    if (e.button !== 0 || !e.isPrimary) return;
    e.preventDefault();
    e.stopPropagation();
    frame.append(overlay);
    held = { pointer: e.pointerId, x: e.clientX, y: e.clientY, moved: false };
    port.setPointerCapture(e.pointerId);
    begin(source.id);
    update(e);
  });
  port.addEventListener('click', e => { e.preventDefault(); e.stopPropagation(); });
  port.addEventListener('pointermove', e => {
    if (held?.pointer !== e.pointerId) return;
    held.moved ||= Math.hypot(e.clientX - held.x, e.clientY - held.y) >= 6;
    if (held.moved) update(e);
  });
  function end(e) {
    if (held?.pointer !== e.pointerId) return;
    const wasMoved = held.moved;
    if (e.type === 'pointerup' && wasMoved) update(e);
    const selected = e.type === 'pointerup' && wasMoved ? target?.dataset.id : '';
    held = null;
    target?.classList.remove('kg-link-target');
    target = null;
    overlay.remove();
    if (selected) select(selected);
    else if (wasMoved || e.type !== 'pointerup') cancel();
    // A simple press on the port keeps the same two-click mode as the keyboard button.
  }
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) port.addEventListener(type, end);
}
