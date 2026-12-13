// Real reader gateway and SQLite, with a synthetic local book and AI disabled.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const { chromium } = createRequire(import.meta.url)('playwright');
const root = mkdtempSync(join(tmpdir(), 'reader-map-manual-'));
const pdf = join(root, 'Study notes.pdf');
const py = process.env.PDF_READER_PYTHON || 'python3';
let reader, browser;

try {
  execFileSync(py, ['-c', `
import pymupdf, sys
book = pymupdf.open()
book.new_page().insert_text((60, 70), "Vectors, matrices and linear maps.")
book.new_page().insert_text((60, 70), "Practice exercises for linear algebra.")
book.save(sys.argv[1])
`, pdf]);
  reader = spawn(process.execPath, ['sidecars/reader/main.mjs', '--standalone'], {
    env: { ...process.env, PDF_READER_PYTHON: py, PDF_READER_NOTES_DIR: join(root, 'notes'),
      PDF_READER_RUN_DIR: join(root, 'run'), PDF_READER_HOST: 'standalone',
      PDF_READER_AI_PROVIDER: 'disabled', OPENAI_API_KEY: '', ANTHROPIC_API_KEY: '', GEMINI_API_KEY: '', DEEPSEEK_API_KEY: '' },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  const [chunk] = await once(reader.stdout, 'data', { signal: AbortSignal.timeout(10_000) });
  const url = String(chunk).match(/http:\/\/127\.0\.0\.1:\d+/)[0] + '/?file=' + encodeURIComponent(pdf);
  browser = await chromium.launch();
  const errors = [], aiRequests = [], writes = [];
  async function book(options) {
    const page = await browser.newPage({ ...options, locale: 'en-US', reducedMotion: 'reduce' });
    page.setDefaultTimeout(10_000);
    page.on('pageerror', e => { errors.push(e.message); console.error(e.message); });
    page.on('request', req => {
      const path = new URL(req.url()).pathname;
      if (path.startsWith('/api/ai/knowledge') || path === '/api/knowledge/links') aiRequests.push(path);
      if (path === '/api/graph/run' || path === '/api/knowledge/mastery') {
        const op = req.postDataJSON()?.op;
        if (!['read', 'status'].includes(op)) aiRequests.push(path + ':' + op);
      }
      if (path === '/api/knowledge') {
        const body = req.postDataJSON();
        if (body?.link_grant) aiRequests.push('unexpected grant');
        if (body?.op && body.op !== 'read') writes.push(body.op);
      }
    });
    await page.goto(url);
    await page.waitForFunction(() => window.__pdfReaderBridge?.itemsReady);
    return page;
  }
  const page = await book({ viewport: { width: 1280, height: 820 } });
  const rpc = (op, fields = {}) => page.evaluate(async ({ op, fields }) => {
    const { id, fp } = window.__pdfReaderBridge.doc;
    const res = await window.sidecar.fetch('/api/knowledge', { method: 'POST',
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ doc: id, fp, op, ...fields }) });
    return res.json();
  }, { op, fields });
  const read = () => rpc('read');
  let graph = await read();
  for (const [name, aliases] of [['Matrix', ''], ['Vector', 'Euclidean array'], ['Linear map', '']]) {
    graph = await rpc('add', { name, aliases, page: 1, origin: 'concept', revision: graph.revision });
    assert.equal(graph.ok, true);
  }
  const status = () => page.locator('#kg-action-status').innerText();
  const node = name => page.getByRole('button', { name, exact: true });
  const center = async name => {
    const box = await node(name).locator('.kg-star-svg').boundingBox();
    return [box.x + box.width / 2, box.y + box.height / 2];
  };
  const idle = () => page.waitForFunction(() => document.querySelector('#knowledge-map[open]')?.dataset.action === undefined);
  const active = kind => page.waitForFunction(kind => document.querySelector('#knowledge-map[open]')?.dataset.action === kind, kind);
  const saved = async (op, trigger) => {
    const received = page.waitForResponse(r => r.url().endsWith('/api/knowledge') && r.request().postDataJSON().op === op);
    await trigger();
    assert.equal((await (await received).json()).ok, true);
    await page.waitForSelector('.kg-body:not([inert])');
  };
  const stage = async name => (await read()).nodes.find(n => n.name === name).stage;

  await page.click('#btn-knowledge');
  await node('Matrix').waitFor();
  assert.equal(await page.locator('.kg-node[aria-pressed=true]').count(), 0, 'a fresh map does not preselect a card');
  assert.equal(await page.locator('.kg-link-form').count(), 0, 'no link form until requested');

  const editor = page.locator('.kg-editor[open]');
  const title = editor.locator('[name=name]');
  const closeEditor = async () => {
    await page.keyboard.press('Escape');
    await editor.waitFor({ state: 'hidden' });
  };
  const assertCentered = async locator => {
    await locator.waitFor();
    assert.ok(await locator.evaluate(el => {
      const box = el.getBoundingClientRect();
      return el.matches(':modal') && Math.abs(box.left + box.width / 2 - innerWidth / 2) <= 1
        && Math.abs(box.top + box.height / 2 - innerHeight / 2) <= 1
        && box.width <= innerWidth && box.height <= innerHeight && el.scrollWidth <= el.clientWidth + 1;
    }), 'a single centered native dialog, not a bottom sheet');
  };
  const palette = page.locator('.kg-link-palette');
  const pick = relation => palette.locator(`[data-relation="${relation}"]`);
  const arm = async relation => {
    await page.click('.kg-action-link');
    await pick(relation).click();
    await active('link');
    assert.equal(await page.locator('.kg-link-form').count(), 0);
    assert.equal(await editor.count(), 0);
  };

  // Clicking a star edits immediately. Stage controls coexist with editing,
  // but cannot discard a changed form or advance through accidental clicks.
  await node('Vector').press('Enter');
  await assertCentered(editor);
  assert.equal(await title.inputValue(), 'Vector');
  assert.equal(await editor.locator('.kg-card-jump').isVisible(), true);
  assert.equal(await editor.locator('.kg-stage-rollback').count(), 0);
  await saved('learn', () => editor.locator('.kg-card-learn').press('Space'));
  assert.match(await status(), /Marked as learned: Vector/);
  assert.equal(await stage('Vector'), 1);
  assert.equal(await stage('Matrix'), 0);
  await saved('review', () => editor.locator('.kg-card-review').click());
  assert.equal(await stage('Vector'), 2);
  await saved('mention', () => editor.locator('.kg-card-mention').click());
  await saved('review_rollback', () => editor.locator('.kg-stage-rollback').click());
  assert.equal(await stage('Vector'), 1);
  assert.match(await editor.locator('.kg-stage-meta').innerText(), /Learned.*Mentions 1/);
  await editor.locator('.kg-stage-rollback').focus();
  await saved('review_rollback', () => page.keyboard.down('Enter'));
  assert.equal(await stage('Vector'), 0);
  assert.equal(await editor.locator('.kg-stage-rollback').count(), 0);
  assert.ok(await editor.locator('.kg-card-learn').evaluate(b => b === document.activeElement));
  await page.keyboard.down('Enter'); // Native repeat now lands on Learn.
  await page.keyboard.up('Enter');
  assert.equal(await stage('Vector'), 0, 'a held key does not re-advance the stage after Step back');
  await title.fill('Discard this');
  assert.equal(await editor.locator('.kg-card-actions').getAttribute('inert'), '');
  await closeEditor();
  assert.equal(await node('Vector').evaluate(btn => btn === document.activeElement), true);
  assert.ok((await read()).nodes.some(n => n.name === 'Vector'));
  await node('Vector').click();
  await title.fill('Matrix');
  await editor.locator('.kg-save').click();
  await editor.locator('.kg-editor-error').filter({ hasText: /already exists/ }).waitFor();
  assert.equal(await title.inputValue(), 'Matrix', 'rejected save retains draft');
  await title.fill('Vector');
  const summary = editor.locator('[name=summary]');
  await summary.fill('A direction and a length.');
  await summary.press('End');
  await page.keyboard.down('Enter');
  await page.keyboard.down('Enter');
  await page.keyboard.up('Enter');
  assert.equal(await summary.inputValue(), 'A direction and a length.\n\n', 'multiline input keeps native Enter');
  await saved('edit', () => editor.locator('.kg-save').click());
  assert.equal((await read()).nodes.find(n => n.name === 'Vector').summary, 'A direction and a length.');
  assert.equal(await page.isVisible('.kg-details'), false);

  // Toolbar does not implicitly use the selected star. Choose a line first.
  await page.click('.kg-star-names-toggle');
  await page.locator('.kg-action-link').focus();
  await page.keyboard.down('Enter');
  await page.keyboard.down('Enter'); // Focus moved from Link to the first swatch.
  await page.keyboard.up('Enter');
  assert.equal(await palette.isVisible(), true, 'a held key cannot also choose a line style');
  assert.deepEqual(await palette.locator('button').evaluateAll(buttons => buttons.map(b => b.dataset.relation)),
    ['requires', 'applies', 'related', 'contrasts']);
  for (const relation of ['requires', 'applies']) assert.equal(await pick(relation).locator('.kg-relation-arrow').count(), 1);
  for (const relation of ['related', 'contrasts']) assert.equal(await pick(relation).locator('.kg-relation-arrow').count(), 0);
  assert.equal(await palette.locator('input, select, textarea').count(), 0);
  await page.keyboard.press('ArrowRight');
  assert.equal(await pick('applies').evaluate(b => b === document.activeElement), true);
  await page.keyboard.down('Enter');
  await page.keyboard.down('Enter'); // Focus moved from the swatch to the canvas.
  await page.keyboard.up('Enter');
  await active('link');
  assert.equal(await page.locator('[data-link-source]').count(), 0);
  await node('Matrix').focus();
  await page.keyboard.down('Enter');
  await page.keyboard.down('Enter'); // Focus moved from the source to the next star.
  await page.keyboard.up('Enter');
  assert.equal((await read()).edges.length, 0, 'a held key cannot also commit the next endpoint');
  await node('Vector').hover();
  await page.locator('.kg-drawing-line[marker-mid]').waitFor();
  assert.equal(await page.locator('.kg-star-peek strong').innerText(), 'Vector',
    'hover names must still identify targets while drawing with labels hidden');
  assert.equal(await node('Matrix').getAttribute('aria-disabled'), 'true');
  await page.keyboard.press('Tab');
  assert.ok(await node('Linear map').evaluate(b => b === document.activeElement));
  assert.equal(await page.locator('.kg-star-peek strong').innerText(), 'Linear map');
  assert.equal(await node('Linear map').getAttribute('aria-describedby'), 'kg-action-status kg-star-peek');
  assert.deepEqual(await page.locator('.kg-node.is-lit').evaluateAll(nodes => nodes.map(b => b.getAttribute('aria-label'))),
    ['Linear map']);
  const previewMidpoint = async (source, target) => {
    const canvasPoint = name => node(name).evaluate(b => ['--kg-x', '--kg-y'].map(k => parseFloat(b.style.getPropertyValue(k))));
    const [a, b] = await Promise.all([canvasPoint(source), canvasPoint(target)]);
    const d = await page.locator('.kg-drawing-line').getAttribute('d');
    const [, x, y] = d.match(/ L([\d.\-]+) ([\d.\-]+)/);
    assert.deepEqual([Number(x), Number(y)], a.map((v, i) => (v + b[i]) / 2));
  };
  await previewMidpoint('Matrix', 'Linear map');
  const [vx, vy] = await center('Vector');
  await page.mouse.move(vx + 1, vy);
  assert.equal(await page.locator('.kg-star-peek strong').innerText(), 'Vector', 'mouse motion reclaims the preview');
  await previewMidpoint('Matrix', 'Vector');
  // Focus is still on Linear map. Enter must first show that target, not save
  // to a different star from the one visible on the canvas.
  await page.keyboard.press('Enter');
  assert.equal(await page.locator('.kg-star-peek strong').innerText(), 'Linear map');
  await previewMidpoint('Matrix', 'Linear map');
  assert.equal((await read()).edges.length, 0);
  await page.keyboard.press('Escape');
  await idle();
  assert.equal(await page.locator('.kg-drawing-line').count(), 0);
  assert.equal((await read()).edges.length, 0);

  await page.click('.kg-star-names-toggle');
  await arm('applies');
  await node('Matrix').click();
  await node('Matrix').press('Enter');
  assert.equal((await read()).edges.length, 0, 'self-link is ignored');
  await page.locator('.kg-search').fill('Euclidean');
  assert.equal(await page.locator('.kg-node').count(), 1, 'search by alias while choosing the other end');

  // Let SQLite commit but hold its acknowledgement. Closing the draft at
  // this point would pretend to cancel a write that has already happened.
  let markCommitted, rejectCommit, acknowledge;
  const committed = new Promise((resolve, reject) => { markCommitted = resolve; rejectCommit = reject; });
  const releaseAck = new Promise(resolve => { acknowledge = resolve; });
  const knowledgeEndpoint = '**/api/knowledge';
  let linkRequests = 0;
  const holdLinkAck = async route => {
    if (route.request().postDataJSON().op !== 'link') return route.continue();
    linkRequests++;
    try {
      const response = await route.fetch();
      const reply = await response.json();
      markCommitted(reply);
      await releaseAck;
      await route.fulfill({ response });
    } catch (err) {
      rejectCommit(err);
      throw err;
    }
  };
  await page.route(knowledgeEndpoint, holdLinkAck);
  const acknowledged = page.waitForResponse(r => r.url().endsWith('/api/knowledge') && r.request().postDataJSON().op === 'link');
  try {
    await node('Vector').click();
    assert.equal((await committed).ok, true);
    assert.equal((await read()).edges.length, 1, 'the server has already committed');
    const pending = page.locator('#knowledge-map[open][data-save-pending]');
    const assertPending = async () => {
      assert.equal(await pending.isVisible(), true);
      assert.equal(await page.locator('.kg-link-form').count(), 0, 'drawing does not open a form');
      assert.match(await status(), /Saving.*cannot be canceled/);
    };
    // Real key events and the docked toolbar toggle must not hide the save.
    await page.keyboard.press('Escape');
    await assertPending();
    await page.keyboard.press('k');
    await assertPending();
    await page.click('#btn-knowledge');
    await assertPending();
    assert.equal(await pending.locator('[role=status]#kg-action-status').evaluate(el => !el.closest('[inert]')), true);
    // The gesture Cancel is blocked even via actual pointer input.
    const cancelBox = await page.locator('.kg-action-cancel').boundingBox();
    await page.mouse.click(cancelBox.x + cancelBox.width / 2, cancelBox.y + cancelBox.height / 2);
    await assertPending();
    await pending.evaluate(panel => panel.requestClose());
    await assertPending();
    assert.equal(linkRequests, 1);
  } finally {
    acknowledge();
    await acknowledged.catch(() => {});
    await page.unroute(knowledgeEndpoint, holdLinkAck);
  }
  assert.equal((await (await acknowledged).json()).ok, true);
  await page.waitForSelector('.kg-body:not([inert])');
  assert.match(await status(), /Connection saved/);
  assert.equal(await page.locator('#knowledge-map[data-save-pending]').count(), 0);
  assert.equal(await editor.count(), 0);
  const [created] = (await read()).edges;
  assert.equal(created.relation, 'applies');
  assert.equal(created.source, (await read()).nodes.find(n => n.name === 'Matrix').id);
  assert.equal(created.target, (await read()).nodes.find(n => n.name === 'Vector').id);
  await idle();
  await page.locator('.kg-search').fill('');
  const beforeNoop = await read(), writeCount = writes.length;
  await node('Vector').click();
  const mainButton = editor.locator('.kg-save');
  assert.equal(await mainButton.innerText(), 'Close');
  await title.fill('Edited title');
  assert.equal(await mainButton.innerText(), 'Save card');
  assert.equal(await editor.locator('.kg-editor-footer .kg-ghost-btn').isVisible(), true);
  await title.fill('Vector');
  assert.equal(await mainButton.innerText(), 'Close');
  await title.press('Enter');
  await editor.waitFor({ state: 'hidden' });
  assert.equal(writes.length, writeCount, 'reverting field edits and closing issues no request');
  assert.deepEqual(await read(), beforeNoop, 'closing does not change the graph revision');
  await saved('undo_link', () => page.locator('.kg-link-undo').click());
  assert.equal((await read()).edges.length, 0);

  await page.locator('.kg-search').fill('');
  // Explicit "from here" on a card also opens just the swatches. The second
  // endpoint saves in one step, including via keyboard.
  await node('Matrix').click();
  await editor.locator('.kg-card-link').click();
  await pick('requires').press('Enter');
  await saved('link', () => node('Vector').press('Space'));
  await page.locator('.kg-edge-requires[marker-mid]').waitFor();
  assert.equal((await read()).edges[0].source, created.source);
  // Cycling a prerequisite must fail without dropping the active gesture.
  await arm('requires');
  await node('Vector').click();
  await node('Matrix').click();
  await page.locator('.kg-error').filter({ hasText: /cycle/ }).waitFor();
  assert.equal((await read()).edges.length, 1);
  await page.keyboard.press('Escape');
  await idle();
  // Editing an existing edge can still reverse it and keep a multiline note.
  await node('Vector').click();
  await editor.locator('.kg-connection-edit').click();
  await editor.locator('.kg-link-reverse').click();
  await editor.locator('.kg-link-options summary').click();
  await editor.locator('[name=reason]').fill('Line 1\\nLine 2');
  await saved('replace_link', () => editor.locator('.kg-link').click());
  const reversed = (await read()).edges[0];
  assert.equal(reversed.source, created.target);
  assert.equal(reversed.reason, 'Line 1\\nLine 2');
  const edgeRevision = (await read()).revision;
  await node('Matrix').click();
  await editor.locator('.kg-connection-edit').click();
  await editor.locator('.kg-link-reverse').click();
  await editor.locator('.kg-link-reverse').click();
  assert.equal(await editor.locator('.kg-link').innerText(), 'Back to card');
  await editor.locator('.kg-link').click();
  await editor.locator('.kg-edit-form').waitFor();
  await closeEditor();
  assert.equal((await read()).revision, edgeRevision, 'closing an unchanged edge preserves undo, too');
  // Don't replace the saved reason or alter the revision on duplicate drawing.
  const beforeDuplicate = (await read()).revision;
  await arm('requires');
  await node('Vector').click();
  await node('Matrix').click();
  await page.locator('.kg-error').filter({ hasText: /Already connected/ }).waitFor();
  assert.equal((await read()).revision, beforeDuplicate);
  await page.keyboard.press('Escape');
  await saved('undo_link', () => page.locator('.kg-link-undo').click());
  assert.equal((await read()).edges[0].source, created.source);
  await node('Matrix').click();
  await saved('unlink', () => editor.locator('.kg-connection .kg-icon-x').click());
  assert.equal((await read()).edges.length, 0);

  // Pointer drag between stars draws a line only in an armed mode.
  await arm('related');
  const start = await center('Vector'), end = await center('Matrix');
  await page.mouse.move(...start);
  await page.mouse.down();
  await page.mouse.move(...end, { steps: 8 });
  await saved('link', () => page.mouse.up());
  assert.equal(await page.locator('.kg-edge-related').getAttribute('marker-mid'), null);
  await arm('contrasts');
  await node('Vector').click();
  await saved('link', () => node('Matrix').click());
  assert.notEqual(await page.locator('.kg-edge-related').getAttribute('d'), await page.locator('.kg-edge-contrasts').getAttribute('d'));
  assert.equal(await page.locator('.kg-edge-glow,.kg-edge-flow').count(), 0);
  await saved('undo_link', () => page.locator('.kg-link-undo').click());
  await node('Matrix').click();
  await saved('unlink', () => editor.locator('.kg-connection .kg-icon-x').click());

  // Deletion requires explicit confirmation with default focus on Cancel.
  await node('Linear map').click();
  await page.click('.kg-card-more > summary');
  await page.click('.kg-card-remove');
  await page.locator('.kg-remove-confirm').waitFor();
  assert.equal(await editor.locator('.kg-editor-footer .kg-ghost-btn').evaluate(b => b === document.activeElement), true);
  assert.equal((await read()).nodes.length, 3, 'deletion waits for explicit confirmation');
  await page.keyboard.press('Escape');
  assert.equal((await read()).nodes.length, 3);
  await page.click('.kg-card-more > summary');
  await page.click('.kg-card-remove');
  await saved('remove', () => editor.locator('.kg-editor-footer .kg-danger-btn').click());
  assert.equal((await read()).nodes.length, 2);

  // A user can place stars atop each other; don't move a neighbor to "fix"
  // this. Both cards remain reachable through the keyboard and alias search.
  const from = await center('Vector'), onto = await center('Matrix');
  await page.mouse.move(...from);
  await page.mouse.down();
  await page.mouse.move(...onto, { steps: 8 });
  await page.mouse.up();
  const placed = await center('Vector'), still = await center('Matrix');
  assert.ok(Math.hypot(placed[0] - onto[0], placed[1] - onto[1]) < 2);
  assert.ok(Math.hypot(still[0] - onto[0], still[1] - onto[1]) < 1);
  await node('Matrix').press('Enter');
  assert.equal(await title.inputValue(), 'Matrix');
  await closeEditor();
  await page.fill('.kg-search', 'Euclidean');
  assert.equal(await page.locator('.kg-node').count(), 1);
  await node('Vector').click();
  assert.equal(await title.inputValue(), 'Vector');
  await closeEditor();

  // Mobile / 390px narrow screen check: zero horizontal overflow and full touch button flow.
  const phone = await book({ viewport: { width: 390, height: 720 }, hasTouch: true, isMobile: true });
  await phone.tap('#btn-knowledge');
  const narrow = phone.locator('#knowledge-map[open]');
  await narrow.waitFor();
  assert.equal(await narrow.evaluate(el => el.matches(':modal')), true);
  await narrow.locator('.kg-add').tap();
  await assertCentered(narrow.locator('.kg-editor[open]'));
  assert.equal(await narrow.locator('.kg-edit-options').getAttribute('open'), null);
  assert.match(await narrow.locator('.kg-edit-form .kg-draft-help').innerText(), /PDF page 1/);
  const narrowTitle = narrow.locator('[name=name]');
  await narrowTitle.fill('Orthogonal vectors');
  await narrowTitle.press('Enter');
  await narrow.locator('.kg-node').filter({ hasText: 'Orthogonal vectors' }).waitFor();
  assert.equal((await read()).nodes.find(n => n.name === 'Orthogonal vectors').page, 1);
  assert.ok(await narrow.evaluate(el => el.scrollWidth <= el.clientWidth + 1), 'no horizontal overflow on a phone');
  assert.equal(await narrow.locator('.kg-details').isVisible(), false);
  await narrow.locator('.kg-node').filter({ hasText: 'Orthogonal vectors' }).tap();
  await narrow.locator('.kg-card-learn').tap();
  await narrow.locator('.kg-node[data-stage="1"]').filter({ hasText: 'Orthogonal vectors' }).waitFor();
  assert.equal(await stage('Orthogonal vectors'), 1);
  await narrow.locator('.kg-card-link').tap();
  const phoneTypes = narrow.locator('.kg-link-palette');
  assert.equal(await phoneTypes.isVisible(), true);
  assert.ok(await narrow.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
  await phoneTypes.locator('[data-relation=contrasts]').tap();
  await narrow.locator('.kg-node').filter({ hasText: /^Matrix$/ }).tap();
  await narrow.locator('.kg-edge-contrasts').waitFor();
  assert.equal((await read()).edges[0].relation, 'contrasts');
  assert.deepEqual(aiRequests, []);
  assert.deepEqual(errors, []);
  console.log('Manual button-centric Knowledge Map browser acceptance passed');
} finally {
  await browser?.close();
  if (reader?.exitCode === null) {
    const stopped = once(reader, 'exit');
    reader.kill();
    await stopped;
  }
  rmSync(root, { recursive: true, force: true });
}
