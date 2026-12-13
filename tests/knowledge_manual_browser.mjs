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
  const errors = [], aiRequests = [];
  async function book(options) {
    const page = await browser.newPage({ ...options, locale: 'en-US', reducedMotion: 'reduce' });
    page.setDefaultTimeout(10_000);
    page.on('pageerror', e => errors.push(e.message));
    page.on('request', req => {
      if (req.url().includes('/api/ai/knowledge')) aiRequests.push(req.url());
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

  // Card-direct button-centric progress flow: select a card -> 1-click Learn / Review.
  await node('Vector').press('Enter');
  await page.locator('.kg-card-learn').waitFor();
  // Cards with page > 0 always expose a direct Jump button even without a quote.
  assert.equal(await page.locator('.kg-card-jump').isVisible(), true);
  await saved('learn', () => page.locator('.kg-card-learn').press('Space'));
  assert.match(await status(), /Marked as learned: Vector/);
  assert.equal(await stage('Vector'), 1);
  assert.equal(await stage('Matrix'), 0);

  // Stage button automatically advances to Review for stage-1 card.
  await page.locator('.kg-card-review').waitFor();
  await saved('review', () => page.locator('.kg-card-review').click());
  assert.equal(await stage('Vector'), 2);
  assert.equal((await read()).nodes.find(n => n.name === 'Vector').mentions, 0);
  await page.locator('.kg-card-mention').waitFor();

  // Selecting another unstudied card shows Learn (not Review) and never mutates state on click.
  await node('Linear map').click();
  await page.locator('.kg-card-learn').waitFor();
  assert.equal(await page.locator('.kg-card-review').count(), 0);
  assert.equal(await stage('Linear map'), 0, 'browsing a card never mutates its stage');

  // Direct card edit + Escape cancellation restores focus to Edit button without saving.
  await node('Vector').click();
  await page.locator('.kg-card-edit').click();
  const title = page.locator('.kg-edit-form [name=name]');
  assert.equal(await title.inputValue(), 'Vector');
  await title.fill('Discard this');
  await page.keyboard.press('Escape');
  await page.locator('.kg-card-edit').waitFor();
  assert.equal(await page.locator('.kg-edit-form').count(), 0);
  assert.equal(await page.locator('.kg-card-edit').evaluate(btn => btn === document.activeElement), true);
  assert.equal((await read()).nodes.find(n => n.name === 'Vector').name, 'Vector');

  // Topbar Link when a card is selected opens the link editor directly; Escape cancels cleanly.
  await node('Matrix').click();
  await page.locator('.kg-card-link').click();
  const link = page.locator('.kg-link-preview');
  await link.waitFor();
  const types = link.locator('.kg-relation-picker');
  const pick = relation => types.locator(`[data-relation="${relation}"]`);
  assert.deepEqual(await types.locator('button').evaluateAll(buttons => buttons.map(b => b.dataset.relation)),
    ['requires', 'applies', 'related', 'contrasts']);
  for (const relation of ['requires', 'applies']) assert.equal(await pick(relation).locator('.kg-relation-arrow').count(), 1);
  for (const relation of ['related', 'contrasts']) assert.equal(await pick(relation).locator('.kg-relation-arrow').count(), 0);
  assert.equal(await link.locator('.kg-link').isDisabled(), true);
  assert.equal(await node('Matrix').getAttribute('aria-disabled'), 'true');
  await page.keyboard.press('Escape');
  await idle();
  assert.equal(await link.count(), 0);
  assert.equal(await page.locator('.kg-card-link').evaluate(b => b === document.activeElement), true);
  assert.equal((await read()).edges.length, 0);

  // Choose target via canvas click or search filter + relation pill button, never writing before Save.
  await page.locator('.kg-card-link').click();
  await link.waitFor();
  await active('link');
  await node('Vector').click();
  await pick('applies').click();
  assert.equal(await link.locator('[name=relation]').inputValue(), 'applies');
  const lookup = link.locator('[name=link_search]');
  await lookup.fill('wrong result');
  assert.equal(await link.locator('[name=target] option').count(), 1);
  await lookup.fill('Euclidean');
  await lookup.press('Enter');
  assert.equal(await link.locator('[name=target]').evaluate(select => select === document.activeElement), true);
  await link.locator('[name=target]').selectOption({ label: 'Vector' });
  assert.match(await link.locator('.kg-link-direction').innerText(), /Vector uses Matrix/);
  assert.equal((await read()).edges.length, 0);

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
    await link.locator('.kg-link').click();
    assert.equal((await committed).ok, true);
    assert.equal((await read()).edges.length, 1, 'the server has already committed');
    const pending = page.locator('#knowledge-map[open][data-save-pending]');
    const assertPending = async () => {
      assert.equal(await pending.isVisible(), true);
      assert.equal(await link.isVisible(), true, 'a submitted draft must stay open until its result arrives');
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
    // The on-sheet Cancel is blocked even via actual pointer input.
    const cancelBox = await link.locator('.kg-form-actions .kg-ghost-btn').boundingBox();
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
  assert.equal(await link.count(), 0);
  const [created] = (await read()).edges;
  assert.equal(created.relation, 'applies');
  assert.equal(created.source, (await read()).nodes.find(n => n.name === 'Matrix').id);
  assert.equal(created.target, (await read()).nodes.find(n => n.name === 'Vector').id);
  await idle();
  await saved('undo_link', () => page.locator('.kg-link-undo').click());
  assert.equal((await read()).edges.length, 0);

  // Deletion requires explicit confirmation with default focus on Cancel.
  await node('Linear map').click();
  await page.click('.kg-card-more > summary');
  await page.click('.kg-card-remove');
  await page.locator('.kg-remove-confirm').waitFor();
  assert.equal(await page.locator('.kg-remove-confirm .kg-ghost-btn').evaluate(b => b === document.activeElement), true);
  assert.equal((await read()).nodes.length, 3, 'deletion waits for explicit confirmation');
  await page.keyboard.press('Escape');
  assert.equal((await read()).nodes.length, 3);
  await page.click('.kg-card-more > summary');
  await page.click('.kg-card-remove');
  await saved('remove', () => page.locator('.kg-remove-confirm .kg-danger-btn').click());
  assert.equal((await read()).nodes.length, 2);

  // Mobile / 390px narrow screen check: zero horizontal overflow and full touch button flow.
  const phone = await book({ viewport: { width: 390, height: 720 }, hasTouch: true, isMobile: true });
  await phone.tap('#btn-knowledge');
  const narrow = phone.locator('#knowledge-map[open]');
  await narrow.waitFor();
  assert.equal(await narrow.evaluate(el => el.matches(':modal')), true);
  await narrow.locator('.kg-add').tap();
  assert.equal(await narrow.locator('.kg-edit-options').getAttribute('open'), null);
  assert.match(await narrow.locator('.kg-edit-form .kg-draft-help').innerText(), /PDF page 1/);
  const narrowTitle = narrow.locator('[name=name]');
  await narrowTitle.fill('Orthogonal vectors');
  await narrowTitle.press('Enter');
  await narrow.locator('.kg-node').filter({ hasText: 'Orthogonal vectors' }).waitFor();
  assert.equal((await read()).nodes.find(n => n.name === 'Orthogonal vectors').page, 1);
  assert.ok(await narrow.evaluate(el => el.scrollWidth <= el.clientWidth + 1), 'no horizontal overflow on a phone');
  await narrow.locator('.kg-card-learn').tap();
  await narrow.locator('.kg-node[data-stage="1"]').filter({ hasText: 'Orthogonal vectors' }).waitFor();
  assert.equal(await stage('Orthogonal vectors'), 1);
  await narrow.locator('.kg-card-link').tap();
  const phoneLink = narrow.locator('.kg-link-preview');
  await phoneLink.waitFor();
  const phoneTypes = phoneLink.locator('.kg-relation-picker');
  assert.equal(await phoneTypes.isVisible(), true);
  assert.ok(await narrow.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
  await narrow.locator('.kg-node').filter({ hasText: /^Matrix$/ }).tap();
  await phoneTypes.locator('[data-relation=contrasts]').tap();
  assert.equal(await phoneLink.locator('[name=relation]').inputValue(), 'contrasts');
  assert.equal(await phoneLink.locator('.kg-link-reverse').isVisible(), false);
  assert.equal((await read()).edges.length, 0);
  await phoneLink.locator('.kg-link').tap();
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
