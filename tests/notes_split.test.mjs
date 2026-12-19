import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate as tick } from 'node:timers/promises';
import { notesMyApi } from '../sidecars/reader/modules/api.js';
import { M1State, setDoc, setPage } from '../sidecars/reader/modules/state.js';
import {
  initNotesSplit, openNotesSplit, flushNotes, onMdSigChanged, onItemsChanged,
} from '../sidecars/reader/modules/notes-split.js';

function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
}

// Exercise the real state bus, editor events and asynchronous persistence code.
function element() {
  const classes = new Set();
  const handlers = {};
  return {
    classList: {
      add: name => classes.add(name),
      remove: name => classes.delete(name),
      toggle: (name, on) => on ? classes.add(name) : classes.delete(name),
      contains: name => classes.has(name),
    },
    showModal() { this.open = true; }, close() { this.open = false; },
    style: { setProperty() {} }, focus() {}, setAttribute() {},
    replaceChildren(...children) { this.children = children; },
    addEventListener(type, fn) { handlers[type] = fn; },
    fire(type = 'click') { return handlers[type]({ target: this }); },
  };
}

const ids = ['ns-merge', 'ns-merge-path', 'ns-merge-status', 'ns-merge-confirm', 'ns-merge-close', 'ns-merge-open',
  'ns-merge-copy', 'ns-proposal', 'ns-original', 'ns-merge-title', 'ns-merge-help', 'ns-original-label',
  'ns-proposal-label', 'ns-merge-steps', 'stage', 'split-resizer', 'notes-split', 'ns-textarea', 'ns-page-note',
  'ns-status-badge', 'ns-confirm-btn', 'ns-tab-book', 'ns-tab-page', 'ns-typora',
  'ns-mode-overview', 'ns-conflict-comparison', 'ns-conflict-banner', 'ns-conflict-reload', 'ns-conflict-overwrite'];
const ui = Object.fromEntries(ids.map(id => [id, element()]));
globalThis.document = { getElementById: id => ui[id], createElement: element };
globalThis.requestAnimationFrame = fn => fn();
const bridge = { items: [] };
globalThis.window = { __pdfReaderBridge: bridge };
const editor = ui['ns-textarea'];
const status = () => ui['ns-status-badge'].textContent;
const type = value => {
  editor.value = value;
  editor.fire('input');
};
const note = (id, comment, page = 1) => ({ id, comment, page, kind: 'note' });
initNotesSplit();

test('slow first insert, newer edits and competing tab clicks share one save', async () => {
  setDoc({ id: 'a' });
  openNotesSplit();
  const first = deferred();
  const calls = [];
  bridge.saveItem = async item => {
    calls.push(item);
    if (calls.length === 1) await first.promise;
    bridge.items = [{ ...item, id: 'created' }];
    return bridge.items[0];
  };
  type('one');
  const switching = ui['ns-tab-book'].fire();
  type('two');
  const saving = flushNotes();
  await ui['ns-tab-page'].fire();
  assert.equal(calls.length, 1);
  first.resolve();
  await switching;
  assert.equal(await saving, true);
  assert.deepEqual(calls[1], note('created', 'two'));
  assert.equal(editor.value, 'two');
  assert.equal(ui['ns-tab-page'].classList.contains('active'), true);
});

test('failed deletion blocks tab, export and navigation until retry on the original page', async () => {
  setPage(1);
  openNotesSplit();
  bridge.items = [note('a', 'first'), note('b', 'second'), note('c', 'third', 2)];
  setDoc({ id: 'b' });
  const picker = ui['ns-page-note'];
  assert.equal(picker.children.length, 2);
  picker.value = 'b';
  picker.fire('change');
  await tick();
  assert.equal(editor.value, 'second');
  const deletes = [];
  bridge.deleteItems = async ids => { deletes.push(ids); return false; };
  let exports = 0;
  bridge.exportNotes = () => exports++;
  type('');
  await ui['ns-tab-book'].fire();
  await ui['ns-typora'].fire();
  setPage(2);
  assert.equal(await flushNotes(), false);
  onItemsChanged();
  assert.equal(status(), 'Save failed');
  assert.equal(exports, 0);
  assert.equal(editor.value, '');
  bridge.deleteItems = async ids => { deletes.push(ids); return true; };
  assert.equal(await flushNotes(), true);
  assert.ok(deletes.length >= 3);
  for (const ids of deletes) assert.deepEqual(ids, ['b']);
  assert.equal(editor.value, 'third');
});

test('book read locks input, page changes preserve debounce and writes use fresh versions', { timeout: 5000 }, async () => {
  openNotesSplit();
  setPage(1);
  setDoc({ id: 'book' });
  const read = deferred();
  notesMyApi.read = () => read.promise;
  const switching = ui['ns-tab-book'].fire();
  await tick();
  assert.equal(editor.disabled, true);
  read.resolve({ my_notes: 'old', my_notes_version: 'v0', draft_version: 0 });
  await switching;
  assert.equal(editor.disabled, false);
  const calls = [];
  const first = deferred();
  const started = deferred();
  notesMyApi.write = async (...args) => {
    calls.push(args);
    started.resolve();
    if (calls.length === 1) await first.promise;
    const n = calls.length;
    // A concurrent annotation is still pending after the first book write.
    // The second save must nevertheless use the new on-disk book version.
    return { my_notes_version: 'v' + n, draft_version: n, md_sig: n + ':1', markdown_pending: n === 1 };
  };
  type('one');
  setPage(3);
  await started.promise;
  type('two');
  const pending = flushNotes();
  first.resolve();
  assert.equal(await pending, true);
  assert.deepEqual(calls, [['book', 'one', 'v0', 0], ['book', 'two', 'v1', 1]]);
  assert.equal(M1State.mdSig, '2:1');
  assert.equal(status(), 'File synced');
  assert.ok(ui['ns-confirm-btn'].classList.contains('hidden'));
  notesMyApi.read = async () => ({ my_notes: 'two', my_notes_version: 'v2', draft_version: 2 });
  await onMdSigChanged('2:1');
  assert.equal(status(), 'File synced');
});

test('conflict blocks overview, export and document replacement until explicitly resolved', async () => {
  let exports = 0;
  bridge.exportNotes = () => exports++;
  notesMyApi.read = async () => ({ my_notes: 'disk', my_notes_version: 'v3', draft_version: 3 });
  setDoc({ id: 'conflict' });
  await ui['ns-tab-book'].fire();
  notesMyApi.write = async () => ({ conflict: true, reason: 'external_modified' });
  type('mine');
  await ui['ns-mode-overview'].fire();
  await ui['ns-typora'].fire();
  assert.equal(await flushNotes(), false);
  assert.equal(exports, 0);
  assert.equal(status(), 'Sync conflict');
  assert.equal(editor.value, 'mine');
  assert.ok(!ui['ns-mode-overview'].classList.contains('active'));
  ui['ns-conflict-reload'].fire();
  await tick();
  assert.equal(editor.value, 'disk');
  assert.equal(await flushNotes(), true);
});

test('a concurrent draft is shown and reloaded instead of the older disk text', async () => {
  notesMyApi.read = async () => ({ my_notes: 'disk', my_notes_version: 'v1', draft_version: 1 });
  setDoc({ id: 'concurrent' });
  await ui['ns-tab-book'].fire();
  const latest = { my_notes: 'disk', my_notes_version: 'v1', draft_version: 2,
    draft_path: 'draft.md', draft_text: 'another window' };
  notesMyApi.write = async () => ({ ...latest, conflict: true, reason: 'stale_draft_version' });
  type('local');
  assert.equal(await flushNotes(), false);
  assert.equal(ui['ns-conflict-comparison'].textContent, latest.draft_text);
  assert.equal(editor.value, 'local');
  notesMyApi.read = async () => latest;
  ui['ns-conflict-reload'].fire();
  await tick();
  assert.equal(editor.value, latest.draft_text);
  assert.equal(await flushNotes(), true);
});

test('repeated draft confirmation runs once and restores the confirmed disk text', async () => {
  notesMyApi.read = async () => ({
    my_notes: 'file', draft_path: 'draft.md', draft_text: 'draft', draft_version: 4,
    my_notes_version: 'v4', merged_md_hash: 'hash', proposed_md: 'merged',
  });
  setDoc({ id: 'draft' });
  await ui['ns-tab-book'].fire();
  assert.equal(editor.value, 'draft');
  let calls = 0;
  const confirm = deferred();
  notesMyApi.confirm = (doc, version, text) => {
    assert.deepEqual([doc, version, text], ['draft', 4, 'merged']);
    calls++;
    return confirm.promise;
  };
  await ui['ns-confirm-btn'].fire();
  const button = ui['ns-merge-confirm'];
  const saving = button.fire();
  button.fire();
  notesMyApi.read = async () => ({ my_notes: 'merged', draft_version: 5 });
  confirm.resolve({ draft_version: 5 });
  await saving;
  button.fire();
  assert.equal(calls, 1);
  assert.equal(editor.value, 'merged');
  assert.ok(ui['ns-confirm-btn'].classList.contains('hidden'));
});

test('failed page upsert preserves the text until a retry follows the latest PDF page', async () => {
  setDoc({ id: 'retry' });
  setPage(1);
  bridge.items = [note('last', 'final page', 4)];
  openNotesSplit();
  await ui['ns-tab-page'].fire();
  bridge.saveItem = async () => { throw new Error('offline'); };
  type('pending');
  setPage(2);
  setPage(4);
  assert.equal(await flushNotes(), false);
  assert.equal(editor.value, 'pending');
  assert.equal(ui['ns-tab-page'].textContent, 'Page 1');
  let payload;
  bridge.saveItem = async item => {
    payload = item;
    return { ...item, id: 'new' };
  };
  assert.equal(await flushNotes(), true);
  assert.deepEqual(payload, { kind: 'note', page: 1, comment: 'pending' });
  assert.equal(editor.value, 'final page');
});

test('overwriting a conflict uses the displayed version even if the disk changes again', async () => {
  notesMyApi.read = async () => ({ my_notes: 'start', my_notes_version: 'v1', draft_version: 1 });
  setDoc({ id: 'compare' });
  await ui['ns-tab-book'].fire();
  const requests = [];
  notesMyApi.write = async (...args) => {
    requests.push(args);
    return { conflict: true, external_my_notes: 'first edit', my_notes_version: 'v2', draft_version: 2 };
  };
  type('local');
  assert.equal(await flushNotes(), false);
  notesMyApi.read = async () => ({ my_notes_version: 'unseen', draft_version: 3 });
  ui['ns-conflict-overwrite'].fire();
  await tick();
  assert.deepEqual(requests[1], ['compare', 'local', 'v2', 2]);
  assert.equal(editor.value, 'local');
  assert.equal(status(), 'Sync conflict');
});


test('copy rechecks the original and draft, keeping temporary edits across external saves', async (t) => {
  const state = { path: 'paper.md', full_md: 'first', merged_md_hash: 'h1', md_sig: '5:1',
    draft_path: 'draft.md', draft_version: 1, draft_text: 'draft', proposed_md: 'proposal' };
  notesMyApi.read = async () => ({ ...state });
  setDoc({ id: 'review' });
  await ui['ns-tab-book'].fire();
  await ui['ns-confirm-btn'].fire();
  const writes = [];
  const original = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  Object.defineProperty(globalThis, 'navigator', { configurable: true,
    value: { clipboard: { writeText: async text => writes.push(text) } } });
  t.after(() => {
    if (original) Object.defineProperty(globalThis, 'navigator', original);
    else delete globalThis.navigator;
    ui['ns-merge-close'].fire();
  });
  ui['ns-proposal'].value = 'my edits';
  Object.assign(state, { full_md: 'later', merged_md_hash: 'h2' });
  await ui['ns-merge-copy'].fire();
  assert.deepEqual(writes, []);
  assert.equal(ui['ns-original'].value, 'later');
  assert.equal(ui['ns-proposal'].value, 'my edits');
  assert.equal(ui['ns-merge-path'].textContent, 'paper.md');
  assert.match(ui['ns-merge-status'].textContent, /Original changed/);
  await ui['ns-merge-copy'].fire();
  assert.deepEqual(writes, ['my edits']);
  state.draft_version++;
  await ui['ns-merge-copy'].fire();
  assert.match(ui['ns-merge-status'].textContent, /Draft changed/);
  assert.deepEqual(writes, ['my edits']);
  assert.equal(ui['ns-proposal'].readOnly, false);
});

test('review can recover a pending annotation even before its draft file was created', async () => {
  let prepared = false;
  const finish = deferred();
  const events = [];
  notesMyApi.read = async () => {
    events.push('read');
    return { my_notes: 'disk', markdown_pending: true,
      ...(prepared && { draft_path: 'draft.md', draft_text: 'disk', proposed_md: 'recovered annotation' }) };
  };
  notesMyApi.prepare = async doc => {
    assert.equal(doc, 'pending');
    events.push('prepare');
    await finish.promise;
    prepared = true;
  };
  setDoc({ id: 'pending' });
  await ui['ns-tab-book'].fire();
  assert.equal(prepared, false);
  assert.equal(bridge.markdownPending, true);
  assert.match(status(), /Markdown pending/);
  events.length = 0;
  const review = ui['ns-confirm-btn'].fire();
  await tick();
  assert.deepEqual(events, ['read', 'prepare']);
  finish.resolve();
  await review;
  assert.deepEqual(events, ['read', 'prepare', 'read']);
  assert.equal(ui['ns-proposal'].value, 'recovered annotation');
  ui['ns-merge-close'].fire();
});

test('explicit numeric TeX is math while plain currency and code remain text', async () => {
  const { renderMdMath } = await import('../sidecars/reader/modules/md-math.js');
  assert.match(renderMdMath(String.raw`\(42\)`), /m1-math-inline/);
  assert.match(renderMdMath(String.raw`\[42\]`), /m1-math-block/);
  assert.equal(renderMdMath('Price $42 and $15'), '<p>Price $42 and $15</p>');
  assert.match(renderMdMath('`\\(42\\)`'), /<code>\\\(42\\\)<\/code>/);
});

test('renderMdMath renders AI-generated tables, fenced code, nested lists, task checks, hr, links, and math', async () => {
  const { renderMdMath } = await import('../sidecars/reader/modules/md-math.js');
  const aiReply = [
    '##### Summary',
    '',
    'Cost is \\$100 and variable `snake_case_name` stays literal while _emphasis_ and [docs _note_](https://example.com/_foo_bar_?a=1&b=2) work.',
    '',
    'Formula inline $$E = mc^2$$ followed by text.',
    '',
    '| Term | Meaning | Norm |',
    '| :- | :-: | -: |',
    '| **Q** | Query | $|q|$ |',
    '| __K__ | Key | $\\|k\\|$ |',
    '| `a|b` | Pipe | $x | y$ |',
    '',
    '- [x] Checked item',
    '  - Nested child',
    '- [ ] Open item',
    '',
    '---',
    '',
    '```c++  ',
    'int x = 1;',
    '```',
  ].join('\n');
  const html = renderMdMath(aiReply);
  assert.match(html, /<h5>Summary<\/h5>/);
  assert.match(html, /Cost is \$100/);
  assert.match(html, /<code>snake_case_name<\/code>/);
  assert.match(html, /<em>emphasis<\/em>/);
  assert.match(html, /<a href="https:\/\/example\.com\/_foo_bar_\?a=1&amp;b=2" target="_blank" rel="noopener noreferrer">docs <em>note<\/em><\/a>/);
  assert.match(html, /<div class="m1-math-fallback m1-math-block">/);
  assert.match(html, /<table><thead><tr><th>Term<\/th><th class="md-align-center">Meaning<\/th><th class="md-align-right">Norm<\/th><\/tr><\/thead>/);
  assert.match(html, /<tr><td><strong>Q<\/strong><\/td><td class="md-align-center">Query<\/td><td class="md-align-right"><span class="m1-math-fallback m1-math-inline"><code>\|q\|<\/code><\/span><\/td><\/tr>/);
  assert.match(html, /<tr><td><strong>K<\/strong><\/td><td class="md-align-center">Key<\/td><td class="md-align-right"><span class="m1-math-fallback m1-math-inline"><code>\\\|k\\\|<\/code><\/span><\/td><\/tr>/);
  assert.match(html, /<tr><td><code>a\|b<\/code><\/td><td class="md-align-center">Pipe<\/td><td class="md-align-right"><span class="m1-math-fallback m1-math-inline"><code>x \| y<\/code><\/span><\/td><\/tr>/);
  // Child list must nest inside parent <li>, and the following sibling must stay at parent level
  assert.match(
    html,
    /<ul>\n<li><span class="md-check checked"[^>]*>✓<\/span> Checked item\n<ul>\n<li>Nested child\n<\/li>\n<\/ul>\n<\/li>\n<li><span class="md-check"[^>]*>○<\/span> Open item\n<\/li>\n<\/ul>/,
  );
  assert.match(html, /<hr>/);
  assert.match(html, /<pre><code class="lang-c\+\+">int x = 1;<\/code><\/pre>/);
  // Plain currency table cells still split normally
  assert.equal(
    renderMdMath('| Price | Sale |\n| - | - |\n| $50 | $60 |'),
    '<table><thead><tr><th>Price</th><th>Sale</th></tr></thead><tbody><tr><td>$50</td><td>$60</td></tr></tbody></table>',
  );
});

test('renderMdMath handles escaped math dollars, Chinese currency, ordered list continuity, blockquotes, bare LaTeX, tables, and inline escapes', async () => {
  const { renderMdMath } = await import('../sidecars/reader/modules/md-math.js');
  // 1. Escaped \$ inside math must stay intact inside TeX, while outer \$ unescapes to $
  const escapedMath = renderMdMath(String.raw`Price is $\text{\$10}$ and $x + \$5$, outer \$100.`);
  assert.doesNotMatch(escapedMath, /M1PH/);
  assert.match(escapedMath, /\\text\{\\\$10\}/);
  assert.match(escapedMath, /x \+ \\\$5/);
  assert.match(escapedMath, /outer \$100\./);

  // 2. Chinese currency without spaces stays plain text, while same-line & later inline math still render
  assert.equal(renderMdMath('成本$10到$20之间'), '<p>成本$10到$20之间</p>');
  const zhMath = renderMdMath('当$x=1$时，有$y=2$。');
  assert.match(zhMath, /当<span class="[^"]*m1-math-inline">[\s\S]*x=1[\s\S]*<\/span>时，有<span class="[^"]*m1-math-inline">[\s\S]*y=2[\s\S]*<\/span>。/);
  const mixedCurrencyAndMath = renderMdMath(String.raw`预算示例：成本$10到$20之间，公式内转义 $\text{\$10}$ 与乘法 $2 * 3 * 4$`);
  assert.match(mixedCurrencyAndMath, /预算示例：成本\$10到\$20之间，公式内转义 <span class="[^"]*m1-math-inline"><code>\\text\{\\\$10\}<\/code><\/span> 与乘法 <span class="[^"]*m1-math-inline"><code>2 \* 3 \* 4<\/code><\/span>/);
  const tightCurrencyThenMath = renderMdMath('成本$10到$20，公式$x=1$');
  assert.match(tightCurrencyThenMath, /成本\$10到\$20，公式<span class="[^"]*m1-math-inline"><code>x=1<\/code><\/span>/);

  // 3. Ordered list preserves numbering after display math or fenced code block
  const olMath = renderMdMath('1. 第一步：\n$$\nx = 1\n$$\n2. 第二步：\n```py\nx=1\n```\n3. 第三步');
  assert.match(olMath, /<ol>\n<li>第一步：/);
  assert.match(olMath, /<ol start="2">\n<li>第二步：/);
  assert.match(olMath, /<ol start="3">\n<li>第三步/);

  // 4. Blockquote recursively renders display math, lists, and fenced code without leaking '>'
  const bq = renderMdMath('> 公式如下：\n> $$\n> E = mc^2\n> $$\n> - 条件一\n> - 条件二');
  assert.match(bq, /^<blockquote>\n<p>公式如下：<\/p>\n<div class="m1-math-fallback m1-math-block"><code>E = mc\^2<\/code><\/div>\n<ul>\n<li>条件一/);
  assert.doesNotMatch(bq, /&gt;\s*E = mc\^2/);

  // 5. Display math inside a pipe table cell stays inline without splitting the table
  const tblMath = renderMdMath('| A | B |\n| - | - |\n| $$x^2$$ | text |');
  assert.match(tblMath, /^<table><thead><tr><th>A<\/th><th>B<\/th><\/tr><\/thead><tbody><tr><td><span class="m1-math-fallback m1-math-inline"><code>x\^2<\/code><\/span><\/td><td>text<\/td><\/tr><\/tbody><\/table>$/);

  // 6. Bare LaTeX display environments render as math blocks instead of being mangled by emphasis
  const bareAlign = renderMdMath(String.raw`\begin{align*} a_1 &= b_1 \\ a_2 &= b_2 \end{align*}`);
  assert.match(bareAlign, /m1-math-block/);
  assert.doesNotMatch(bareAlign, /<em>/);

  // 7. Bold+italic, multiplication spacing, escaped punctuation, balanced-paren URLs, HTML sync comments
  assert.equal(renderMdMath('***粗斜体*** 和 2 * 3 * 4'), '<p><strong><em>粗斜体</em></strong> 和 2 * 3 * 4</p>');
  assert.equal(renderMdMath(String.raw`\*literal\* and \_literal\_`), '<p>*literal* and _literal_</p>');
  assert.match(
    renderMdMath('[梯度](https://en.wikipedia.org/wiki/Gradient_(mathematics))'),
    /<a href="https:\/\/en\.wikipedia\.org\/wiki\/Gradient_\(mathematics\)" target="_blank" rel="noopener noreferrer">梯度<\/a>/,
  );
  assert.equal(renderMdMath('<!-- My Notes:start -->\n正文\n<!-- My Notes:end -->'), '<p>正文</p>');
  assert.match(renderMdMath('![图1](.pdfnotes/captures/cap1.png)'), /class="md-img-ref" data-capture="cap1\.png"/);
});

test('resolveAgentBrand maps direct providers and host agents to branded beacons', async () => {
  const { resolveAgentBrand } = await import('../sidecars/reader/modules/agent-beacon.js');
  assert.equal(resolveAgentBrand({ execution_mode: 'direct', provider: 'anthropic', model: 'custom-model' }, {}).id, 'claude');
  assert.equal(resolveAgentBrand({ execution_mode: 'direct', provider: 'gemini', model: 'gemini-2.5-flash' }, {}).id, 'gemini');
  assert.equal(resolveAgentBrand({ execution_mode: 'direct', provider: 'openai', model: 'gpt-4o-mini' }, {}).id, 'openai');
  assert.equal(resolveAgentBrand({ execution_mode: 'direct', provider: 'deepseek', model: 'deepseek-chat' }, {}).id, 'deepseek');
  assert.equal(resolveAgentBrand({ execution_mode: 'mcp' }, { hostAgent: 'antigravity', provider: 'openai' }).id, 'antigravity');
  assert.equal(resolveAgentBrand({ execution_mode: 'mcp' }, { hostAgent: 'claude' }).id, 'claude');
  assert.equal(resolveAgentBrand(null, { hostAgent: 'codex' }).id, 'openai');
  assert.equal(resolveAgentBrand(null, { hostAgent: 'chatgpt' }).id, 'openai');
  assert.equal(resolveAgentBrand({ execution_mode: 'mcp' }, { hostAgent: 'dsh' }).id, 'deepseek');
  assert.equal(resolveAgentBrand({ execution_mode: 'mcp' }, { provider: 'openai', model: 'gpt-4o' }).id, 'generic');
  assert.equal(resolveAgentBrand({ execution_mode: 'direct' }, { hostAgent: 'claude', provider: 'openai', model: 'gpt-4o', recipient: 'OpenAI' }).id, 'generic');
  assert.equal(resolveAgentBrand({ execution_mode: 'mcp' }, {}).id, 'generic');
});

test('merge review keeps its ordered line summary current while editing', async t => {
  const res = { path: 'fixture.md', full_md: 'Intro\nProof\nExample\nEnd', merged_md_hash: 'h1',
    draft_path: 'draft.md', draft_version: 1, draft_text: 'draft', proposed_md: 'Intro\nProof\nNew\nEnd' };
  notesMyApi.read = async () => ({ ...res });
  setDoc({ id: 'line-summary' });
  await ui['ns-tab-book'].fire();
  await ui['ns-confirm-btn'].fire();
  assert.equal(ui['ns-merge'].open, true);
  t.after(() => ui['ns-merge-close'].fire());
  const steps = ui['ns-merge-steps'];
  assert.match(steps.textContent, /\+1 \/ -1 lines/);
  function editProposal(text) {
    ui['ns-proposal'].value = text;
    ui['ns-proposal'].fire('input');
    return steps.textContent;
  }
  assert.match(editProposal(res.full_md), /No line differences/);
  assert.match(editProposal('Intro\nExample\nProof\nEnd'), /\+1 \/ -1 lines/);
  assert.match(editProposal('Intro\nProof\nProof\nExample\nEnd'), /\+1 \/ -0 lines/);
  assert.match(editProposal(res.full_md + '\nChapter 1\nChapter 2\nChapter 3'), /\+3 \/ -0 lines/);
});

test('unfinished Markdown URLs stay literal and escaped labels render without placeholders', async () => {
  const { renderMdMath } = await import('../sidecars/reader/modules/md-math.js');
  const url = 'https://example.org/paper';
  for (const prefix of ['[Paper](', '![Paper](']) {
    assert.equal(renderMdMath(prefix + url), '<p>' + prefix + url + '</p>');
    assert.match(renderMdMath(prefix + url + ')'), /href="https:\/\/example.org\/paper"/);
  }
  assert.match(renderMdMath('[A\\_1 and **bold**](' + url + ')'), /A_1 and <strong>bold<\/strong><\/a>/);
  assert.match(renderMdMath('![Figure \\_2](.pdfnotes/captures/cap.png)'), /data-capture="cap.png">Figure _2<\/span>/);
  assert.match(renderMdMath('[Paper](https://example.org/paper_(English)?v=1&lang=en)'), /href="https:\/\/example.org\/paper_\(English\)\?v=1&amp;lang=en"/);
});

test('a relation at the start of a LaTeX line is not a Markdown quote', async () => {
  const { renderMdMath } = await import('../sidecars/reader/modules/md-math.js');
  for (const [open, close] of [['$$', '$$'], ['\\[', '\\]'], ['\\begin{aligned}', '\\end{aligned}']]) {
    const math = renderMdMath(open + '\na\n> b\n' + close + '\n> A genuine quote');
    assert.match(math, /a\n&gt; b[\s\S]*?<\/code><\/div>\n<blockquote>\n<p>A genuine quote<\/p>/);
    assert.doesNotMatch(math, /M1PH/);
  }
  const quotedMath = renderMdMath('> $$\n> a\n> > b\n> $$');
  assert.match(quotedMath, /^<blockquote>\n<div .*><code>a\n&gt; b<\/code><\/div>\n<\/blockquote>$/);
  assert.match(renderMdMath('$$\n> A separate quote while writing'), /<blockquote>\n<p>A separate quote/);
});
