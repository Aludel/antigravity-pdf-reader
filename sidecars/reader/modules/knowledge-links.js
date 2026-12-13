import { tr } from './state.js';

export const directedRelation = relation => relation === 'requires' || relation === 'applies';

const dashPatterns = { applies: '7 4', related: '2 5', contrasts: '8 3 2 3' };

function relationOptions() {
  return {
    requires: { name: tr('Prerequisite', '先修'), description: tr('Foundation → later topic', '基础 → 后续') },
    applies: { name: tr('Application', '应用'), description: tr('Method → use case', '方法 → 用途') },
    related: { name: tr('Related', '相关'), description: tr('Connected · no arrow', '知识相关 · 无方向') },
    contrasts: { name: tr('Contrast', '对比'), description: tr('Compare · no arrow', '比较差异 · 无方向') },
  };
}

export function relationDash(kind) {
  return dashPatterns[kind] || '';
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
  picker.setAttribute('role', 'group');
  picker.setAttribute('aria-label', tr('Choose relationship type', '选择关系类型'));
  const buttons = new Map();
  for (const [kind, { name, description }] of Object.entries(relationOptions())) {
    const dash = relationDash(kind);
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

// Only an explicit Edit on an existing edge can open this form. Drawing a
// new edge never needs a form, and never replaces another edge's note.
export function editConnectionForm({ original, source, target, el, svg, field, button, change, cancel }) {
  let relation = original.relation;
  let flipped = false;
  const form = el('form', 'kg-form kg-link-form');
  form.append(el('h2', 'kg-form-title', tr('Edit connection', '编辑已有连线')));
  const direction = el('p', 'kg-link-direction');
  direction.setAttribute('role', 'status');
  const reverse = button(tr('⇄ Reverse', '⇄ 反转方向'), () => {
    flipped = !flipped;
    preview();
  }, 'kg-link-reverse');
  const picker = relationPicker({
    el, svg, button, active: relation,
    choose(kind) {
      relation = kind;
      if (!directedRelation(kind)) flipped = false;
      picker.setActive(kind);
      preview();
    },
  });
  const previewCard = el('div', 'kg-link-preview-card');
  previewCard.append(direction, reverse);
  form.append(picker, previewCard);
  const advanced = el('details', 'kg-disclosure kg-link-options');
  advanced.append(el('summary', '', tr('Strength and note (optional)', '强度与依据（可选）')));
  const strength = field(advanced, tr('Strength', '强度'), 'weight', original.weight || 2,
    { 1: tr('Weak', '弱'), 2: tr('Medium', '中'), 3: tr('Strong', '强') });
  const note = field(advanced, tr('Reason', '关系依据'), 'reason', original.reason);
  note.rows = 2;
  note.maxLength = 1600;
  advanced.open = Boolean(original.reason || (original.weight && original.weight !== 2));
  const save = el('button', 'kg-link');
  save.type = 'submit';
  const actions = el('div', 'kg-form-actions');
  const cancelBtn = button(tr('Cancel', '取消'), cancel, 'kg-ghost-btn');
  actions.append(cancelBtn, save);
  form.append(advanced, actions);

  const initial = snapshot();
  function snapshot() {
    return JSON.stringify([relation, flipped, strength.value, note.value]);
  }
  function trackEdits() {
    const dirty = snapshot() !== initial;
    save.textContent = dirty ? tr('Save changes', '保存修改') : tr('Back to card', '返回卡片');
    cancelBtn.hidden = !dirty;
  }
  function endpoints() {
    return flipped ? [target, source] : [source, target];
  }
  function preview() {
    reverse.hidden = !directedRelation(relation);
    reverse.setAttribute('aria-pressed', String(flipped));
    const [a, b] = endpoints();
    direction.textContent = relationSentence(relation, a.name, b.name);
    trackEdits();
  }
  form.addEventListener('input', trackEdits);
  form.addEventListener('change', trackEdits);
  form.onsubmit = e => {
    e.preventDefault();
    if (snapshot() === initial) return cancel();
    const [a, b] = endpoints();
    change('replace_link', {
      source: a.id, target: b.id, relation, weight: Number(strength.value), reason: note.value, original,
    });
  };
  preview();
  return form;
}
