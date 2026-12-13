import { tr } from './state.js';

export const directedRelation = relation => relation === 'requires' || relation === 'applies';

function relationOptions() {
  return {
    requires: { name: tr('Prerequisite', '先修'), description: tr('Foundation → later topic', '基础 → 后续') },
    applies: { name: tr('Application', '应用'), description: tr('Method → use case', '方法 → 用途'), dash: '7 4' },
    related: { name: tr('Related', '相关'), description: tr('Connected · no arrow', '知识相关 · 无方向'), dash: '2 5' },
    contrasts: { name: tr('Contrast', '对比'), description: tr('Compare · no arrow', '比较差异 · 无方向'), dash: '8 3 2 3' },
  };
}

export function relationLabels() {
  return Object.fromEntries(Object.entries(relationOptions()).map(([kind, { name, description }]) =>
    [kind, `${name} · ${description}`]));
}

export function relationName(kind) {
  return relationOptions()[kind]?.name || '';
}

export function relationPicker({ el, svg, button, choose }) {
  const picker = el('div', 'kg-relation-picker');
  picker.id = 'kg-relation-picker';
  picker.setAttribute('role', 'group');
  picker.setAttribute('aria-label', tr('Choose which line to draw', '选择要画的关系线'));
  picker.hidden = true;
  for (const [kind, { name, description, dash }] of Object.entries(relationOptions())) {
    const option = button('', e => choose(kind, e.detail === 0), 'kg-relation-pick');
    option.dataset.relation = kind;
    const preview = svg('svg', { viewBox: '0 0 54 12', 'aria-hidden': 'true' });
    const directed = directedRelation(kind);
    const path = svg('line', { x1: 2, y1: 6, x2: directed ? 48 : 52, y2: 6,
      stroke: 'currentColor', 'stroke-width': 2, 'stroke-linecap': 'round' });
    if (dash) path.setAttribute('stroke-dasharray', dash);
    preview.append(path);
    if (directed) preview.append(svg('path', { class: 'kg-relation-arrow', d: 'M44 2 L49 6 L44 10',
      fill: 'none', stroke: 'currentColor', 'stroke-width': 2, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }));
    const title = el('span', 'kg-relation-pick-title');
    title.append(preview, el('strong', '', name));
    option.append(title, el('small', '', description));
    picker.append(option);
  }
  return picker;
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

export function connectionForm({ source, nodes, target = '', original = null, relation,
  el, field, button, change, cancel }) {
  const names = new Map(nodes.map(n => [n.id, n.name]));
  const normalized = value => value.normalize('NFKC').trim().toLowerCase();
  const targets = nodes.filter(n => n.id !== source.id)
    .map(n => ({ id: n.id, name: n.name, key: normalized(n.name + ' ' + (n.aliases || '')) }));
  const form = el('form', 'kg-form kg-link-form kg-link-preview');
  form.append(
    el('h2', 'kg-form-title', original ? tr('Edit connection', '编辑连线') : tr('Link cards', '连接卡片')),
    el('p', 'kg-draft-help', tr(`From “${source.name}”`, `从「${source.name}」出发`)),
  );
  const targetPicker = el('details', 'kg-disclosure kg-link-target-picker');
  const pickerTitle = el('summary');
  targetPicker.open = !target;
  targetPicker.append(pickerTitle);
  form.append(targetPicker);
  const search = field(targetPicker, tr('Find a card by name or alias', '按名称或别名查找卡片'), 'link_search', '');
  search.type = 'search';
  search.autocomplete = 'off';
  const choose = tr('Choose a card', '选择卡片');
  const selector = field(targetPicker, tr('Target card', '目标卡片'), 'target', '', { '': choose });
  selector.required = true;
  const rel = field(form, tr('Relation', '关系'), 'relation', original?.relation || relation, relationLabels());

  const direction = el('p', 'kg-link-direction');
  direction.setAttribute('role', 'status');
  const reverse = button(tr('Reverse direction', '反转方向'), () => { flipped = !flipped; preview(); }, 'kg-link-reverse');
  const advanced = el('details', 'kg-disclosure kg-link-options');
  advanced.append(el('summary', '', tr('Strength and note', '强度和说明')));
  const strength = field(advanced, tr('Strength', '强度'), 'weight', original?.weight || 2,
    { 1: tr('Weak', '弱'), 2: tr('Medium', '中'), 3: tr('Strong', '强') });
  const reason = field(advanced, tr('Reason', '关系依据'), 'reason', original?.reason || '');
  // Keep an existing multi-line note intact when editing direction or weight.
  const note = el('textarea');
  note.name = 'reason';
  note.value = original?.reason || '';
  note.rows = 2;
  note.maxLength = 1600;
  note.placeholder = tr('Optional explanation or proof…', '选填：推导或关联说明…');
  reason.replaceWith(note);
  advanced.open = Boolean(original?.reason || (original?.weight && original.weight !== 2));

  let flipped = false;
  const submit = el('button', 'kg-link', tr('Save connection', '保存连线'));
  submit.type = 'submit';
  const actions = el('div', 'kg-form-actions');
  actions.append(button(tr('Cancel', '取消'), cancel, 'kg-ghost-btn'), submit);
  form.append(direction, reverse, advanced, actions);

  function endpoints() {
    return flipped && directedRelation(rel.value) ? [selector.value, source.id] : [source.id, selector.value];
  }
  function preview() {
    reverse.hidden = !directedRelation(rel.value);
    reverse.setAttribute('aria-pressed', String(flipped && !reverse.hidden));
    const [a, b] = endpoints();
    direction.textContent = selector.value ? relationSentence(rel.value, names.get(a), names.get(b)) : '';
    pickerTitle.textContent = selector.value ? tr('Find another target', '查找其他目标')
      : tr('Find a target', '查找目标卡片');
    submit.disabled = !selector.value;
  }
  function showTargets(previous = selector.value) {
    const q = normalized(search.value);
    const matches = targets.filter(n => n.key.includes(q)).map(n => new Option(n.name, n.id));
    const placeholder = new Option(matches.length ? choose : tr('No matching cards', '没有符合的卡片'), '');
    placeholder.disabled = true;
    selector.replaceChildren(placeholder, ...matches);
    selector.value = matches.some(o => o.value === previous) ? previous : '';
    preview();
  }
  function selectTarget(id) {
    if (!names.has(id) || id === source.id) return;
    search.value = '';
    showTargets(id);
    targetPicker.open = false;
    rel.focus();
  }
  search.oninput = () => showTargets();
  // A native search field normally submits on Enter. Move to the filtered list
  // instead; neither searching nor selecting a map node saves a link.
  search.onkeydown = e => {
    if (e.key !== 'Enter' || e.isComposing) return;
    e.preventDefault();
    selector.focus();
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
  showTargets(target);
  return {
    form,
    selectTarget,
    focus: () => (targetPicker.open ? search : rel).focus(),
    focusSearch: () => { targetPicker.open = true; search.focus(); },
  };
}

export function bindConnectionPort(port, { frame, source, select, begin, cancel, open, svg }) {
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
    if (begin(source.id) === false) return;
    frame.append(overlay);
    held = { pointer: e.pointerId, x: e.clientX, y: e.clientY, moved: false };
    port.setPointerCapture(e.pointerId);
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
    else open(); // A tap uses the same relation picker as the Link button.
  }
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) port.addEventListener(type, end);
}
