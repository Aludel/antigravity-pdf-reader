// Standalone reader, synthetic two-page book, and loopback-only model fixture.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const { chromium } = createRequire(import.meta.url)('playwright');
const root = mkdtempSync(join(tmpdir(), 'reader-links-'));
const pdf = join(root, 'math.pdf');
const py = process.env.PDF_READER_PYTHON || 'python3';
let reader, browser;
const packets = [];
let staleResponse;
const provider = createServer(async (req, res) => {
  let content = '';
  for await (const block of req) content += block;
  const envelope = JSON.parse(content);
  const parts = envelope.messages[0].content;
  const message = typeof parts === 'string' ? parts : parts?.[0]?.text;
  if (!message?.startsWith('PDF_KG_LINKS:')) {
    res.writeHead(422).end();
    return;
  }
  assert.equal(envelope.max_completion_tokens, 1000);
  const packet = JSON.parse(message.split('\n').at(-1));
  packets.push(packet);
  if (packet.node.name === 'Subtraction') {
    staleResponse = res;
    return;
  }
  if (packet.node.name === 'Exponentiation') {
    res.writeHead(503).end();
    return;
  }
  const b = packet.candidates.find(c => c.name === 'Matrix multiplication');
  const edges = b ? [{
    candidate: b.id, excerpt: b.evidence[0], direction: 'symmetric', relation: 'contrasts',
    quote: `Matrix multiplication differs from ${packet.node.name}.`, reason: 'The text distinguishes these operations.',
  }] : [];
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  res.end('data: ' + JSON.stringify({ choices: [{ delta: { content: JSON.stringify({ edges }) } }] }) + '\n\n'
    + 'data: [DONE]\n\n');
});

try {
  execFileSync(py, ['-c', `
import pymupdf, sys
pdf = pymupdf.open()
page = pdf.new_page()
for i, operator in enumerate(("Addition", "Division", "Scalar multiplication", "Subtraction", "Exponentiation")):
    page.insert_text((50, 75 + i * 30), f"Matrix multiplication differs from {operator}.", fontsize=12)
pdf.new_page().insert_text((50, 75), "THIS PAGE WAS NOT APPROVED.")
pdf.save(sys.argv[1])
`, pdf]);
  provider.listen(0, '127.0.0.1');
  await once(provider, 'listening');
  reader = spawn(process.execPath, ['sidecars/reader/main.mjs', '--standalone'], {
    env: { ...process.env, PDF_READER_PYTHON: py, PDF_READER_NOTES_DIR: join(root, 'notes'),
      PDF_READER_RUN_DIR: join(root, 'run'), PDF_READER_HOST: 'claude-desktop',
      PDF_READER_AI_PROVIDER: 'openai', OPENAI_API_KEY: 'local-fixture',
      OPENAI_BASE_URL: 'http://127.0.0.1:' + provider.address().port },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  const [chunk] = await once(reader.stdout, 'data', { signal: AbortSignal.timeout(10_000) });
  const url = String(chunk).match(/http:\/\/127\.0\.0\.1:\d+/)[0];
  browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1240, height: 800 }, reducedMotion: 'reduce' });
  page.setDefaultTimeout(8_000);
  const errors = [];
  let lastRequest;
  page.on('pageerror', e => errors.push(e.message));
  page.on('request', r => {
    if (r.url().endsWith('/api/ai/knowledge-links')) lastRequest = r.postDataJSON();
  });
  await page.goto(url + '/?file=' + encodeURIComponent(pdf));
  await page.waitForFunction(() => window.__pdfReaderBridge?.itemsReady);
  const doc = await page.evaluate(() => window.__pdfReaderBridge.doc);
  const scope = { doc: doc.id, fp: doc.fp };
  const post = (path, data) => page.evaluate(async ({ path, data }) => {
    const res = await window.sidecar.fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data) });
    return res.json();
  }, { path, data: { ...scope, ...data } });
  const read = () => post('/api/knowledge', { op: 'read' });
  const start = await post('/api/book-index', { op: 'start', first: 1, last: 2 });
  assert.ok(start.job?.token, JSON.stringify(start));
  const response = await post('/api/book-index', { op: 'advance', token: start.job.token, next_page: 1 });
  assert.equal(response.indexed, 2);

  async function openMap() {
    await page.click('#btn-knowledge');
    await page.waitForSelector('#knowledge-map[open]');
    if (await page.locator('#knowledge-map.kg-docked').count()) await page.click('.kg-dock-toggle');
  }
  await openMap();
  const node = name => page.locator('.kg-node').filter({ hasText: new RegExp('^' + name + '$') });
  const add = async name => {
    await page.click('.kg-add');
    await page.fill('.kg-edit-form [name=name]', name);
    await page.click('.kg-edit-options summary');
    await page.fill('.kg-edit-form [name=summary]', 'Private synthetic summary, do not send');
    await page.click('.kg-save');
    await page.locator('.kg-card-title-group h2').filter({ hasText: new RegExp('^' + name + '$') }).waitFor();
  };
  await add('Addition');
  await add('Matrix multiplication');
  assert.equal(packets.length, 0, 'default-off must never call a model');

  await page.click('.kg-action-link');
  await page.click('.kg-relation-pick[data-relation=requires]');
  await node('Matrix multiplication').press('Enter');
  await node('Addition').press('Enter');
  await page.waitForSelector('.kg-link-preview');
  assert.equal(await page.inputValue('.kg-link-preview [name=relation]'), 'requires');
  await page.click('.kg-link-reverse');
  assert.match(await page.innerText('.kg-link-direction'), /Addition.*(?:prerequisite|先修)/);
  assert.equal((await read()).edges.length, 0, 'preview alone must never write');
  await page.click('.kg-link-preview .kg-link');
  await page.waitForSelector('.kg-edge-requires[marker-mid]');
  const graph = await read();
  assert.equal(graph.edges[0].source, graph.nodes.find(n => n.name === 'Addition').id);
  await page.click('.kg-link-undo');
  await page.waitForSelector('.kg-edge-requires', { state: 'detached' });
  assert.equal((await read()).edges.length, 0);

  async function dragToAddition() {
    const port = page.locator('.kg-link-port');
    // The graph can refit by one frame when the relation picker collapses.
    // Wait for Playwright to see a stable, hit-testable port before raw mouse input.
    await port.click({ trial: true });
    const begin = await port.boundingBox();
    const end = await node('Addition').boundingBox();
    await page.mouse.move(begin.x + begin.width / 2, begin.y + begin.height / 2);
    await page.mouse.down();
    await page.mouse.move(end.x + end.width / 2, end.y + end.height / 2, { steps: 12 });
    await page.waitForSelector('.kg-link-guide');
    await page.mouse.up();
  }
  await node('Matrix multiplication').click();
  await dragToAddition();
  await page.waitForSelector('.kg-relation-picker');
  assert.equal(await page.locator('.kg-link-preview').count(), 0);
  assert.equal((await read()).edges.length, 0, 'dragging endpoints does not pick a type or write a link');
  await page.click('.kg-relation-pick[data-relation=applies]');
  await page.waitForSelector('.kg-link-preview');
  assert.equal(await page.inputValue('.kg-link-preview [name=relation]'), 'applies');
  await page.click('.kg-link-preview .kg-link');
  await page.waitForSelector('.kg-edge-applies[marker-mid]');
  await page.click('.kg-link-undo');
  await page.waitForSelector('.kg-edge-applies', { state: 'detached' });
  await page.click('.kg-action-link');
  await page.click('.kg-relation-pick[data-relation=contrasts]');
  await dragToAddition();
  assert.equal(await page.inputValue('.kg-link-preview [name=relation]'), 'contrasts');
  assert.equal(await page.locator('.kg-relation-picker').isVisible(), false, 'a pre-chosen type is reused by dragging');
  await page.keyboard.press('Escape');
  await page.waitForSelector('.kg-link-preview', { state: 'detached' });
  assert.equal((await read()).edges.length, 0, 'typed drag still requires explicit Save');
  await page.click('.kg-action-link');
  await page.click('.kg-relation-pick[data-relation=related]');
  await node('Addition').press('Escape');
  assert.equal((await read()).edges.length, 0, 'keyboard cancellation must not write');

  const enable = async mode => {
    await page.click('.kg-more-tools > summary');
    await page.click('.kg-ai-links-settings');
    await page.selectOption('.kg-link-ai-dialog [name=mode]', mode);
    await page.click('.kg-ai-links-enable');
    await page.waitForSelector('.kg-ai-links-settings[aria-pressed=true]', { state: 'attached' });
    await page.waitForSelector('.kg-ai-on');
    assert.equal(await page.locator('.kg-more-tools').getAttribute('open'), null);
  };
  await enable('suggest');
  await add('Scalar multiplication');
  await page.waitForSelector('.kg-ai-link-suggestion');
  const allowance = page.locator('.kg-link-ai-review .kg-ai-link-budget');
  await allowance.filter({ hasText: /4\/5/ }).waitFor();
  assert.match(await page.innerText('.kg-ai-link-suggestion'), /Matrix multiplication differs from Scalar multiplication\./);
  assert.equal((await read()).edges.length, 0, 'suggestion without confirmation must not write');
  const replay = await post('/api/ai/knowledge-links', lastRequest);
  assert.equal(packets.length, 1, 'a lost response retry must not charge another attempt');
  const prohibited = await post('/api/knowledge/links', { ...lastRequest, op: 'accept_auto', ids: [replay.edges[0].id] });
  assert.equal(prohibited.ok, false);
  assert.equal((await read()).edges.length, 0);
  await page.check('.kg-ai-link-suggestion input[type=checkbox]');
  await page.click('.kg-ai-links-accept');
  await page.waitForSelector('.kg-edge-contrasts');
  assert.equal(await page.getAttribute('.kg-edge-contrasts', 'marker-mid'), null);
  assert.match(await page.innerText('.kg-follow'), /—/);
  // The other knowledge mode consumes from the same SQLite allowance.
  execFileSync(py, ['-c', `
import sys
sys.path.insert(0, "server")
import pdf_learning_budget, pdf_store
with pdf_store._open_rw() as conn:
    conn.execute("BEGIN IMMEDIATE")
    pdf_learning_budget.reserve(conn)
`], { env: { ...process.env, PDF_READER_NOTES_DIR: join(root, 'notes'), PDF_READER_RUN_DIR: join(root, 'run') } });
  await page.click('.kg-more-tools > summary');
  await page.click('.kg-ai-links-settings');
  await page.locator('.kg-link-ai-dialog .kg-ai-link-budget').filter({ hasText: /3\/5/ }).waitFor();
  let failedStop;
  const dropFirstStop = route => {
    const body = route.request().postDataJSON();
    if (body.op !== 'revoke' || failedStop) return route.continue();
    failedStop = body;
    return route.abort();
  };
  await page.route('**/api/knowledge/links', dropFirstStop);
  await page.click('.kg-ai-links-off');
  await page.locator('.kg-link-ai-dialog .kg-ai-link-status')
    .filter({ hasText: /server did not confirm|未收到服务端确认/ }).waitFor();
  await page.waitForSelector('.kg-ai-on', { state: 'hidden' });
  const retriedStop = page.waitForResponse(r => r.url().endsWith('/api/knowledge/links')
    && r.request().postDataJSON().op === 'revoke');
  await page.locator('.kg-ai-links-off').filter({ hasText: /Retry stop|重试停止/ }).click();
  const stopResponse = await retriedStop;
  assert.deepEqual(stopResponse.request().postDataJSON(), failedStop);
  assert.equal((await stopResponse.json()).ok, true);
  await page.unroute('**/api/knowledge/links', dropFirstStop);
  await page.waitForSelector('.kg-link-ai-dialog', { state: 'detached' });
  await page.waitForSelector('.kg-ai-links-settings[aria-pressed=false]', { state: 'attached' });
  await page.waitForSelector('.kg-ai-on', { state: 'hidden' });

  await enable('auto');
  let dropped = 0;
  let autoRequest;
  await page.route('**/api/knowledge/links', async route => {
    const body = route.request().postDataJSON();
    if (body.op !== 'accept_auto' || dropped >= 2) return route.continue();
    // Let the real gateway and worker finish, but lose both HTTP acknowledgments.
    autoRequest = body;
    dropped++;
    const response = await route.fetch();
    assert.equal((await response.json()).ok, true);
    await route.abort();
  });
  await add('Division');
  await page.waitForSelector('.kg-ai-links-retry:enabled');
  assert.equal(dropped, 2);
  assert.equal((await read()).edges.length, 2);
  await page.click('.kg-ai-links-retry');
  await page.locator('.kg-link-ai-review .kg-ai-link-status').filter({ hasText: /Saved 1|已自动保存 1/ }).waitFor();
  assert.equal(packets.length, 2, 'recovering an automatic commit must not regenerate');
  await page.click('.kg-link-undo');
  assert.equal((await read()).edges.length, 1);
  await add('Exponentiation');
  await allowance.filter({ hasText: /1\/5/ }).waitFor();
  await page.click('.kg-more-tools > summary');
  await page.click('.kg-ai-links-settings');
  await page.locator('.kg-link-ai-dialog .kg-ai-link-budget').filter({ hasText: /1\/5/ }).waitFor();
  await page.locator('.kg-link-ai-dialog .kg-ghost-btn').click();
  const interruptBudget = route => route.request().postDataJSON().op === 'budget'
    ? route.fulfill({ json: { ok: false, error: 'Temporary budget read failure' } }) : route.continue();
  await page.route('**/api/knowledge/links', interruptBudget);
  await page.click('.kg-more-tools > summary');
  await page.click('.kg-ai-links-settings');
  await page.locator('.kg-link-ai-dialog .kg-ai-link-budget').filter({ hasText: /unavailable|暂时无法/ }).waitFor();
  await page.locator('.kg-link-ai-dialog .kg-ghost-btn').click();
  await page.unroute('**/api/knowledge/links', interruptBudget);
  await page.click('.kg-more-tools > summary');
  await page.click('.kg-ai-links-settings');
  await page.locator('.kg-link-ai-dialog .kg-ai-link-budget').filter({ hasText: /1\/5/ }).waitFor();
  await page.locator('.kg-link-ai-dialog .kg-ghost-btn').click();
  await add('Subtraction');
  await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => { clearInterval(poll); reject(new Error('Expected deferred model answer')); }, 8000);
    const poll = setInterval(() => {
      if (staleResponse) { clearTimeout(timeout); clearInterval(poll); resolve(); }
    }, 50);
  });
  const providerClosed = once(staleResponse, 'close', { signal: AbortSignal.timeout(8000) });
  const revoked = page.waitForResponse(r => r.url().endsWith('/api/knowledge/links') && r.request().postDataJSON().op === 'revoke');
  await page.click('.kg-close');
  assert.equal((await (await revoked).json()).ok, true);
  await providerClosed;
  assert.equal((await post('/api/knowledge/links', autoRequest)).ok, false, 'revocation must block receipt recovery');
  const final = await read();
  assert.equal(final.edges.length, 1);
  assert.ok(final.nodes.some(n => n.name === 'Subtraction'), 'no lost manual card');
  assert.ok(final.nodes.every(n => n.stage === 0), 'connections must not change any learning state');
  assert.equal(packets.length, 4);
  assert.ok(packets.every(p => p.candidates.length <= 8 && p.excerpts.every(e => e.page === 1)));
  assert.doesNotMatch(JSON.stringify(packets), /Private synthetic summary|THIS PAGE WAS NOT APPROVED/);
  assert.deepEqual(errors, []);
  console.log('Knowledge connection browser acceptance passed');
} finally {
  await browser?.close();
  provider.closeAllConnections();
  provider.close();
  if (reader && reader.exitCode === null) {
    const stopped = once(reader, 'exit');
    reader.kill();
    await stopped;
  }
  rmSync(root, { recursive: true, force: true });
}
