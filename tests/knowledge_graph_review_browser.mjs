// Real reader/worker/MCP review under a concurrent card replacement and a held save.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const { chromium } = createRequire(import.meta.url)('playwright');
const root = mkdtempSync(join(tmpdir(), 'reader-graph-review-'));
const pdf = join(root, 'fixture.pdf');
const python = process.env.PDF_READER_PYTHON || 'python3';
const env = { ...process.env, PDF_READER_PYTHON: python,
  PDF_READER_NOTES_DIR: join(root, 'notes'), PDF_READER_RUN_DIR: join(root, 'run') };
let browser, gateway;
try {
  execFileSync(python, ['-c', `
import pymupdf, sys
with pymupdf.open() as pdf:
    pdf.new_page().insert_text((50, 75), "Strasse requires Addition. Alpha is defined as one.")
    pdf.save(sys.argv[1])
`, pdf]);
  gateway = spawn(process.execPath, ['sidecars/reader/main.mjs', '--standalone'], {
    env, stdio: ['ignore', 'pipe', 'inherit'],
  });
  const [output] = await once(gateway.stdout, 'data', { signal: AbortSignal.timeout(10000) });
  const url = String(output).match(/http:\/\/127\.0\.0\.1:\d+/)[0];
  browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1180, height: 850 }, reducedMotion: 'reduce' });
  page.setDefaultTimeout(8000);
  const errors = [];
  page.on('pageerror', err => errors.push(err.message));
  await page.goto(url + '/?file=' + encodeURIComponent(pdf));
  await page.waitForFunction(() => window.__pdfReaderBridge?.itemsReady);
  const doc = await page.evaluate(() => window.__pdfReaderBridge.doc);
  const post = (path, fields) => page.evaluate(async ({ path, fields }) => {
    const response = await window.sidecar.fetch(path, { method: 'POST', body: JSON.stringify(fields) });
    const json = await response.json();
    if (json.ok === false) throw new Error(json.error);
    return json;
  }, { path, fields: { doc: doc.id, fp: doc.fp, ...fields } });
  const graph = (op, fields) => post('/api/knowledge', { op, ...fields });
  const add = (revision, name) => graph('add', { revision, name, page: 1 });
  await add(0, 'Straße');
  const original = await add(1, 'Strasse');
  await add(2, 'Addition');

  const started = await post('/api/book-index', { op: 'start', first: 1, last: 1 });
  const index = await post('/api/book-index', { op: 'advance', token: started.job.token, next_page: 1 });
  const task = await post('/api/graph/run', { op: 'start', mode: 'host', index_token: index.job.token,
    index_scope: index.index_scope });
  execFileSync(python, ['-c', `
import sys
sys.path.insert(0, 'server')
from mcp_server import pdf_graph_batch
result = pdf_graph_batch(sys.stdin.read(), 0, {"nodes": [], "edges": [{
    "source": "Strasse", "target": "Addition", "page": 1, "quote": "Strasse requires Addition",
    "reason": "A relationship", "relation": "requires", "weight": 2}]})
assert result["phase"] == "done" and not result["rejected"], result
`], { env, input: task.token });

  await page.click('#btn-knowledge');
  await page.click('.kg-init-btn');
  const save = page.locator('.kg-accept-graph');
  const candidate = page.locator('.kg-quick-add');
  await save.waitFor();
  await candidate.waitFor();
  assert.match(await page.innerText('.kg-ai-preview'), /Strasse → Addition/);

  // Intercept the first read/write after clicking Save. The pending operation
  // must be a revision-bound write, not a read that lets the reader open a draft.
  let release, request, held = false;
  const gate = new Promise(resolve => { release = resolve; });
  const received = new Promise(resolve => { request = resolve; });
  const stall = async route => {
    const payload = route.request().postDataJSON();
    if (!held && ['read', 'accept_graph'].includes(payload.op)) {
      held = true;
      request(payload);
      await gate;
    }
    await route.continue();
  };
  await page.route('**/api/knowledge', stall);
  let replacement;
  const stale = page.waitForResponse(r => r.url().endsWith('/api/knowledge')
    && r.request().postDataJSON().op === 'accept_graph');
  // Let cleanup proceed if an older build fails the assertion before sending.
  stale.catch(() => {});
  try {
    await save.click();
    const payload = await Promise.race([received, new Promise((_, reject) =>
      setTimeout(() => reject(new Error('Graph save request did not arrive')), 5000).unref())]);
    assert.equal(payload.op, 'accept_graph');
    assert.equal(payload.revision, 3);
    assert.equal(await candidate.evaluate(el => Boolean(el.closest('[inert]'))), true);
    assert.equal(await page.locator('.kg-editor[open]').count(), 0);
    // Another reader replaces a card with a different card of the same name.
    await graph('remove', { revision: 3, id: original.selected });
    replacement = await add(4, 'Strasse');
  } finally {
    release();
  }
  const rejected = await (await stale).json();
  await page.unroute('**/api/knowledge', stall);
  assert.match(rejected.error, /Graph changed in another window/);
  assert.deepEqual((await graph('read')).edges, []);
  await save.waitFor(); // failed save must not discard the proposal
  const staged = await post('/api/graph/run', { op: 'status' });
  assert.equal(staged.phase, 'done');

  await page.click('.kg-init-btn');
  await save.waitFor();
  assert.match(await page.innerText('.kg-ai-preview'), /Strasse → Addition/);
  const accepted = page.waitForResponse(r => r.url().endsWith('/api/knowledge')
    && r.request().postDataJSON().op === 'accept_graph');
  await save.click();
  const saved = await (await accepted).json();
  assert.equal(saved.ok, true, JSON.stringify(saved));
  assert.equal(saved.edges.length, 1);
  assert.equal(saved.edges[0].source, replacement.selected);
  assert.notEqual(saved.edges[0].source, original.selected);
  await page.click('.kg-init-btn');
  await candidate.waitFor();
  const before = await page.evaluate(() => typeof window.stop);
  const after = await page.evaluate(() => new Promise(resolve => {
    const panel = document.querySelector('.kg-ai');
    panel.addEventListener('toggle', () => resolve(typeof window.stop), { once: true });
    panel.querySelector('summary').click();
  }));
  assert.equal(before, 'function');
  assert.equal(after, 'function', 'Collapsing the preview must not replace window.stop');

  await page.click('.kg-skip');
  await page.click('.kg-local-candidates .kg-other > summary');
  await page.click('.kg-other .kg-hit');
  assert.equal(await page.locator('.kg-editor[open]').count(), 0, 'A skipped candidate must be restored before editing');
  await page.click('.kg-restore');
  await candidate.click();
  await page.locator('.kg-editor[open] [name=name]').waitFor();
  assert.equal(await page.inputValue('.kg-editor [name=name]'), 'Alpha');
  assert.deepEqual(errors, []);
  console.log('Graph review, panel collapse and candidate restoration passed');
} finally {
  await browser?.close();
  if (gateway && gateway.exitCode === null) {
    const stopped = once(gateway, 'exit');
    gateway.kill();
    await stopped;
  }
  rmSync(root, { recursive: true, force: true });
}
