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

export function relationPicker({ el, svg, button, choose, active = '' }) {
  const picker = el('div', 'kg-relation-picker');
  picker.id = 'kg-relation-picker';
  picker.setAttribute('role', 'group');
  picker.setAttribute('aria-label', tr('Choose relationship type', '选择关系类型'));
  const buttons = new Map();
  for (const [kind, { name, description, dash }] of Object.entries(relationOptions())) {
    const option = button('', e => choose(kind, e.detail === 0), 'kg-relation-pick');
    option.dataset.relation = kind;
    option.setAttribute('aria-pressed', String(kind === active));
    option.title = `${name} · ${description}`;
    const preview = svg('svg', { viewBox: '0 0 44 12', 'aria-hidden': 'true' });
    const directed = directedRelation(kind);
    const path = svg('line', {
      x1: 2, y1: 6, x2: directed ? 38 : 42, y2: 6,
      stroke: 'currentColor', 'stroke-width': 2, 'stroke-linecap': 'round',
    });
    if (dash) path.setAttribute('stroke-dasharray', dash);
    preview.append(path);
    if (directed) {
      preview.append(svg('path', {
        class: 'kg-relation-arrow', d: 'M34 2 L39 6 L34 10',
        fill: 'none', stroke: 'currentColor', 'stroke-width': 2, 'stroke-linecap': 'round', 'stroke-linejoin': 'round',
      }));
    }
    const title = el('span', 'kg-relation-pick-title');
    title.append(preview, el('strong', '', name));
    option.append(title, el('small', '', description));
    picker.append(option);
    buttons.set(kind, option);
  }
  picker.setActive = next => {
    for (const [kind, btn] of buttons) btn.setAttribute('aria-pressed', String(kind === next));
  };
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

export function connectionForm({ source, nodes, target = '', original = null, relation = 'requires',
  el, svg, field, button, change, cancel }) {
  const names = new Map(nodes.map(n => [n.id, n.name]));
  const normalized = value => value.normalize('NFKC').trim().toLowerCase();
  const targets = nodes.filter(n => n.id !== source.id)
    .map(n => ({ id: n.id, name: n.name, key: normalized(n.name + ' ' + (n.aliases || '')) }));
  let currentRelation = original?.relation || relation || 'requires';
  let flipped = false;

  const form = el('form', 'kg-form kg-link-form kg-link-preview');
  const head = el('div', 'kg-form-head');
  head.append(el('h2', 'kg-form-title', original ? tr('Edit connection', '编辑连线') : tr('Link cards', '连接卡片')));
  form.append(
    head,
    el('p', 'kg-draft-help', tr(`From “${source.name}” · click a card on the map or pick below.`,
      `起点「${source.name}」· 可直接点左侧卡片或在下方选择。`)),
  );

  // Target selection is directly visible (no buried accordion).
  const targetBox = el('div', 'kg-link-target-box');
  const search = field(targetBox, tr('Filter target card', '筛选目标卡片'), 'link_search', '');
  search.type = 'search';
  search.autocomplete = 'off';
  search.placeholder = tr('Name or alias…', '输入名称或别名…');
  const choose = tr('Choose a card', '选择目标卡片');
  const selector = field(targetBox, tr('Target card', '目标卡片'), 'target', '', { '': choose });
  selector.required = true;
  form.append(targetBox);

  // Button-centric 4-pill relationship selector with inline stroke previews.
  const relWrap = el('div', 'kg-field');
  relWrap.append(el('span', 'kg-field-label', tr('Relationship', '关系类型')));
  const relInput = el('input');
  relInput.type = 'hidden';
  relInput.name = 'relation';
  relInput.value = currentRelation;
  const picker = relationPicker({
    el, svg, button, active: currentRelation,
    choose(kind) {
      currentRelation = kind;
      relInput.value = kind;
      flipped = false;
      picker.setActive(kind);
      preview();
    },
  });
  relWrap.append(relInput, picker);
  form.append(relWrap);

  const previewCard = el('div', 'kg-link-preview-card');
  const direction = el('p', 'kg-link-direction');
  direction.setAttribute('role', 'status');
  const reverse = button(tr('⇄ Reverse', '⇄ 反转方向'), () => {
    flipped = !flipped;
    preview();
  }, 'kg-link-reverse');
  previewCard.append(direction, reverse);
  form.append(previewCard);

  const advanced = el('details', 'kg-disclosure kg-link-options');
  advanced.append(el('summary', '', tr('Strength and note (optional)', '强度与依据（可选）')));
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

  const submit = el('button', 'kg-link', tr('Save connection', '保存连线'));
  submit.type = 'submit';
  const actions = el('div', 'kg-form-actions');
  actions.append(button(tr('Cancel', '取消'), cancel, 'kg-ghost-btn'), submit);
  form.append(advanced, actions);

  function endpoints() {
    return flipped && directedRelation(currentRelation) ? [selector.value, source.id] : [source.id, selector.value];
  }
  function preview() {
    const directed = directedRelation(currentRelation);
    reverse.hidden = !directed || !selector.value;
    reverse.setAttribute('aria-pressed', String(flipped && !reverse.hidden));
    const [a, b] = endpoints();
    direction.textContent = selector.value
      ? relationSentence(currentRelation, names.get(a), names.get(b))
      : tr('Choose a target card to preview this link.', '选择目标卡片后预览关系句。');
    previewCard.classList.toggle('is-ready', Boolean(selector.value));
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
    picker.querySelector(`[data-relation="${currentRelation}"]`)?.focus({ preventScroll: true });
  }
  search.oninput = () => showTargets();
  // A native search field normally submits on Enter. Move to the filtered list
  // instead; neither searching nor selecting a map node saves a link.
  search.onkeydown = e => {
    if (e.key !== 'Enter' || e.isComposing) return;
    e.preventDefault();
    selector.focus();
  };
  selector.onchange = preview;
  form.onsubmit = e => {
    e.preventDefault();
    if (submit.disabled) return;
    const [a, b] = endpoints();
    change(original ? 'replace_link' : 'link', {
      source: a, target: b, relation: currentRelation, weight: Number(strength.value), reason: note.value,
      ...(original ? { original } : {}),
    });
  };
  showTargets(target);
  return {
    form,
    selectTarget,
    focus: () => (selector.value ? picker.querySelector(`[data-relation="${currentRelation}"]`) || submit : search).focus({ preventScroll: true }),
    focusSearch: () => search.focus({ preventScroll: true }),
  };
}
