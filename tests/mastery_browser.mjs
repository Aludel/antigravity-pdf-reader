// End-to-end mastery acceptance with a synthetic PDF and loopback provider.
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
const provider = createServer(async (req, res) => {
  let raw = '';
  for await (const b of req) raw += b;
  const received = JSON.parse(raw);
  requests.push({ path: req.url, ...received });
  const result = {
    core: { status: 'covered', source_id: 'source_1', source_quote: 'follows the negative gradient',
      answer_quote: 'Move against the slope' },
    application: { status: 'covered', source_id: 'source_1', source_quote: 'use a suitable step size',
      answer_quote: 'Use a small enough step' },
  };
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(result) } }] }));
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
  const page = await browser.newPage({ viewport: { width: 1180, height: 850 } });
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
  assert.match(await page.locator('.kg-mastery-destination').innerText(), /mastery-test\/v1\/chat\/completions/);
  assert.match(await page.locator('.kg-mastery-source').innerText(), /negative gradient/);
  assert.equal(await page.locator('.kg-mastery-auto').isChecked(), false);
  assert.equal(requests.length, 0);
  await page.fill('.kg-mastery-answer', answer);
  assert.equal(await page.locator('.kg-mastery-submit').isDisabled(), true);
  const declined = await page.evaluate(async ({ doc, node }) => {
    const body = { ...doc, node_id: node, endpoint_id: 'unreviewed', answer: 'Synthetic only' };
    return window.sidecar.fetch('/api/ai/knowledge-mastery', { method: 'POST', body: JSON.stringify(body) })
      .then(r => r.json());
  }, { doc, node });
  assert.equal(declined.ok, false);
  assert.equal(requests.length, 0);
  await page.locator('.kg-mastery-own').check();
  await page.click('.kg-mastery-submit');
  await page.locator('.kg-mastery-apply').waitFor();
  assert.equal(requests.length, 1);
  assert.equal(requests[0].path, '/mastery-test/v1/chat/completions');
  const prompt = requests[0].messages[0].content[0].text;
  assert.match(prompt, /^PDF_MASTERY:/);
  const packet = JSON.parse(prompt.split('\n').at(-1));
  assert.deepEqual(Object.keys(packet).sort(), ['answer', 'mode', 'question', 'sources']);
  assert.equal(packet.answer, answer);
  assert.deepEqual(packet.sources, [{ id: 'source_1', page: 1, text: source }]);
  assert.ok(!prompt.includes(root));
  assert.match(await page.locator('.kg-stage-meta').innerText(), /Unstudied|未学/);
  await page.click('.kg-mastery-apply');
  await page.waitForFunction(() => /Learned|已学/.test(document.querySelector('.kg-stage-meta').textContent));
  await page.locator('.kg-mastery-practice-only').waitFor();
  assert.match(await page.locator('.kg-mastery-practice-only').innerText(), /UTC/);
  await page.fill('.kg-mastery-answer', answer);
  await page.locator('.kg-mastery-own').check();
  assert.equal(await page.locator('.kg-mastery-submit').isDisabled(), true);
  await page.locator('.kg-mastery-practice').check();
  assert.equal(await page.locator('.kg-mastery-submit').isDisabled(), false);
  assert.equal(requests.length, 1);
  await page.locator('.kg-mastery-undo').waitFor();
  await page.click('.kg-mastery-undo');
  await page.waitForFunction(() => /Unstudied|未学/.test(document.querySelector('.kg-stage-meta').textContent));
  await page.locator('.kg-mastery-auto').check();
  await page.locator('.kg-mastery-answer').fill(answer + ' The step length sets how far we move.');
  await page.locator('.kg-mastery-own').check();
  await page.click('.kg-mastery-submit');
  await page.waitForFunction(() => /Learned|已学/.test(document.querySelector('.kg-stage-meta').textContent));
  assert.equal(requests.length, 2);
  await page.locator('.kg-mastery-enabled').uncheck();
  await page.waitForFunction(() => !document.querySelector('.kg-mastery-submit'));
  assert.equal(requests.length, 2);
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
