// Real loopback gateway, reader and MCP tool. The configured provider must never receive a request.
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
const env = { ...process.env, PDF_READER_PYTHON: py, PDF_READER_NOTES_DIR: join(root, 'notes'),
  PDF_READER_RUN_DIR: join(root, 'run'), PDF_READER_HOST: 'claude-desktop' };
let reader, browser;
const packets = [];
const provider = createServer((req, res) => {
  packets.push(req.url);
  res.writeHead(422).end();
});
try {
  execFileSync(py, ['-c', `
import pymupdf, sys
pdf = pymupdf.open()
page = pdf.new_page()
page.insert_text((50, 75), "Matrix multiplication differs from Addition.")
pdf.new_page().insert_text((50, 75), "THIS PAGE WAS NOT APPROVED.")
pdf.save(sys.argv[1])
`, pdf]);
  provider.listen(0, '127.0.0.1');
  await once(provider, 'listening');
  reader = spawn(process.execPath, ['sidecars/reader/main.mjs', '--standalone'], {
    env: { ...env, PDF_READER_AI_PROVIDER: 'openai', OPENAI_API_KEY: 'local-fixture',
      OPENAI_BASE_URL: 'http://127.0.0.1:' + provider.address().port },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  const [chunk] = await once(reader.stdout, 'data', { signal: AbortSignal.timeout(10_000) });
  const url = String(chunk).match(/http:\/\/127\.0\.0\.1:\d+/)[0];
  browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1240, height: 800 }, reducedMotion: 'reduce' });
  page.setDefaultTimeout(10_000);
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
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
  const response = await post('/api/book-index', { op: 'advance', token: start.job.token, next_page: 1 });
  assert.equal(response.indexed, 2);
  for (const path of ['/api/ai/knowledge-links', '/api/ai/knowledge-mastery', '/api/ai/graph']) {
    assert.equal((await post(path, {})).ok, false, 'retired inference route: ' + path);
  }
  assert.equal((await post('/api/graph/run', { op: 'start', mode: 'direct', index_token: start.job.token })).ok, false);
  assert.equal((await post('/api/knowledge/links', { op: 'arm', mode: 'auto' })).ok, false);
  const add = (name, revision) => post('/api/knowledge', { op: 'add', revision, name, page: 1,
    summary: 'PRIVATE SYNTHETIC SUMMARY', origin: 'concept', link_grant: 'retired-grant' });
  const a = await add('Addition', 0);
  const b = await add('Matrix multiplication', 1);
  assert.ok(a.ok && b.ok && !a.link_ai_request && !b.link_ai_request);
  await page.evaluate(() => {
    window.agentCalls = [];
    window.sidecar = { ...window.sidecar, conversationId: 'reviewed-target',
      agent: { sendMessage: async (text, id) => window.agentCalls.push({ text, id }) } };
  });
  await page.click('#btn-knowledge');
  await page.waitForSelector('.kg-node');
  const preview = async () => {
    await page.selectOption('.kg-link-ai-dialog [name=node]', b.selected);
    await page.click('.kg-ai-links-preview');
    await page.waitForSelector('.kg-ai-links-send');
    assert.match(await page.innerText('.kg-ai-link-budget'), /reviewed-target/);
    const evidence = await page.locator('.kg-link-ai-evidence').textContent();
    assert.match(evidence, /differs from Addition/);
    assert.doesNotMatch(evidence, /PRIVATE SYNTHETIC SUMMARY|THIS PAGE WAS NOT APPROVED/);
  };
  const open = async () => {
    await page.click('.kg-ai-tools > summary');
    await page.click('.kg-ai-links-settings');
    await preview();
  };
  const chatCalls = () => page.evaluate(() => window.agentCalls);
  await open();
  assert.deepEqual(await chatCalls(), []);
  assert.match(await page.innerText('.kg-ai-link-budget'), /5\/5/);
  // Failure after a local reservation must force a fresh allowance preview.
  const dropStart = async route => {
    if (route.request().postDataJSON().op !== 'start') return route.continue();
    assert.ok((await (await route.fetch()).json()).token);
    await route.abort();
  };
  await page.route('**/api/knowledge/links', dropStart);
  await page.click('.kg-ai-links-send');
  await page.waitForSelector('.kg-ai-links-preview');
  assert.equal(await page.locator('.kg-ai-link-budget').count(), 0);
  await page.unroute('**/api/knowledge/links', dropStart);
  await preview();
  assert.match(await page.innerText('.kg-ai-link-budget'), /4\/5/);
  // A changed host while minting a token must not receive a handoff. The old
  // capability is explicitly revoked rather than silently retargeted or copied.
  const switched = async route => {
    if (route.request().postDataJSON().op !== 'start') return route.continue();
    const res = await route.fetch();
    await page.evaluate(() => { window.sidecar.conversationId = 'another-target'; });
    await route.fulfill({ response: res });
  };
  await page.route('**/api/knowledge/links', switched);
  const revoked = page.waitForResponse(r => r.url().endsWith('/api/knowledge/links')
    && r.request().postDataJSON().op === 'revoke');
  await page.click('.kg-ai-links-send');
  assert.equal((await (await revoked).json()).ok, true);
  assert.deepEqual(await chatCalls(), []);
  await page.unroute('**/api/knowledge/links', switched);
  await page.evaluate(() => { window.sidecar.conversationId = 'reviewed-target'; });
  await preview();
  assert.match(await page.innerText('.kg-ai-link-budget'), /3\/5/);
  await page.click('.kg-ai-links-send');
  await page.waitForSelector('.kg-ai-links-refresh');
  const [handoff] = await chatCalls();
  assert.equal(handoff.id, 'reviewed-target');
  assert.doesNotMatch(handoff.text, /Matrix multiplication|PRIVATE SYNTHETIC SUMMARY|THIS PAGE WAS NOT APPROVED/);
  const token = handoff.text.match(/ka_[0-9a-f]{64}/)[0];
  execFileSync(py, ['-c', `
import sys
sys.path.insert(0, 'server')
from mcp_server import pdf_graph_batch
token = sys.stdin.read()
task = pdf_graph_batch(token)
assert task['phase'] == 'links' and len(task['candidates']) == 1
assert 'PRIVATE SYNTHETIC SUMMARY' not in str(task) and 'THIS PAGE WAS NOT APPROVED' not in str(task)
candidate = task['candidates'][0]
edge = dict(candidate=candidate['id'], excerpt=candidate['evidence'][0], direction='symmetric', relation='contrasts',
            quote='Matrix multiplication differs from Addition.', reason='The comparison is explicit.')
assert pdf_graph_batch(token, 0, {'edges': [edge]})['phase'] == 'done'
`], { input: token, env });
  await page.waitForSelector('.kg-ai-link-suggestion');
  assert.match(await page.innerText('.kg-ai-link-suggestion'), /Matrix multiplication differs from Addition\./);
  assert.equal((await read()).edges.length, 0);
  assert.equal(await page.isDisabled('.kg-ai-links-accept'), true);
  await page.check('.kg-ai-link-suggestion input');
  // A validated rollback is different from a disconnected response: here the
  // gateway explicitly refuses an outdated checkbox choice and changes nothing.
  const rejectChoice = async route => {
    const body = route.request().postDataJSON();
    if (body.op !== 'accept') return route.continue();
    const response = await route.fetch({ postData: JSON.stringify({ ...body, ids: ['outdated-choice'] }) });
    assert.equal((await response.json()).transaction_rejected, true);
    await route.fulfill({ response });
  };
  await page.route('**/api/knowledge/links', rejectChoice);
  await page.click('.kg-ai-links-accept');
  await page.locator('.kg-ai-link-status').filter({ hasText: 'Unknown connection suggestion' }).waitFor();
  assert.equal(await page.locator('.kg-ai-link-suggestion input').isEnabled(), true);
  await page.locator('.kg-ai-link-suggestion input').uncheck();
  assert.equal(await page.isDisabled('.kg-ai-links-accept'), true);
  assert.equal((await read()).edges.length, 0);
  await page.unroute('**/api/knowledge/links', rejectChoice);
  await page.locator('.kg-ai-link-suggestion input').check();
  let lost;
  await page.route('**/api/knowledge/links', async route => {
    const body = route.request().postDataJSON();
    if (body.op !== 'accept') return route.continue();
    if (lost) {
      assert.deepEqual(body, lost);
      return route.continue();
    }
    lost = body;
    assert.equal((await (await route.fetch()).json()).ok, true);
    await route.abort();
  });
  await page.click('.kg-ai-links-accept');
  await page.locator('.kg-ai-links-accept').filter({ hasText: /Retry|重试/ }).click();
  await page.waitForSelector('.kg-link-ai-dialog', { state: 'detached' });
  await page.waitForSelector('.kg-edge-contrasts');
  assert.equal((await read()).edges.length, 1);
  assert.equal((await chatCalls()).length, 1);
  await page.click('.kg-link-undo');
  await page.waitForSelector('.kg-edge-contrasts', { state: 'detached' });
  const final = await read();
  assert.deepEqual(final.edges, []);
  assert.ok(final.nodes.every(n => n.stage === 0));
  assert.deepEqual(packets, []);
  assert.deepEqual(errors, []);
  console.log('Agent-only connection browser acceptance passed');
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
