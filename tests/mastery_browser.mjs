// End-to-end Agent handoff and review with a synthetic PDF and a provider trap.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const { chromium } = createRequire(import.meta.url)('playwright');
const root = mkdtempSync(join(tmpdir(), 'pdf-reader-mastery-browser-'));
const pdf = join(root, 'fixture.pdf');
const source = 'Gradient descent follows the negative gradient; use a suitable step size.';
const answer = 'Move against the slope to lower the objective. Use a small enough step to avoid overshooting.';
const py = process.env.PDF_READER_PYTHON || 'python3';
const requests = [];
const provider = createServer((req, res) => {
  requests.push(req.url);
  res.writeHead(422).end();
});
let gateway, browser;
try {
  execFileSync(py, ['-c', [
    'import pymupdf, sys',
    'd = pymupdf.open()',
    'p = d.new_page()',
    'p.insert_text((72, 72), sys.argv[2])',
    'd.save(sys.argv[1])',
  ].join('\n'), pdf, source]);
  provider.listen(0, '127.0.0.1');
  await once(provider, 'listening');
  const base = 'http://127.0.0.1:' + provider.address().port + '/mastery-test/v1';
  gateway = spawn(process.execPath, ['sidecars/reader/main.mjs', '--standalone'], {
    env: { ...process.env, PDF_READER_NOTES_DIR: join(root, 'notes'), PDF_READER_RUN_DIR: join(root, 'run'),
      PDF_READER_PYTHON: py, PDF_READER_AI_PROVIDER: 'openai', OPENAI_BASE_URL: base,
      OPENAI_API_KEY: 'fixture-key', PDF_READER_AI_MODEL: 'mastery-fixture' },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  const [output] = await once(gateway.stdout, 'data', { signal: AbortSignal.timeout(10000) });
  const url = String(output).match(/http:\/\/127\.0\.0\.1:\d+/)[0];
  browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1180, height: 850 },
    permissions: ['clipboard-read', 'clipboard-write'] });
  page.setDefaultTimeout(8000);
  const errors = [];
  page.on('pageerror', err => errors.push(err.message));
  await page.goto(url + '/?file=' + encodeURIComponent(pdf));
  await page.waitForFunction(() => window.__pdfReaderBridge?.itemsReady);
  const { doc, node } = await page.evaluate(async source => {
    const doc = window.__pdfReaderBridge.doc;
    const post = async (path, data) => {
      const body = await window.sidecar.fetch(path, { method: 'POST', body: JSON.stringify(data) }).then(r => r.json());
      if (body.ok === false) throw new Error(body.error);
      return body;
    };
    const params = { doc: doc.id, fp: doc.fp };
    const job = await post('/api/book-index', { ...params, op: 'start', first: 1, last: 1 });
    await post('/api/book-index', { ...params, op: 'advance', token: job.job.token, next_page: 1 });
    const added = await post('/api/knowledge', { ...params, op: 'add', revision: 0, page: 1,
      name: 'Gradient descent', origin: 'method', quote: source });
    return { doc: params, node: added.selected };
  }, source);
  await page.evaluate(async () => {
    await navigator.clipboard.writeText('previous clipboard content');
    window.readTestClipboard = navigator.clipboard.readText.bind(navigator.clipboard);
    window.copied = [];
    window.denyClipboard = false;
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: async text => {
      if (window.denyClipboard) throw new Error('Clipboard API unavailable');
      window.copied.push(text);
    } } });
  });
  await page.click('#btn-knowledge');
  await page.locator('.kg-node').filter({ hasText: 'Gradient descent' }).click();
  assert.equal(requests.length, 0, 'opening a card never triggers mastery requests');
  await page.click('.kg-card-more > summary');
  await page.click('.kg-card-mastery');
  await page.locator('.kg-mastery[open]').waitFor();
  const enabled = page.locator('.kg-mastery-enabled');
  await enabled.waitFor();
  assert.equal(await enabled.isChecked(), false);
  assert.equal(requests.length, 0);
  await enabled.check();
  await page.locator('.kg-mastery-destination').waitFor();
  assert.match(await page.locator('.kg-mastery-destination').innerText(), /15/);
  assert.match(await page.locator('.kg-mastery-source').innerText(), /negative gradient/);
  assert.equal(await page.locator('.kg-mastery-auto,.kg-mastery-submit').count(), 0);
  await page.fill('.kg-mastery-answer', answer);
  assert.equal(await page.locator('.kg-mastery-copy').isDisabled(), true);
  // Losing the reply after local authorization must not cause an automatic
  // send or a second submission. A delayed reply must not outlive opt-out.
  for (const [fault, remaining] of [['lost', 4], ['opt-out', 3]]) {
    const intervene = async route => {
      if (route.request().postDataJSON().op !== 'handoff') return route.continue();
      const granted = await route.fetch();
      assert.ok((await granted.json()).token);
      if (fault === 'lost') return route.abort();
      await page.evaluate(async ({ doc, node }) => {
        for (const enabled of [false, true]) {
          const res = await window.sidecar.fetch('/api/knowledge/mastery', { method: 'POST',
            body: JSON.stringify({ ...doc, node_id: node, op: 'settings', enabled }) });
          if (!(await res.json()).ok) throw new Error('Unable to change self-check settings');
        }
      }, { doc, node });
      await route.fulfill({ response: granted });
    };
    await page.route('**/api/knowledge/mastery', intervene);
    await page.locator('.kg-mastery-own').check();
    await page.click('.kg-mastery-copy');
    await page.locator('.kg-mastery-budget').filter({ hasText: remaining + '/5' }).waitFor();
    await page.waitForSelector('.kg-mastery-error');
    assert.equal(await page.locator('.kg-mastery-own').isChecked(), false);
    assert.equal(await page.evaluate(() => window.copied.length), 0);
    await page.unroute('**/api/knowledge/mastery', intervene);
  }
  // The final read can also be stale in transit. A second reader revokes the
  // request after the server produced its pending snapshot, before delivery.
  const lateOptOut = async route => {
    const body = route.request().postDataJSON();
    if (body.op !== 'read' || !body.attempt) return route.continue();
    const pending = await route.fetch();
    assert.equal((await pending.json()).assessment.status, 'pending');
    await page.evaluate(async ({ doc, node }) => {
      for (const enabled of [false, true]) {
        const response = await window.sidecar.fetch('/api/knowledge/mastery', { method: 'POST',
          body: JSON.stringify({ ...doc, node_id: node, op: 'settings', enabled }) });
        if (!(await response.json()).ok) throw new Error('Unable to revoke a pending authorization');
      }
    }, { doc, node });
    await route.fulfill({ response: pending });
  };
  await page.route('**/api/knowledge/mastery', lateOptOut);
  await page.locator('.kg-mastery-own').check();
  await page.click('.kg-mastery-copy');
  await page.waitForSelector('.kg-mastery-check');
  await page.unroute('**/api/knowledge/mastery', lateOptOut);
  const [revokedHandoff] = await page.evaluate(() => window.copied.splice(0));
  assert.ok(!revokedHandoff.includes(answer));
  const env = { ...process.env, PDF_READER_NOTES_DIR: join(root, 'notes'), PDF_READER_RUN_DIR: join(root, 'run') };
  execFileSync(py, ['-c', `
import sys
sys.path.insert(0, 'server')
from mcp_server import pdf_graph_batch
from pdf_db import PdfError
try:
    pdf_graph_batch(sys.stdin.read())
except PdfError:
    pass
else:
    raise AssertionError("A revoked token disclosed a learner answer")
`], { input: revokedHandoff.match(/ka_[0-9a-f]{64}/)[0], env });
  // A normal poll will refresh the stale response and allow another check.
  await page.evaluate(() => { window.denyClipboard = true; });
  await page.fill('.kg-mastery-answer', answer);
  await page.locator('.kg-mastery-own').check();
  await page.click('.kg-mastery-copy');
  await page.waitForSelector('.kg-mastery-check');
  await page.locator('#prompt-copy[open]').waitFor();
  const prompt = await page.locator('#prompt-copy-text').inputValue();
  assert.equal(await page.evaluate(async () => window.readTestClipboard()), 'previous clipboard content');
  assert.ok(!prompt.includes(answer), 'The manually copyable prompt holds only a bounded capability');
  await page.click('#prompt-copy-close');
  assert.ok(!prompt.includes(root) && !prompt.includes(source));
  assert.match(await page.innerText('.kg-mastery-budget'), /1\/5/);
  const token = prompt.match(/ka_[0-9a-f]{64}/)[0];
  execFileSync(py, ['-c', `
import json, sys
sys.path.insert(0, 'server')
from mcp_server import pdf_graph_batch
payload = json.load(sys.stdin)
token = payload["token"]
task = pdf_graph_batch(token)
assert task["phase"] == "mastery"
assert task["sources"] == [dict(id="source_1", page=1, text=payload["source"])]
assert task["answer"] == payload["answer"]
result = dict(core=dict(status="covered", source_id="source_1", source_quote="follows the negative gradient",
              answer_quote="Move against the slope"),
    application=dict(status="covered", source_id="source_1", source_quote="use a suitable step size",
                     answer_quote="Use a small enough step"))
assert pdf_graph_batch(token, 0, result)["phase"] == "done"
`], { input: JSON.stringify({ token, answer, source }), env });
  await page.waitForSelector('.kg-mastery-apply');
  const stage = () => page.evaluate(async ({ doc, node }) => {
    const graph = await window.sidecar.fetch('/api/knowledge', { method: 'POST',
      body: JSON.stringify({ ...doc, op: 'read' }) }).then(r => r.json());
    return graph.nodes.find(n => n.id === node).stage;
  }, { doc, node });
  assert.equal(await stage(), 0, 'Agent staging never changes progress');
  await page.click('.kg-mastery-apply');
  await page.locator('.kg-mastery-practice-only').waitFor();
  assert.equal(await stage(), 1);
  assert.match(await page.locator('.kg-mastery-practice-only').innerText(), /UTC/);
  await page.fill('.kg-mastery-answer', answer);
  await page.locator('.kg-mastery-own').check();
  assert.equal(await page.locator('.kg-mastery-copy').isDisabled(), true);
  await page.locator('.kg-mastery-practice').check();
  assert.equal(await page.locator('.kg-mastery-copy').isDisabled(), false);
  await page.click('.kg-mastery-undo');
  await page.waitForSelector('.kg-mastery-practice-only', { state: 'detached' });
  assert.equal(await stage(), 0);
  await page.locator('.kg-mastery-enabled:enabled').uncheck();
  await page.waitForSelector('.kg-mastery-copy', { state: 'detached' });
  assert.equal(await page.evaluate(() => window.copied.length), 0);
  assert.equal(requests.length, 0);
  assert.deepEqual(errors, []);
  console.log('Standalone mastery acceptance passed');
} finally {
  provider.close();
  provider.closeAllConnections();
  await browser?.close();
  if (gateway && gateway.exitCode === null && gateway.signalCode === null) {
    const exited = once(gateway, 'exit', { signal: AbortSignal.timeout(5000) });
    gateway.kill();
    await exited;
  }
  rmSync(root, { recursive: true, force: true });
}
