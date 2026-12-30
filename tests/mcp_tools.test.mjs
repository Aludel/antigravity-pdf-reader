/**
 * Node.js test suite (`npm test` / `node --test`) for `@aludel/pdf-reader` v2.
 *
 * Verifies:
 *   1. All 19 MCP tools and their explicit 4-hint annotations across
 *      `server/mcp_server.py` and `manifest.json`.
 *   2. Version sync, packaging metadata (`pyproject.toml`, `server.json`, `README.md`),
 *      and `skills/pdf-reader/SKILL.md` == `.agents/skills/pdf-reader/SKILL.md`.
 *   3. Removal of legacy `store.mjs`, `transcript.mjs`, `#composer`, and `#ask-fab`,
 *      plus `node --check` syntax checks on `sidecars/reader/main.mjs` and `app.js`.
 *   4. Standalone HTTP reader startup self-test (`sidecars/reader/main.mjs --standalone --self-test`).
 *   5. End-to-end roundtrip: `main.mjs` standalone HTTP + `pdf_store.py --stdio-worker`
 *      <-> Python `mcp_server.py` (open, page offset, highlight, area note + PNG capture).
 *   6. DeepSeek Harness (`dsh`) Cordis plugin entry (`integrations/deepseek-harness/index.mjs`).
 *   7. Python `unittest` suite (`tests/test_mcp_server.py`) when Python + dependencies are installed.
 */

import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { MAX_PNG_BYTES, PdfUploads, requestBodyLimit } from '../sidecars/reader/transfers.mjs';
import { StoreWorker } from '../sidecars/reader/store-worker.mjs';
import { createReaderPoll } from '../sidecars/reader/reader-poll.mjs';
import { createReaderState } from '../sidecars/reader/reader-state.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..');

const EXPECTED_TOOLS = [
  'pdf_current',
  'pdf_open',
  'pdf_navigate',
  'pdf_set_page_offset',
  'pdf_read',
  'pdf_search',
  'pdf_outline',
  'pdf_page_image',
  'pdf_crop_image',
  'pdf_ocr',
  'pdf_notes',
  'pdf_add_note',
  'pdf_edit_note',
  'pdf_export_notes',
  'pdf_graph_batch',
  'pdf_knowledge_read',
  'pdf_memory_read',
  'pdf_memory_write',
  'pdf_chat_reply',
];

const REQUIRED_HINTS = [
  'readOnlyHint',
  'destructiveHint',
  'idempotentHint',
  'openWorldHint',
];

// Minimal valid 1x1 transparent PNG (67 bytes)
const TINY_PNG_B64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

test('only capture routes allow a full base64 PNG plus its JSON envelope', () => {
  const MiB = 1024 * 1024;
  for (const path of ['/api/state', '/api/annot/upsert', '/api/tray/add']) {
    assert.ok(requestBodyLimit(path) >= Math.ceil(MAX_PNG_BYTES / 3) * 4 + 1024);
    assert.ok(requestBodyLimit(path) < 35 * MiB);
  }
  assert.equal(requestBodyLimit('/api/upload'), 4 * MiB);
  assert.equal(requestBodyLimit('/api/library'), 20 * MiB);
});

test('overlapping final retries and lost acknowledgements commit the same PDF once', async t => {
  const runDir = mkdtempSync(join(tmpdir(), 'pdf-reader-replay-'));
  t.after(() => rmSync(runDir, { recursive: true, force: true }));
  const save = t.mock.fn(async () => ({ ok: true, doc: { id: 'imported' } }));
  const uploads = new PdfUploads(runDir, save);
  const request = { uploadId: 'b'.repeat(48), offset: 0, final: true,
    data: Buffer.from('%PDF-synthetic').toString('base64') };
  const first = uploads.receive(request);
  const retry = uploads.receive(request);
  assert.deepEqual(await first, await retry);
  assert.deepEqual(await uploads.receive(request), await first);
  assert.equal(save.mock.callCount(), 1);
  await assert.rejects(uploads.receive({ ...request, data: Buffer.from('%PDF-other').toString('base64') }));
  assert.deepEqual(readdirSync(runDir), []);
});

async function checkCaptureEnvelopes(url, headers, { id: doc, fp }, notesDir, runDir) {
  const MiB = 1024 * 1024;
  const { gateway_protocol: protocol } = await (await fetch(url + '/healthz')).json();
  // Keep saved PNGs at the store's 12 MiB limit. Legal whitespace in the
  // envelope pushes those requests over the old blanket 20 MiB HTTP cap.
  for (const path of ['/api/state', '/api/annot/upsert', '/api/tray/add']) {
    const png = Buffer.alloc(path === '/api/state' ? MAX_PNG_BYTES : 12 * MiB);
    Buffer.from(TINY_PNG_B64, 'base64').copy(png);
    const image = 'data:image/png;base64,' + png.toString('base64');
    const area = { kind: 'area', page: 1, image_data_url: image };
    const payload = path === '/api/state' ? { doc, active_context: area }
      : path === '/api/annot/upsert' ? { doc, fp, item: area } : { doc, fp, ...area };
    const res = await fetch(url + path, {
      method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify(payload).padEnd(20 * MiB + 1),
    });
    assert.equal(res.status, 200, path);
    const out = await res.json();
    assert.ok(out.ok, out.error);
    const saved = path === '/api/state' ? join(runDir, `context_capture-v${protocol}.png`)
      : join(notesDir, out.item.image || out.item.image_rel);
    assert.ok(readFileSync(saved).equals(png), path);
  }
}

async function checkUploadLifecycle(port, headers, pdfPath, runDir) {
  const bytes = readFileSync(pdfPath);
  const send = async data => JSON.parse((await httpRequest(port, '/api/upload', headers, data)).body);
  const partials = () => readdirSync(runDir).filter(name => name.startsWith('upload_'));
  const first = { name: 'import.pdf', offset: 0, data: bytes.subarray(0, 64).toString('base64') };
  const part = await send(first);
  assert.equal(part.offset, 64);
  assert.deepEqual(await send(first), part);
  const middle = { uploadId: part.uploadId, offset: 64, data: bytes.subarray(64, 128).toString('base64') };
  assert.equal((await send({ ...middle, offset: 63 })).ok, false);
  const next = await send(middle);
  assert.equal(next.offset, 128);
  assert.deepEqual(await send(middle), next);
  assert.equal((await send({ ...middle, data: first.data })).ok, false);
  const tail = { uploadId: part.uploadId, offset: 128, final: true, data: bytes.subarray(128).toString('base64') };
  const imported = await send(tail);
  assert.ok(imported.ok, imported.error);
  assert.deepEqual(await send(tail), imported);
  assert.deepEqual(readFileSync(imported.savedAs), bytes);
  assert.deepEqual(partials(), []);

  const uploadId = 'a'.repeat(48);
  const start = { ...first, uploadId };
  assert.ok((await send(start)).ok);
  assert.equal((await send({ ...first, name: 'competing.pdf' })).ok, false);
  assert.equal((await send({ ...middle, uploadId, data: '' })).ok, false);
  assert.deepEqual(partials(), []);
  assert.ok((await send(start)).ok);
  assert.equal((await send({ ...middle, uploadId, offset: 65 })).ok, false);
  const replacement = await send(first);
  assert.ok(replacement.ok, replacement.error);
  await send({ uploadId, cancel: true }); // late cancellation cannot remove the new upload
  assert.equal(partials().length, 1);
  await send({ uploadId: replacement.uploadId, cancel: true });
  assert.deepEqual(partials(), []);
  assert.ok((await send(start)).ok); // Leave this partial for the shutdown hook.
  assert.equal(partials().length, 1);
}

function findPython(requiredImports) {
  const pyCandidates = [process.env.PDF_READER_PYTHON, 'python3', '/opt/miniconda3/bin/python3', '/opt/homebrew/bin/python3'].filter(Boolean);
  const python = pyCandidates.find((bin) => {
    const check = spawnSync(bin, ['-c', `import ${requiredImports}`], { stdio: 'ignore', timeout: 12000 });
    return check.status === 0;
  });
  if (!python && process.env.CI === 'true') assert.fail('Missing CI imports: ' + requiredImports);
  return python;
}

function httpRequest(port, path, headers, payload = null) {
  return new Promise((resolve, reject) => {
    const body = payload !== null ? JSON.stringify(payload) : null;
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port,
        path,
        method: body !== null ? 'POST' : 'GET',
        headers: body !== null ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body), ...headers } : headers,
        timeout: 8000,
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString('utf-8') }));
      },
    );
    req.on('error', reject);
    if (body !== null) req.write(body);
    req.end();
  });
}

test('StoreWorker matches out-of-order replies and never replays a timed-out write', { timeout: 8000 }, async t => {
  // Hold the first write reply until another request arrives. This guarantees
  // a late response without relying on how quickly a child process starts.
  const fixture = `
    const input = require('node:readline').createInterface({ input: process.stdin });
    const seen = [];
    let late, pending;
    input.on('line', line => {
      const { id, method, params } = JSON.parse(line);
      seen.push(method);
      if (method === 'write') late = id;
      if (method === 'read') pending = { id, ok: true, result: params };
      if (method === 'fail') {
        console.log(JSON.stringify({ id: late, ok: true, result: 'late' }));
        console.log(JSON.stringify({ id, ok: false, error: 'refused' }));
        console.log(JSON.stringify({ ...pending, result: { ...pending.result, seen } }));
      }
    });
  `;
  let launches = 0;
  const worker = new StoreWorker(() => {
    launches++;
    return spawn(process.execPath, ['-e', fixture]);
  });
  t.after(() => worker.shutdown());
  assert.equal(launches, 0);
  await assert.rejects(worker.call('write', {}, 5), /Storage RPC timeout: write/);
  const read = worker.call('read', { text: '书签\n第二页' }, null);
  await Promise.all([
    assert.rejects(worker.call('fail'), /refused/),
    read.then(result => assert.deepEqual(result, { text: '书签\n第二页', seen: ['write', 'read', 'fail'] })),
  ]);
  worker.shutdown();
  await assert.rejects(worker.call('read'), /Gateway is shutting down/);
  assert.equal(launches, 1);
});

function readerFixture(t) {
  const runDir = mkdtempSync(join(tmpdir(), 'reader-commands-'));
  t.after(() => rmSync(runDir, { recursive: true, force: true }));
  const send = (seq, doc_id, kind = 'open', mode = 'sidecar') => {
    const path = join(runDir, `${kind}_request-${mode}-v4.json`);
    writeFileSync(path + '.next', JSON.stringify({ seq, doc_id, page: 2 }));
    // Distinct commands can have the same size and timestamps on disk.
    utimesSync(path + '.next', 1700000000, 1700000000);
    renameSync(path + '.next', path);
  };
  return { runDir, mode: 'sidecar', uiVersion: () => 'fixture', send };
}

test('reader poll never restores an older book when its lookup resolves last', async t => {
  const fixture = readerFixture(t);
  let release;
  const slow = new Promise(resolve => { release = resolve; });
  const worker = { async call(method, { doc }) {
    if (method === 'poll_sigs') return { libSig: 'db:1' };
    if (doc === 'bookA') await slow;
    return { doc: { id: doc } };
  } };
  const { poll } = createReaderPoll({ ...fixture, worker });
  fixture.send(1, 'bookA');
  const old = poll({});
  fixture.send(2, 'bookB');
  fixture.send(3, 'bookC', 'open', 'standalone');
  fixture.send(4, 'bookB', 'nav');
  const latest = await poll({});
  assert.equal(latest.openRequest.doc.id, 'bookB');
  assert.equal(latest.navRequest.doc_id, 'bookB');
  release();
  assert.equal((await old).openRequest, null);
  assert.deepEqual((await poll({})).openRequest, latest.openRequest);
});

test('reader poll retries an unchanged command after failure and shares the in-flight result', async t => {
  const fixture = readerFixture(t);
  let release, attempts = 0;
  const ready = new Promise(resolve => { release = resolve; });
  const worker = { async call(method, { doc }) {
    if (method === 'poll_sigs') return {};
    if (++attempts === 1) throw new Error('temporary failure');
    if (attempts === 2) return { doc: null };
    await ready;
    return { doc: { id: doc } };
  } };
  const { poll } = createReaderPoll({ ...fixture, worker });
  fixture.send(1, 'book');
  await assert.rejects(poll({}), /temporary failure/);
  assert.equal((await poll({})).openRequest, null);
  const first = poll({});
  const second = poll({});
  release();
  for (const result of await Promise.all([first, second])) {
    assert.equal(result.openRequest.doc.id, 'book');
    assert.equal(result.openRequest.seq, 1);
  }
  assert.equal(attempts, 3);
});

test('reader poll drops a superseded command while waiting for library signatures', async t => {
  const fixture = readerFixture(t);
  let entered, release;
  const started = new Promise(resolve => { entered = resolve; });
  const ready = new Promise(resolve => { release = resolve; });
  const worker = { async call(method, { doc }) {
    if (method === 'get_doc') return { doc: { id: doc } };
    if (doc === 'bookA') { entered(); await ready; }
    return { libSig: 'db:1' };
  } };
  const { poll } = createReaderPoll({ ...fixture, worker });
  fixture.send(1, 'bookA');
  fixture.send(2, 'bookA', 'nav');
  const old = poll({ doc: 'bookA', libSig: 'db:1' });
  await started;
  fixture.send(3, 'bookB');
  fixture.send(4, 'bookB', 'nav');
  assert.equal((await poll({})).openRequest.doc.id, 'bookB');
  release();
  const late = await old;
  assert.equal(late.openRequest, null);
  assert.equal(late.navRequest, null);
});

for (const change of ['replace', 'clear', 'clear nav only']) {
  test(`reader poll rechecks commands without another tab (${change})`, async t => {
    const fixture = readerFixture(t);
    let entered, release;
    const started = new Promise(resolve => { entered = resolve; });
    const ready = new Promise(resolve => { release = resolve; });
    const worker = { async call(method, { doc }) {
      if (method === 'get_doc') return { doc: { id: doc } };
      assert.equal(method, 'poll_sigs');
      entered();
      await ready;
      return { libSig: 'db:1' };
    } };
    const { poll } = createReaderPoll({ ...fixture, worker });
    fixture.send(1, 'bookA');
    fixture.send(2, 'bookA', 'nav');
    const pending = poll({});
    await started;
    if (change === 'replace') {
      fixture.send(3, 'bookB');
      fixture.send(4, 'bookB', 'nav');
    } else {
      if (change === 'clear') rmSync(join(fixture.runDir, 'open_request-sidecar-v4.json'));
      rmSync(join(fixture.runDir, 'nav_request-sidecar-v4.json'));
    }
    release();
    const late = await pending;
    const next = await poll({});
    assert.equal(late.navRequest, null);
    if (change === 'clear nav only') assert.equal(late.openRequest.doc.id, 'bookA');
    else assert.equal(late.openRequest, null);
    if (change === 'replace') {
      assert.equal(next.openRequest.doc.id, 'bookB');
      assert.equal(next.navRequest.doc_id, 'bookB');
    } else {
      assert.equal(next.navRequest, null);
      assert.deepEqual(next.openRequest, late.openRequest);
    }
  });
}

test('reader state honors revocation during lookup and keeps the queue usable after an invalid capture', async t => {
  const { runDir, mode } = readerFixture(t);
  let release, entered;
  const started = new Promise(resolve => { entered = resolve; });
  const ready = new Promise(resolve => { release = resolve; });
  const doc = { id: 'book', fp: 'edition', page_labels: ['i', 'ii'], pdf_offset: 2 };
  const state = createReaderState({ runDir, mode, capturesDir: join(runDir, 'captures'),
    getDocCached: () => { entered(); return ready; } });
  const grant = state.annotationMode({ enabled: true, expected: '' });
  const stale = state.save({ doc: doc.id, cid: 'chat', auto_annotate: true, annotation_mode: grant.revision,
    annotation_fp: doc.fp, annotation_sent: Date.now() });
  await started;
  state.annotationMode({ enabled: false });
  release(doc);
  assert.equal((await stale).revoked, true);
  const failed = state.save({ doc: doc.id, active_context: { image_data_url: Buffer.alloc(32).toString('base64') } });
  const saved = state.save({ doc: doc.id, page: 3, question_flows: 2, selection: { page: 2, text: '第二页' },
    tray_prompt: '草稿', tray_prompt_fp: doc.fp, active_context: { kind: 'area', image_data_url: TINY_PNG_B64 } });
  await assert.rejects(failed, /Invalid PNG capture signature/);
  await saved;
  const current = JSON.parse(readFileSync(join(runDir, 'state-v4.json'), 'utf8'));
  assert.equal(current.mode, 'sidecar');
  assert.equal(current.book_page, '1');
  assert.equal(current.selection.book_page, 'ii');
  assert.equal(current.annotation_until, 0);
  assert.equal(current.question_flows, 2);
  assert.equal(state.trayPrompt(doc.id, doc.fp), '草稿');
  assert.equal(state.trayPrompt(doc.id, 'other'), '');
  assert.equal(readFileSync(join(runDir, 'context_capture-v4.png')).toString('base64'), TINY_PNG_B64);
  const heartbeat = await state.save({ doc: doc.id, page: 4 });
  assert.deepEqual(heartbeat.active_context, current.active_context);
  await state.save({ doc: doc.id, page: 4, active_context: null });
  assert.equal(existsSync(join(runDir, 'context_capture-v4.png')), false);
});

test('manifest.json and server/mcp_server.py declare all 19 tools with 4 boolean hints', () => {
  const manifest = JSON.parse(readFileSync(join(ROOT, 'manifest.json'), 'utf-8'));
  const manifestToolNames = manifest.tools.map((t) => t.name);
  assert.deepEqual(manifestToolNames, EXPECTED_TOOLS);

  const pySource = readFileSync(join(ROOT, 'server', 'mcp_server.py'), 'utf-8');
  for (const toolName of EXPECTED_TOOLS) {
    const fnPattern = new RegExp(
      `@mcp\\.tool\\(\\s*annotations=\\{([\\s\\S]*?)\\}\\s*\\)\\s*(?:async\\s+)?def\\s+${toolName}\\b`,
    );
    const match = pySource.match(fnPattern);
    assert.ok(match, `Expected @mcp.tool(annotations={...}) on ${toolName}`);
    const annBody = match[1];
    for (const hint of REQUIRED_HINTS) {
      const hintPattern = new RegExp(`"${hint}"\\s*:\\s*(True|False)\\b`);
      assert.match(annBody, hintPattern, `${toolName} must declare explicit boolean ${hint}`);
    }
  }
});

test('packaging, version sync, pyproject.toml modules, SKILL.md parity, server.json, and README.md', () => {
  const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf-8'));
  const plugin = JSON.parse(readFileSync(join(ROOT, 'plugin.json'), 'utf-8'));
  const claudePlugin = JSON.parse(readFileSync(join(ROOT, '.claude-plugin', 'plugin.json'), 'utf-8'));
  const manifest = JSON.parse(readFileSync(join(ROOT, 'manifest.json'), 'utf-8'));
  assert.equal(pkg.version, plugin.version);
  assert.equal(pkg.version, claudePlugin.version);
  assert.equal(pkg.version, manifest.version);

  for (const doc of ['PRIVACY.md', 'SECURITY.md', 'LICENSE', 'README.md', 'pyproject.toml', 'server.json']) {
    assert.ok(existsSync(join(ROOT, doc)), `${doc} should exist`);
  }

  const pyproject = readFileSync(join(ROOT, 'pyproject.toml'), 'utf-8');
  assert.match(pyproject, new RegExp(`version\\s*=\\s*"${pkg.version.replaceAll('.', '\\.')}"`));
  for (const mod of [
    'chatgpt_mcp', 'mcp_server', 'pdf_store', 'pdf_db', 'pdf_knowledge', 'pdf_project', 'pdf_layout',
    'pdf_export', 'pdf_appendix', 'pdf_index', 'pdf_graph', 'pdf_chat', 'pdf_ocr_mac',
    'pdf_preferences', 'pdf_orca_defaults', 'pdf_rpc_library', 'pdf_rpc_knowledge', 'pdf_rpc_tasks',
  ]) {
    assert.ok(pyproject.includes(`"${mod}"`), `pyproject.toml py-modules must include "${mod}"`);
  }
  assert.ok(!pyproject.includes('lib/*.mjs'), 'pyproject.toml should not reference removed lib/*.mjs');

  const serverJson = JSON.parse(readFileSync(join(ROOT, 'server.json'), 'utf-8'));
  assert.equal(serverJson.name, pkg.mcpName);
  assert.equal(serverJson.version, pkg.version);
  assert.ok(serverJson.description.length <= 100, 'MCP Registry description must be <= 100 chars');
  for (const p of serverJson.packages) {
    assert.equal(p.version, pkg.version);
  }

  const readme = readFileSync(join(ROOT, 'README.md'), 'utf-8');
  assert.ok(readme.includes(`mcp-name: ${serverJson.name}`), 'README.md must include mcp-name marker for PyPI verification');

  const skillA = readFileSync(join(ROOT, 'skills', 'pdf-reader', 'SKILL.md'), 'utf-8');
  const skillB = readFileSync(join(ROOT, '.agents', 'skills', 'pdf-reader', 'SKILL.md'), 'utf-8');
  assert.equal(skillA, skillB, 'skills/pdf-reader/SKILL.md and .agents/skills/pdf-reader/SKILL.md must be identical');
  assert.match(skillA, /^## Snapshot requests\n\nFor an explicit .*?\n\n## Live reading questions/m);
  for (const rel of ['SKILL.md', join('references', 'rubric-examples.md')]) {
    const initA = readFileSync(join(ROOT, 'skills', 'pdf-init', rel), 'utf-8');
    const initB = readFileSync(join(ROOT, '.agents', 'skills', 'pdf-init', rel), 'utf-8');
    assert.equal(initA, initB, `skills/pdf-init/${rel} and .agents/skills/pdf-init/${rel} must be identical`);
  }
  const initSkill = readFileSync(join(ROOT, 'skills', 'pdf-init', 'SKILL.md'), 'utf-8');
  assert.match(initSkill, /^---\nname:\s*pdf-init\ndescription:/);
  assert.match(initSkill, /pdf_graph_batch/);
  assert.match(initSkill, /review/i);
  const agentRules = readFileSync(join(ROOT, 'rules', 'AGENTS.md'), 'utf-8');
  const inline = skillA.split('## In-page conversation requests\n\n')[1].split('\n\n## Snapshot requests')[0];
  assert.ok(agentRules.startsWith(inline + '\n\n'), 'packaged skill and host rules must agree on in-page context');
  assert.match(inline, /missing or insufficient.*ask the reader to select or attach/i);
  assert.match(inline, /do not call `pdf_current`/i);
  assert.match(agentRules, /snapshot\.\n\nOnly when no snapshot was requested and the user's question .*call `pdf_current\(\)` on `pdf_reader_mcp` first/);
  assert.match(agentRules, /pdf-init/);
});

test('legacy store.mjs, transcript.mjs, #composer and #ask-fab are removed and JS passes node --check', () => {
  assert.ok(!existsSync(join(ROOT, 'sidecars', 'reader', 'lib', 'store.mjs')), 'store.mjs must be deleted');
  assert.ok(!existsSync(join(ROOT, 'sidecars', 'reader', 'lib', 'transcript.mjs')), 'transcript.mjs must be deleted');

  const html = readFileSync(join(ROOT, 'sidecars', 'reader', 'index.html'), 'utf-8');
  assert.doesNotMatch(html, /id=["']composer["']/, 'index.html must not contain #composer');
  assert.doesNotMatch(html, /id=["']ask-fab["']/, 'index.html must not contain #ask-fab');
  assert.doesNotMatch(html, /id=["']chat-input["']/, 'index.html must not contain #chat-input');
  assert.match(html, /id=["']notes-split["']/, 'index.html must contain #notes-split');
  assert.match(html, /id=["']split-resizer["']/, 'index.html must contain #split-resizer');

  const jsFiles = [
    'sidecars/reader/modules/graph-ai.js',
    'sidecars/reader/main.mjs',
    'sidecars/reader/loader.js',
    'sidecars/reader/app.js',
    'sidecars/reader/modules/bus.js',
    'sidecars/reader/modules/state.js',
    'sidecars/reader/modules/api.js',
    'sidecars/reader/modules/md-math.js',
    'sidecars/reader/modules/agent-beacon.js',
    'sidecars/reader/modules/tray.js',
    'sidecars/reader/modules/ai-annot.js',
    'sidecars/reader/modules/notes-split.js',
    'sidecars/reader/modules/page-groups.js',
    'sidecars/reader/modules/book-index.js',
    'sidecars/reader/modules/knowledge.js',
    'sidecars/reader/modules/pdf-export.js',
    'sidecars/reader/modules/main.js',
  ];
  for (const rel of jsFiles) {
    const chk = spawnSync(process.execPath, ['--check', join(ROOT, rel)], { encoding: 'utf-8', timeout: 8000 });
    assert.equal(chk.status, 0, `node --check failed for ${rel}:\n${chk.stderr}`);
  }
});

test('DeepSeek Harness Cordis plugin entry registers pdf-reader skill cleanly', async () => {
  const mod = await import('../integrations/deepseek-harness/index.mjs');
  assert.equal(mod.name, 'pdf-reader');
  const registered = [];
  mod.apply(
    {
      skills: {
        register(skill) {
          registered.push(skill);
        },
      },
    },
    { notesDir: '/tmp/pdf-notes-test' },
  );
  assert.equal(registered.length, 2);
  assert.deepEqual(registered.map((s) => s.name), ['pdf-reader', 'pdf-init']);
  assert.deepEqual(registered.map((s) => s.source), ['bundled', 'bundled']);
  assert.equal(registered[0].resourceBase?.kind, 'directory');
  assert.match(registered[0].content, /pdf_search/);
  assert.match(registered[1].content, /pdf_graph_batch/);

  // Verify Cordis `ctx.inject()` path used by DeepSeek Harness runtime
  const injectedDeps = [];
  const injectedSkills = [];
  mod.apply({
    inject(deps, cb) {
      injectedDeps.push(deps);
      if (deps.includes('skills')) {
        cb({
          skills: {
            register(skill) {
              injectedSkills.push(skill);
            },
          },
        });
      }
    },
  });
  assert.deepEqual(injectedDeps, [['skills'], ['tools']]);
  assert.deepEqual(injectedSkills.map((s) => s.name), ['pdf-reader', 'pdf-init']);
});

test('package.json declares a valid DeepSeek Harness plugin bundle', () => {
  const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf-8'));
  const patchRel = pkg.dsh?.bundle?.patch;
  assert.equal(typeof patchRel, 'string');
  const patchPath = join(ROOT, patchRel);
  assert.ok(existsSync(patchPath), `missing dsh.bundle.patch file: ${patchRel}`);
  const patchYaml = readFileSync(patchPath, 'utf-8');
  assert.match(patchYaml, /id:\s*pdf-reader\b/);
  assert.match(patchYaml, new RegExp(`name:\\s*['"]?${pkg.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}['"]?`));
  assert.equal(pkg.exports['./package.json'], './package.json');
  assert.equal(pkg.exports['./locale/*.json'], './integrations/deepseek-harness/locale/*.json');
  assert.equal(pkg.exports[patchRel], patchRel);
  assert.ok(existsSync(join(ROOT, pkg.icon)), `missing bundle icon: ${pkg.icon}`);
  for (const lang of ['en', 'zh']) {
    const locale = JSON.parse(
      readFileSync(join(ROOT, 'integrations', 'deepseek-harness', 'locale', `${lang}.json`), 'utf-8'),
    );
    assert.ok(locale.meta?.title && locale.meta?.description, `missing meta in locale/${lang}.json`);
    assert.ok(existsSync(join(ROOT, locale.meta.detail)), `missing detail doc: ${locale.meta.detail}`);
  }
});

test('sidecar gateway serves all reader modules and exits on a store worker update', (t) => {
  const reader = join(ROOT, 'sidecars', 'reader');
  const tmp = mkdtempSync(join(tmpdir(), 'pdf-reader-sidecar-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  assert.equal(JSON.parse(readFileSync(join(reader, 'sidecar.json'), 'utf8')).restart_policy, 'always');
  for (const name of readdirSync(reader)) {
    if (name.endsWith('.mjs')) copyFileSync(join(reader, name), join(tmp, name));
  }
  // Give each public route a distinct tiny payload. No UI bundle or vendor assets needed.
  mkdirSync(join(tmp, 'modules'));
  for (const name of readdirSync(join(reader, 'modules'))) {
    if (name.endsWith('.js')) writeFileSync(join(tmp, 'modules', name), name);
  }

  const sdk = join(tmp, 'node_modules', 'sidecar_sdk');
  mkdirSync(sdk, { recursive: true });
  writeFileSync(join(sdk, 'package.json'), JSON.stringify({ main: 'index.mjs' }));
  writeFileSync(join(sdk, 'index.mjs'), `
    import assert from 'node:assert/strict';
    import { appendFileSync, readdirSync } from 'node:fs';
    export class SidecarApp {
      pages = new Map();
      apis = new Map();
      page(path, handler) { this.pages.set(path, handler); }
      api(path, handler) { this.apis.set(path, handler); }
      async run() {
        const health = await this.apis.get('/api/health')({});
        assert.ok(!health.reader_orca && !health.reader_orca_defaults);
        assert.ok(!this.apis.has('/api/reader-orca'));
        for (const name of readdirSync('modules')) {
          const route = this.pages.get('/modules/' + name);
          assert.ok(route, 'Missing module route: ' + name);
          const response = route();
          assert.equal(response.status, 200, name);
          assert.equal(response.body.toString(), name);
        }
        appendFileSync('store-worker.mjs', '// fixture update');
        console.log('sidecar updated worker');
        // Keep the simulated host alive while the unref'ed restart timer runs.
        setTimeout(() => { throw new Error('Sidecar did not exit after worker update'); }, 5000);
      }
    }
  `);
  const result = spawnSync(process.execPath, ['main.mjs'], {
    cwd: tmp, encoding: 'utf8', timeout: 8000, killSignal: 'SIGKILL',
    env: {
      ...process.env, PDF_READER_STANDALONE: '0',
      PDF_READER_ORCA_BIN: process.execPath, PDF_READER_ORCA_WORKTREE: tmp, PDF_READER_ORCA_ISOLATED_AGENTS: 'dsh',
      PDF_READER_NOTES_DIR: join(tmp, 'notes'), PDF_READER_RUN_DIR: join(tmp, 'run'),
    },
  });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
  assert.ok(result.stdout.includes('sidecar updated worker'), result.stdout);
});

test('standalone reader HTTP server starts on 127.0.0.1 and passes --self-test', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'pdf-reader-standalone-'));
  try {
    const run = join(tmp, 'run');
    mkdirSync(run);
    const dead = spawnSync(process.execPath, ['-e', '']).pid;
    const stale = 'upload_' + dead + '_' + 'a'.repeat(24) + '.pdf';
    const live = 'upload_' + process.pid + '_' + 'b'.repeat(24) + '.pdf';
    const unrelated = 'upload_' + dead + '_notes.pdf';
    for (const name of [stale, live, unrelated]) writeFileSync(join(run, name), 'partial');
    const res = spawnSync(
      process.execPath,
      [join(ROOT, 'sidecars', 'reader', 'main.mjs'), '--standalone', '--self-test'],
      {
        env: {
          ...process.env,
          PDF_READER_NOTES_DIR: join(tmp, 'notes'),
          PDF_READER_RUN_DIR: join(tmp, 'run'),
        },
        encoding: 'utf-8',
        timeout: 10000,
      },
    );
    assert.equal(res.status, 0, `standalone --self-test failed: ${res.stderr}`);
    assert.match(res.stdout, /standalone reader listening on http:\/\/127\.0\.0\.1:/);
    assert.deepEqual(readdirSync(run).sort(), [live, unrelated, 'library-scope'].sort());
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('standalone reader HTTP server blocks framing via response headers and Fetch Metadata', async (t) => {
  const tmp = mkdtempSync(join(tmpdir(), 'pdf-reader-framing-'));
  let child = null;
  t.after(async () => {
    if (child && child.exitCode === null && child.signalCode === null) {
      const exited = once(child, 'exit', { signal: AbortSignal.timeout(5000) });
      child.kill('SIGTERM');
      await exited;
    }
    rmSync(tmp, { recursive: true, force: true });
  });

  const fixture = join(tmp, 'fixture.mjs');
  const transcript = join(tmp, 'calls.jsonl');
  const py = findPython('json');
  writeFileSync(transcript, '');
  writeFileSync(fixture, '#!/usr/bin/env node\n' + readFileSync(join(ROOT, 'tests/fixtures/reader-orca-cli.mjs'), 'utf8'),
    { mode: 0o700 });
  child = spawn(process.execPath, [join(ROOT, 'sidecars', 'reader', 'main.mjs'), '--standalone'], {
    env: {
      ...process.env,
      PDF_READER_ORCA_BIN: process.platform === 'win32' ? process.execPath : fixture,
      PDF_READER_ORCA_WORKTREE: tmp, PDF_READER_PYTHON: py, PDF_READER_ORCA_ISOLATED_AGENTS: 'dsh',
      PDF_READER_NOTES_DIR: join(tmp, 'notes'),
      PDF_READER_RUN_DIR: join(tmp, 'run'),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  const url = await new Promise((resolve, reject) => {
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => reject(new Error(`Timed out waiting for standalone server.\nstdout=${stdout}\nstderr=${stderr}`)), 10000);
    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString('utf-8');
      const m = stdout.match(/http:\/\/127\.0\.0\.1:(\d+)/);
      if (m) {
        clearTimeout(timer);
        resolve(m[0]);
      }
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString('utf-8');
    });
    child.on('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`standalone server exited early (${code}): ${stderr}`));
    });
  });

  const port = Number(new URL(url).port);
  const assertAntiFramingHeaders = (res, label) => {
    assert.equal(res.headers['cross-origin-resource-policy'], 'same-origin', `${label}: CORP`);
    assert.equal(res.headers['x-frame-options'], 'DENY', `${label}: X-Frame-Options`);
    assert.equal(res.headers['content-security-policy'], "frame-ancestors 'none'", `${label}: CSP`);
  };

  const page = await httpRequest(port, '/', { 'Sec-Fetch-Dest': 'document' });
  assert.equal(page.status, 200);
  assertAntiFramingHeaders(page, 'GET /');

  const preload = await httpRequest(port, '/preload.js', { 'Sec-Fetch-Dest': 'script' });
  assert.equal(preload.status, 200);
  assertAntiFramingHeaders(preload, 'GET /preload.js');
  const tokenMatch = preload.body.match(/'x-pdf-reader-token': '([a-f0-9]+)'/);
  assert.ok(tokenMatch, 'Expected x-pdf-reader-token in /preload.js');

  const healthz = await httpRequest(port, '/healthz', {});
  assert.equal(healthz.status, 200);
  assertAntiFramingHeaders(healthz, 'GET /healthz');

  const missing = await httpRequest(port, '/does-not-exist', {});
  assert.equal(missing.status, 404);
  assertAntiFramingHeaders(missing, 'GET 404');

  const apiUnauth = await httpRequest(port, '/api/health', { Origin: url }, {});
  assert.equal(apiUnauth.status, 403);
  assertAntiFramingHeaders(apiUnauth, 'POST /api/health unauth');

  const apiAuth = await httpRequest(port, '/api/health', { 'x-pdf-reader-token': tokenMatch[1], Origin: url }, {});
  assert.equal(apiAuth.status, 200);
  assertAntiFramingHeaders(apiAuth, 'POST /api/health auth');
  assert.equal(JSON.parse(apiAuth.body).reader_orca, 1);
  assert.equal(JSON.parse(apiAuth.body).reader_orca_defaults, 1);

  const ask = '/api/reader-orca';
  const headers = { Origin: url, 'x-pdf-reader-token': tokenMatch[1] };
  for (const bad of [{ Origin: url }, { 'x-pdf-reader-token': tokenMatch[1] },
    { ...headers, Origin: 'https://evil.example' }, { ...headers, 'content-type': 'text/plain' },
    { ...headers, 'Sec-Fetch-Dest': 'iframe' }]) {
    assert.equal((await httpRequest(port, ask, bad, {})).status, 403);
  }
  assert.equal((await httpRequest(port, ask, headers, { question: 'x'.repeat(32768) })).status, 413);
  const invalid = await httpRequest(port, ask, headers, { op: 'agents', command: 'forbidden' });
  assert.match(invalid.headers['cache-control'], /no-store/);
  assert.deepEqual(JSON.parse(invalid.body), { ok: true, status: 'error', code: 'invalid' });
  assert.equal((await httpRequest(port, '/api/reader_orca_default', headers, { op: 'get' })).status, 404);
  await t.test('Orca default storage is private, authenticated and independent of model discovery',
    { skip: !py || process.platform === 'win32' }, async () => {
      const post = async data => {
        const reply = await httpRequest(port, ask, headers, data);
        assert.equal(reply.status, 200);
        assert.match(reply.headers['cache-control'], /no-store/);
        return JSON.parse(reply.body);
      };
      const empty = { ok: true, version: null, target: null };
      assert.deepEqual(await post({ op: 'default_get' }), empty);
      assert.equal(readFileSync(transcript, 'utf8'), '');
      assert.deepEqual(await post({ op: 'models', agent: 'codex' }),
        { ok: true, status: 'error', code: 'unsupported' });
      assert.doesNotMatch(readFileSync(transcript, 'utf8'), /"command":"(?:models|launch|send)"/);
      const { models, revision } = await post({ op: 'models', agent: 'dsh' });
      const request = { op: 'default_set', version: null, agent: 'dsh', model: models[1].id, effort: 'off', revision };
      const saved = await post(request);
      assert.match(saved.version, /^[a-f0-9]{64}$/);
      assert.deepEqual(saved.target, { agent: 'dsh', model: models[1].id, effort: 'off', agentName: 'DeepSeek Harness',
        modelLabel: models[1].label, effortLabel: 'off', workspace: 'Research & Notes' });
      assert.equal((await post(request)).code, 'conflict');
      const calls = readFileSync(transcript, 'utf8');
      assert.doesNotMatch(calls, /"command":"(?:launch|send|wait|read)"/);
      assert.deepEqual(await post({ op: 'default_get' }), saved);
      const health = await httpRequest(port, '/api/health', headers, {});
      assert.ok(!health.body.includes(saved.version) && !health.body.includes('deepseek-account'));
      const internal = { op: 'set', scope: 'a'.repeat(64), version: null, target: saved.target };
      assert.equal((await post(internal)).code, 'invalid');
      assert.deepEqual(JSON.parse((await httpRequest(port, '/api/preferences', headers, internal)).body),
        { ok: true, preferences: {} });
      const cleared = await post({ op: 'default_clear', version: saved.version });
      assert.match(cleared.version, /^[a-f0-9]{64}$/);
      assert.notEqual(cleared.version, saved.version);
      assert.deepEqual(cleared, { ok: true, version: cleared.version, target: null });
      assert.deepEqual(await post({ op: 'default_get' }), cleared);
      assert.equal(readFileSync(transcript, 'utf8'), calls);
    });

  const badOrigin = await httpRequest(port, '/api/health', { 'x-pdf-reader-token': tokenMatch[1], Origin: 'https://evil.example' }, {});
  assert.equal(badOrigin.status, 403);
  assertAntiFramingHeaders(badOrigin, 'bad Origin');

  for (const dest of ['iframe', 'frame', 'fencedframe', 'embed', 'object', 'IFRAME', 'document, iframe']) {
    for (const path of ['/', '/preload.js', '/healthz']) {
      const framed = await httpRequest(port, path, { 'Sec-Fetch-Dest': dest });
      assert.equal(framed.status, 403, `${path} with Sec-Fetch-Dest: ${dest}`);
      assert.equal(framed.body, '', `${path} with Sec-Fetch-Dest: ${dest} must not return content`);
      assertAntiFramingHeaders(framed, `${path} framed (${dest})`);
    }
  }
});

test('main.mjs standalone HTTP + pdf_store.py --stdio-worker roundtrips identically with mcp_server.py', async (t) => {
  const py = findPython('pymupdf, pydantic');
  if (!py) {
    t.skip('Python with pymupdf + pydantic not available in this environment');
    return;
  }

  const tmp = mkdtempSync(join(tmpdir(), 'pdf-reader-e2e-http-'));
  const notesDir = join(tmp, 'notes');
  const runDir = join(tmp, 'run');
  const pdfPath = join(tmp, 'sample.pdf');
  let child = null;

  try {
    // 1. Build a small 2-page PDF via PyMuPDF
    const mkPdf = spawnSync(
      py,
      [
        '-c',
        `import pymupdf, sys
doc = pymupdf.open()
p1 = doc.new_page(width=595, height=842)
p1.insert_text((72, 100), "Scaled dot-product attention is fundamental.", fontsize=12)
p2 = doc.new_page(width=595, height=842)
p2.insert_text((72, 100), "Second page text.", fontsize=12)
doc.save(sys.argv[1])
doc.close()`,
        pdfPath,
      ],
      { encoding: 'utf-8', timeout: 8000 },
    );
    assert.equal(mkPdf.status, 0, `Failed to build sample PDF: ${mkPdf.stderr}`);

    // 2. Launch standalone reader HTTP server
    child = spawn(process.execPath, [join(ROOT, 'sidecars', 'reader', 'main.mjs'), '--standalone'], {
      env: {
        ...process.env,
        PDF_READER_NOTES_DIR: notesDir,
        PDF_READER_RUN_DIR: runDir,
        PDF_READER_PYTHON: py,
        PDF_READER_HOST_AGENT: 'claude',
        PDF_READER_ORCA_WORKTREE: tmp, PDF_READER_ORCA_BIN: process.execPath,
        PDF_READER_ORCA_ISOLATED_AGENTS: undefined,
        PDF_READER_AI_PROVIDER: 'deepseek',
        OPENAI_API_KEY: 'test-only-openai',
        DEEPSEEK_API_KEY: 'test-only-deepseek',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    const url = await new Promise((resolve, reject) => {
      let stdout = '';
      let stderr = '';
      const timer = setTimeout(() => reject(new Error(`Timed out waiting for standalone server.\nstdout=${stdout}\nstderr=${stderr}`)), 10000);
      child.stdout.on('data', (chunk) => {
        stdout += chunk.toString('utf-8');
        const m = stdout.match(/http:\/\/127\.0\.0\.1:(\d+)/);
        if (m) {
          clearTimeout(timer);
          resolve(m[0]);
        }
      });
      child.stderr.on('data', (chunk) => {
        stderr += chunk.toString('utf-8');
      });
      child.on('exit', (code) => {
        clearTimeout(timer);
        reject(new Error(`standalone server exited early (${code}): ${stderr}`));
      });
    });

    const port = Number(new URL(url).port);

    const page = await httpRequest(port, '/', {});
    assert.match(page.body, /href="\/vendor\/katex\/katex\.min\.css/);
    const css = await httpRequest(port, '/vendor/katex/katex.min.css', {});
    assert.equal(css.status, 200);
    assert.match(css.body, /fonts\/KaTeX_Main-Regular\.woff2/);
    assert.equal((await httpRequest(port, '/vendor/katex/fonts/KaTeX_Main-Regular.woff2', {})).status, 200);

    // 3. Fetch auth token from /preload.js
    const preloadRes = await httpRequest(port, '/preload.js', {});
    assert.equal(preloadRes.status, 200);
    const tokenMatch = preloadRes.body.match(/'x-pdf-reader-token': '([a-f0-9]+)'/);
    assert.ok(tokenMatch, 'Expected x-pdf-reader-token in /preload.js');
    const headers = { 'x-pdf-reader-token': tokenMatch[1], Origin: url };

    // A valid workspace and executable alone cannot enable the bridge.
    const health = JSON.parse((await httpRequest(port, '/api/health', headers, {})).body);
    assert.equal(health.reader_chat, 1);
    assert.ok(!health.reader_orca && !health.reader_orca_defaults);
    assert.equal((await httpRequest(port, '/api/reader-orca', headers, { op: 'agents' })).status, 404);

    // 4. Open PDF via HTTP -> triggers lazy pdf_store.py --stdio-worker
    const openRes = await httpRequest(port, '/api/open', headers, { path: pdfPath });
    assert.equal(openRes.status, 200, openRes.body);
    const doc = JSON.parse(openRes.body).doc;
    assert.ok(doc && doc.id && doc.fp, 'Expected registered doc with id and fp');

    // 5. Save page count + book page offset via /api/doc/meta
    const metaRes = await httpRequest(port, '/api/doc/meta', headers, {
      doc: doc.id,
      fp: doc.fp,
      pages: 2,
      pdf_offset: 5,
    });
    assert.equal(metaRes.status, 200, metaRes.body);
    assert.equal(JSON.parse(metaRes.body).ok, true);

    // 6. Add highlight + area note via /api/annot/upsert
    const mode = await httpRequest(port, '/api/notes/my/sync-mode', headers, { doc: doc.id, automatic: true });
    assert.equal(mode.status, 404, 'Retired auto-sync endpoint must reject stale clients');
    const hlRes = await httpRequest(port, '/api/annot/upsert', headers, {
      doc: doc.id, fp: doc.fp,
      item: {
        kind: 'highlight',
        page: 1,
        color: 'yellow',
        quote: 'Scaled dot-product attention',
        comment: 'Created via HTTP worker',
      },
    });
    assert.equal(hlRes.status, 200, hlRes.body);
    const hlItem = JSON.parse(hlRes.body).item;
    assert.ok(hlItem.id.startsWith('hl_'));
    for (const [method, payload] of [
      ['upsert', { item: { kind: 'note', comment: 'old reader' } }],
      ['upsert', { fp: doc.fp, item: hlItem }],
      ['delete', { id: hlItem.id }],
      ['delete', { fp: '', id: hlItem.id, expected_version: hlItem.edit_version }],
      ['anchor', { fp: doc.fp, id: hlItem.id, rects: [[0.1, 0.12, 0.5, 0.03]] }],
    ]) {
      const response = await httpRequest(port, '/api/annot/' + method, headers, { doc: doc.id, ...payload });
      const legacy = JSON.parse(response.body);
      assert.equal(legacy.ok, false);
      assert.match(legacy.error, /reload the reader/i);
    }
    const anchored = await httpRequest(port, '/api/annot/anchor', headers, {
      doc: doc.id, fp: doc.fp, id: hlItem.id, expected_version: hlItem.edit_version,
      rects: [[0.1, 0.12, 0.5, 0.03]],
    });
    const position = JSON.parse(anchored.body);
    assert.equal(position.ok, true, anchored.body);
    assert.deepEqual(position.rects, [[0.1, 0.12, 0.5, 0.03]]);
    assert.ok(position.edit_version && position.edit_version !== hlItem.edit_version);
    const staleEdit = await httpRequest(port, '/api/annot/upsert', headers, {
      doc: doc.id, fp: doc.fp, item: { ...hlItem, comment: 'stale' }, expected_version: hlItem.edit_version,
    });
    assert.match(JSON.parse(staleEdit.body).error, /Annotation changed/);

    const areaRes = await httpRequest(port, '/api/annot/upsert', headers, {
      doc: doc.id, fp: doc.fp,
      item: {
        kind: 'area',
        page: 1,
        color: 'blue',
        rects: [[0.1, 0.2, 0.4, 0.2]],
        comment: 'Area note via HTTP worker',
      },
      image_base64: TINY_PNG_B64,
    });
    assert.equal(areaRes.status, 200, areaRes.body);
    const areaItem = JSON.parse(areaRes.body).item;
    assert.ok(areaItem.id.startsWith('ar_'));
    assert.ok(areaItem.image && areaItem.image.startsWith('.pdfnotes/captures/'));

    // 7. Read back via Python mcp_server.py and verify exact parity
    const pyCheck = spawnSync(
      py,
      [
        '-c',
        `import json, os, sys
sys.path.insert(0, sys.argv[1])
import mcp_server, pdf_store
doc_id = sys.argv[2]
outline = mcp_server.pdf_outline(doc=doc_id)
notes = mcp_server.pdf_notes(doc=doc_id, include_native=False)
doc = pdf_store.get_doc(doc_id)
md_path = pdf_store.markdown_path(doc)
state = pdf_store.notes_my_read(doc_id)
assert "Area note via HTTP worker" not in md_path.read_text("utf-8")
md_text = state["proposed_md"]
print(json.dumps({"offset": outline.get("pdf_offset"), "items": notes["items"], "md": md_text}))`,
        join(ROOT, 'server'),
        doc.id,
      ],
      {
        env: {
          ...process.env,
          PDF_READER_NOTES_DIR: notesDir,
          PDF_READER_RUN_DIR: runDir,
        },
        encoding: 'utf-8',
        timeout: 10000,
      },
    );
    assert.equal(pyCheck.status, 0, `Python read-back failed:\n${pyCheck.stderr}`);
    const pyData = JSON.parse(pyCheck.stdout);
    assert.equal(pyData.offset, 5);
    assert.equal(pyData.items.length, 2);

    const byId = Object.fromEntries(pyData.items.map((it) => [it.note_id || it.id, it]));
    assert.equal(byId[hlItem.id].comment, 'Created via HTTP worker');
    assert.equal(byId[areaItem.id].kind, 'area');
    assert.equal(byId[areaItem.id].comment, 'Area note via HTTP worker');
    assert.ok(existsSync(join(notesDir, byId[areaItem.id].image)), 'Area PNG capture file must exist on disk');
    assert.ok(pyData.md.includes('Created via HTTP worker'), 'Markdown must include highlight comment');
    assert.ok(pyData.md.includes('Area note via HTTP worker'), 'Markdown must include area comment');
    assert.ok(pyData.md.includes(byId[areaItem.id].image), 'Markdown must link area capture image');

    // 8. M1 PR #3 HTTP routes: /modules/*, /api/tray/*, /api/ai/*, /api/notes/my/*
    const modRes = await httpRequest(port, '/modules/main.js', {});
    assert.equal(modRes.status, 200, 'Expected /modules/main.js to be served');
    assert.ok(modRes.body.includes('__pdfReaderM1'), 'modules/main.js should register __pdfReaderM1');

    const trayAddRes = await httpRequest(port, '/api/tray/add', headers, {
      doc: doc.id, fp: doc.fp,
      page: 1,
      kind: 'selection',
      quote: 'Scaled dot-product attention',
    });
    assert.equal(trayAddRes.status, 200, trayAddRes.body);
    const trayItem = JSON.parse(trayAddRes.body).item;
    assert.ok(trayItem && trayItem.id.startsWith('tr_'));
    assert.equal(trayItem.quote, 'Scaled dot-product attention');

    const trayUpdRes = await httpRequest(port, '/api/tray/update', headers, {
      doc: doc.id, fp: doc.fp,
      id: trayItem.id,
      selected: true,
      expected_sig: JSON.parse(trayAddRes.body).sig,
    });
    assert.equal(trayUpdRes.status, 200, trayUpdRes.body);
    const trayUpd = JSON.parse(trayUpdRes.body);
    assert.equal(trayUpd.ok, true, trayUpdRes.body);
    const stale = await httpRequest(port, '/api/tray/update', headers, {
      doc: doc.id, fp: doc.fp, id: trayItem.id, selected: false, expected_sig: JSON.parse(trayAddRes.body).sig,
    });
    assert.match(stale.body, /tray changed/);
    const staleRemove = await httpRequest(port, '/api/tray/remove', headers, {
      doc: doc.id, fp: doc.fp, id: trayItem.id, expected_sig: JSON.parse(trayAddRes.body).sig,
    });
    assert.match(staleRemove.body, /tray changed/);
    const unsignedRemove = await httpRequest(port, '/api/tray/remove', headers, {
      doc: doc.id, fp: doc.fp, id: trayItem.id,
    });
    assert.equal(JSON.parse(unsignedRemove.body).ok, false);
    assert.match(unsignedRemove.body, /tray version is required/);

    const handoff = { doc: doc.id, fp: doc.fp, prompt: 'Explain attention',
      expected_sig: trayUpd.sig, tray_ids: [trayItem.id] };
    const staleHandoff = await httpRequest(port, '/api/tray/handoff', headers, {
      ...handoff, expected_sig: JSON.parse(trayAddRes.body).sig,
    });
    assert.equal(JSON.parse(staleHandoff.body).ok, false);
    assert.match(staleHandoff.body, /tray changed/);
    const unreviewed = await httpRequest(port, '/api/tray/handoff', headers, { ...handoff, tray_ids: [] });
    assert.equal(JSON.parse(unreviewed.body).ok, false);
    const handoffRes = await httpRequest(port, '/api/tray/handoff', headers, handoff);
    assert.equal(handoffRes.status, 200, handoffRes.body);
    const handoffData = JSON.parse(handoffRes.body);
    assert.ok(handoffData.handoff_id && handoffData.handoff_id.startsWith('ho_'));

    const aiCfgRes = await httpRequest(port, '/api/ai/config', headers, {});
    assert.equal(aiCfgRes.status, 200, aiCfgRes.body);
    const cfg = JSON.parse(aiCfgRes.body);
    assert.equal(cfg.directAvailable, false);
    assert.equal(cfg.hostAgent, 'claude');
    assert.equal(cfg.maxImages, 8);
    assert.equal('recipient' in cfg || 'provider' in cfg || 'model' in cfg, false);
    assert.ok(!aiCfgRes.body.includes('test-only'));

    // A key in the environment cannot enable a direct provider.

    for (const recipient of [undefined, '', 'other.example']) {
      const rejected = await httpRequest(port, '/api/ai/annotate', headers, {
        doc: doc.id, execution_mode: 'direct', recipient,
      });
      assert.match(rejected.body, /require the host agent/);
    }
    const aiAnnRes = await httpRequest(port, '/api/ai/annotate', headers, {
      doc: doc.id, fp: doc.fp,
      prompt: 'Summarize this quote',
    });
    assert.equal(aiAnnRes.status, 200, aiAnnRes.body);
    const aiAnnData = JSON.parse(aiAnnRes.body);
    assert.equal(aiAnnData.ok, true);
    assert.equal(aiAnnData.execution_mode, 'mcp');
    assert.ok(aiAnnData.task && aiAnnData.task.id.startsWith('tk_'));

    const aiStatusRes = await httpRequest(port, '/api/ai/task-status', headers, {
      doc: doc.id,
      id: aiAnnData.task.id,
    });
    assert.equal(aiStatusRes.status, 200, aiStatusRes.body);
    assert.equal(JSON.parse(aiStatusRes.body).task.status, 'queued');

    const aiCancelRes = await httpRequest(port, '/api/ai/task-cancel', headers, {
      doc: doc.id,
      id: aiAnnData.task.id,
    });
    assert.equal(aiCancelRes.status, 200, aiCancelRes.body);
    const aiCancelData = JSON.parse(aiCancelRes.body);
    assert.equal(aiCancelData.ok, true);
    assert.equal(aiCancelData.task.status, 'cancelled');

    const trayClearRes = await httpRequest(port, '/api/tray/clear', headers, {
      doc: doc.id, fp: doc.fp, expected_sig: trayUpd.sig,
    });
    assert.equal(trayClearRes.status, 200, trayClearRes.body);
    assert.equal(JSON.parse(trayClearRes.body).removed, 1);

    const myReadRes = await httpRequest(port, '/api/notes/my/read', headers, { doc: doc.id });
    assert.equal(myReadRes.status, 200, myReadRes.body);
    const myRead = JSON.parse(myReadRes.body);
    assert.equal(myRead.ok, true);

    const myWriteRes = await httpRequest(port, '/api/notes/my/write', headers, {
      doc: doc.id,
      my_notes: 'My M1 note with $E=mc^2$.',
      base_my_notes_version: myRead.my_notes_version,
      expected_draft_version: myRead.draft_version,
    });
    assert.equal(myWriteRes.status, 200, myWriteRes.body);
    const myWrite = JSON.parse(myWriteRes.body);
    assert.equal(myWrite.ok, true);

    const myConfirmRes = await httpRequest(port, '/api/notes/my/confirm', headers, {
      doc: doc.id,
      expected_draft_version: myWrite.draft_version,
      expected_merged_md_hash: myWrite.merged_md_hash,
    });
    assert.equal(myConfirmRes.status, 200, myConfirmRes.body);
    assert.equal(JSON.parse(myConfirmRes.body).reason, 'md_hash_mismatch');
    assert.equal(myWrite.markdown_pending, true);
    const proposal = readFileSync(myWrite.draft_path, 'utf8');
    assert.match(proposal, /My M1 note/);
    writeFileSync(myRead.path, proposal);
    const verified = await httpRequest(port, '/api/notes/my/confirm', headers, {
      doc: doc.id, expected_draft_version: myWrite.draft_version, merged_text: proposal,
    });
    assert.equal(JSON.parse(verified.body).ok, true);
    assert.equal(existsSync(myWrite.draft_path), false);
    await checkCaptureEnvelopes(url, headers, doc, notesDir, runDir);
    await checkUploadLifecycle(port, headers, pdfPath, runDir);
    const stopped = once(child, 'exit');
    child.kill('SIGTERM');
    await stopped;
    assert.equal(readdirSync(runDir).some(name => name.startsWith('upload_')), false);
  } finally {
    if (child && !child.killed) {
      child.kill('SIGTERM');
    }
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('a configured provider stays idle; a frozen crop can only be answered through MCP', async t => {
  const py = findPython('mcp, pymupdf, pydantic');
  if (!py) {
    t.skip('Python with MCP, pymupdf + pydantic not available in this environment');
    return;
  }
  const root = mkdtempSync(join(tmpdir(), 'pdf-reader-single-annot-'));
  const notes = join(root, 'notes');
  const runDir = join(root, 'run');
  const pdf = join(root, 'sample.pdf');
  const mkPdf = spawnSync(py, ['-c',
    'import sys,pymupdf; d=pymupdf.open(); d.new_page(); d.new_page(); d.save(sys.argv[1])', pdf],
  { encoding: 'utf-8', timeout: 8000 });
  assert.equal(mkPdf.status, 0, mkPdf.stderr);

  const sent = [];
  const provider = http.createServer((req, res) => {
    sent.push(req.url);
    res.writeHead(500).end('Unexpected provider request');
  });
  let child;
  t.after(async () => {
    provider.close();
    provider.closeAllConnections();
    if (child && child.exitCode === null && child.signalCode === null) {
      const exited = once(child, 'exit', { signal: AbortSignal.timeout(5000) });
      child.kill();
      await exited;
    }
    rmSync(root, { recursive: true, force: true });
  });
  provider.listen(0, '127.0.0.1');
  await once(provider, 'listening');
  const recipient = '127.0.0.1:' + provider.address().port;
  child = spawn(process.execPath, [join(ROOT, 'sidecars', 'reader', 'main.mjs'), '--standalone'], {
    env: { ...process.env, PDF_READER_NOTES_DIR: notes, PDF_READER_RUN_DIR: runDir, PDF_READER_PYTHON: py,
      PDF_READER_AI_PROVIDER: 'openai', OPENAI_BASE_URL: 'http://' + recipient + '/reviewed/v1/', OPENAI_API_KEY: 'fixture',
      PDF_READER_AI_MODEL: 'fixture-model' },
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  const [output] = await once(child.stdout, 'data', { signal: AbortSignal.timeout(10000) });
  const url = String(output).match(/http:\/\/127\.0\.0\.1:\d+/)[0];
  const port = Number(new URL(url).port);
  const preload = await httpRequest(port, '/preload.js', {});
  const key = preload.body.match(/'x-pdf-reader-token': '([a-f0-9]+)'/)[1];
  async function post(path, payload) {
    const res = await httpRequest(port, path, { 'x-pdf-reader-token': key, Origin: url }, payload);
    assert.equal(res.status, 200, res.body);
    return JSON.parse(res.body);
  }
  const { doc } = await post('/api/open', { path: pdf });
  const book = { doc: doc.id, fp: doc.fp };
  const state = { doc: doc.id, page: 1, tray_prompt: 'Separate draft for chat', tray_prompt_fp: doc.fp };
  const prior = await post('/api/annotation-mode', {});
  const grant = await post('/api/annotation-mode', { enabled: true, expected: prior.revision });
  const oldState = { ...state, cid: 'old-chat', auto_annotate: true, annotation_mode: grant.revision,
    annotation_fp: doc.fp, annotation_sent: Date.now() };
  const active = await post('/api/state', oldState);
  assert.ok(active.annotation_until > Date.now());
  assert.equal((await post('/api/state', { ...state, question_flows: 2 })).ok, true);
  const retired = await post('/api/annotation-mode', {});
  assert.equal(retired.enabled, false);
  assert.notEqual(retired.revision, grant.revision);
  assert.equal((await post('/api/annotation-mode', { enabled: true, expected: retired.revision })).ok, false);
  assert.equal((await post('/api/state', { ...oldState, annotation_sent: Date.now() })).revoked, true);
  assert.equal((await post('/api/ai/annotate', { ...book, auto_annotate: true,
    annotation_session: active.annotation_session, cid: 'old-chat' })).ok, false);
  await post('/api/state', state);
  const { gateway_protocol: protocol } = await (await fetch(url + '/healthz')).json();
  assert.equal(JSON.parse(readFileSync(join(runDir, `state-v${protocol}.json`), 'utf8')).question_flows, 2);
  const tray = await post('/api/tray/add', { ...book, kind: 'selection', page: 1, quote: 'Draft tray excerpt' });
  assert.equal(tray.ok, true);
  const cfg = await post('/api/ai/config', {});
  const endpoint = 'http://' + recipient + '/reviewed/v1/chat/completions';
  const endpoint_id = createHash('sha256').update(endpoint).digest('hex');
  assert.equal(cfg.directAvailable, false);
  assert.equal('endpoint_id' in cfg || 'endpoint_label' in cfg, false);
  const request = { ...book, execution_mode: 'mcp', idempotency_key: 'agent-crop-key',
    prompt: 'Explain the formula', single_selection: { kind: 'area', page: 2, bbox: [.1, .2, .3, .4],
      image_data_url: 'data:image/png;base64,' + TINY_PNG_B64 } };
  const direct = { execution_mode: 'direct', recipient, provider: 'openai', model: 'fixture-model',
    endpoint_id, reader_view_id: 'rv_' + '1'.repeat(32) };
  // Even a previously valid, fully specified destination is now rejected.
  for (const stale of [direct, { mode: 'direct', execution_mode: undefined }, { mode: 'direct' },
    { recipient }, { provider: 'openai' }, { endpoint_id }, { model: 'fixture-model' }]) {
    const response = await post('/api/ai/annotate', { ...request, ...stale });
    assert.equal(response.ok, false);
    assert.match(response.error, /require the host agent/);
  }
  for (const mixed of [{ tray_ids: [tray.item.id] }, { auto_annotate: false }, { anchor_page: 1 }]) {
    assert.equal((await post('/api/ai/annotate', { ...request, ...mixed })).ok, false);
  }
  for (const path of ['/api/ai/graph', '/api/ai/knowledge-mastery', '/api/ai/knowledge-links']) {
    const res = await httpRequest(port, path, { 'x-pdf-reader-token': key, Origin: url }, { ...book, ...direct });
    assert.equal(res.status, 404, path);
  }
  assert.equal((await post('/api/graph/run', { ...book, op: 'start', mode: 'direct' })).ok, false);
  assert.deepEqual((await post('/api/ai/task-status', { doc: doc.id, active_only: false })).tasks, []);
  assert.deepEqual(sent, []);
  const [first, same] = await Promise.all([post('/api/ai/annotate', request), post('/api/ai/annotate', request)]);
  assert.equal(first.ok, true, first.error);
  assert.equal(first.execution_mode, 'mcp');
  assert.equal(first.status, 'queued');
  assert.equal(same.task_id, first.task_id);
  assert.equal(first.task.snapshot.input_mode, 'single_selection');
  assert.equal(first.task.snapshot.tray_items.length, 1);
  assert.equal(first.task.anchor_page, 2);
  assert.equal('single_destination' in first.task.snapshot, false);

  const host = spawnSync(py, ['-c', `
import base64, json, sys
sys.path.insert(0, 'server')
import mcp_server
tid, expected = sys.argv[1:]
metadata, image = mcp_server.pdf_current(task_id=tid)
assert 'Draft tray excerpt' not in metadata and 'Separate draft for chat' not in metadata
assert json.loads(metadata)['prompt'] == 'Explain the formula'
assert image.data == base64.b64decode(expected)
assert mcp_server.pdf_add_note(source_task_id=tid, begin_generation=True)['ok']
assert mcp_server.pdf_add_note(source_task_id=tid, comment='A complete answer')['ok']
assert mcp_server.pdf_add_note(source_task_id=tid, comment='Duplicate')['already_done']
`, first.task_id, TINY_PNG_B64], { cwd: ROOT, encoding: 'utf8', timeout: 20000,
    env: { ...process.env, PDF_READER_NOTES_DIR: notes, PDF_READER_RUN_DIR: runDir } });
  assert.equal(host.status, 0, host.stderr);
  assert.equal((await post('/api/ai/task-status', { doc: doc.id, id: first.task_id })).status, 'done');
  assert.deepEqual(await post('/api/tray/list', book), { ok: true, items: [tray.item], sig: tray.sig, tray_prompt: state.tray_prompt });
  const snapshot = await post('/api/doc', { doc: doc.id });
  assert.equal(snapshot.items.length, 1);
  assert.equal(snapshot.items[0].page, 2);
  assert.equal(snapshot.items[0].comment, 'A complete answer');

  // Replacing a file at the same path changes its edition, not its book ID.
  const replacement = join(root, 'new-edition.pdf');
  const makeReplacement = spawnSync(py, ['-c',
    'import sys,pymupdf; d=pymupdf.open(); d.new_page().insert_text((48,48), "Chapter 2"); d.save(sys.argv[1])',
    replacement], { encoding: 'utf8', timeout: 8000 });
  assert.equal(makeReplacement.status, 0, makeReplacement.stderr);
  renameSync(replacement, pdf);
  const { doc: second } = await post('/api/open', { path: pdf });
  assert.equal(second.id, book.doc);
  assert.notEqual(second.fp, book.fp);
  const newBook = { doc: second.id, fp: second.fp };
  const added = await post('/api/tray/add', { ...newBook, kind: 'selection', page: 1, quote: 'Second edition excerpt' });
  assert.equal(added.ok, true, added.error);
  const clear = await post('/api/tray/clear', { ...book, expected_sig: added.sig });
  assert.equal(clear.ok, false);
  assert.match(clear.error, /PDF changed/);
  const oldList = await post('/api/tray/list', book);
  assert.equal(oldList.ok, false);
  assert.equal('items' in oldList, false);
  const oldPoll = await post('/api/poll', { doc: book.doc, tray_fp: book.fp });
  assert.equal('traySig' in oldPoll || 'tray' in oldPoll, false);
  assert.deepEqual(await post('/api/tray/list', newBook), {
    ok: true, items: [added.item], sig: added.sig, tray_prompt: '',
  });
  assert.deepEqual(sent, []);
});

test('Python end-to-end MCP tool suite passes when PyMuPDF is available', (t) => {
  const py = findPython('mcp, pymupdf');
  if (!py) {
    t.skip('Python with mcp + pymupdf not installed in this environment');
    return;
  }

  const run = spawnSync(py, ['-m', 'unittest', 'discover', '-s', join(ROOT, 'tests'), '-v'], {
    encoding: 'utf-8',
    timeout: 180000,
  });
  assert.ifError(run.error);
  assert.equal(run.status, 0, `Python unittest failed:\n${run.stdout}\n${run.stderr}`);
});

test('agent submission refuses stale direct config and reuses a retry key on ambiguous failure', async (t) => {
  const { M1State, setAiConfig, setDoc } = await import('../sidecars/reader/modules/state.js');
  const { aiApi } = await import('../sidecars/reader/modules/api.js');
  const { startAiAnnotationTask } = await import('../sidecars/reader/modules/ai-annot.js');
  const { on } = await import('../sidecars/reader/modules/bus.js');
  globalThis.window = {};
  t.after(() => { delete globalThis.window; });
  setDoc({ id: 'book', fp: 'edition' });
  setAiConfig({ directAvailable: true, recipient: 'api.example.org', hostAgent: 'claude' });
  assert.equal(M1State.aiConfig.recipient, undefined);
  assert.equal(M1State.aiConfig.hostAgent, 'claude');
  const requests = [];
  const busy = [];
  t.after(on('ai:launching', (value) => busy.push(value)));
  t.mock.method(aiApi, 'annotate', async (_, body) => {
    requests.push(body);
    throw new Error('response lost');
  });
  const payload = { docId: 'book', fp: 'edition', prompt: 'Explain', taskId: 'tk_original',
    singleSelection: { kind: 'selection', page: 1, quote: 'A passage' }, delivery: { chat: null } };
  assert.equal(await startAiAnnotationTask({ ...payload, executionMode: 'direct' }), false);
  assert.equal(await startAiAnnotationTask({ ...payload, recipient: 'api.example.org' }), false);
  assert.deepEqual(requests, []);
  await startAiAnnotationTask(payload);
  await startAiAnnotationTask(payload);
  await startAiAnnotationTask({ ...payload, taskId: 'tk_other' });
  assert.deepEqual(busy, [true, false, true, false, true, false]);
  assert.equal(requests[0].execution_mode, 'mcp');
  assert.equal('recipient' in requests[0] || 'endpoint_id' in requests[0], false);
  assert.ok(requests[0].idempotency_key);
  assert.equal(requests[1].idempotency_key, requests[0].idempotency_key);
  assert.notEqual(requests[2].idempotency_key, requests[0].idempotency_key);
});

test('host delivery timeout does not retry or accept a late acknowledgement', async () => {
  const { sendQuestionToChat } = await import('../sidecars/reader/modules/question-delivery.js');
  let accept;
  let calls = 0;
  const agent = { sendMessage(text, id) {
    assert.equal(this, agent);
    assert.equal(text, 'test question');
    assert.equal(id, 'local-test');
    calls++;
    return new Promise(resolve => { accept = resolve; });
  } };
  const chat = { agent, id: 'local-test', send: agent.sendMessage };
  assert.equal(await sendQuestionToChat(chat, 'test question', 5), false);
  accept();
  await Promise.resolve();
  assert.equal(calls, 1);
  for (const result of [false, { ok: false }]) {
    assert.equal(await sendQuestionToChat({ ...chat, send: async () => result }, 'test question'), false);
  }
  assert.equal(await sendQuestionToChat({ ...chat, send: () => undefined }, 'test question'), true);
  assert.equal(await sendQuestionToChat({ ...chat, send: () => Promise.reject(new Error('offline')) }, 'test question'), false);
});

test('late tray polls cannot undo a selection or resurrect removed items', async () => {
  const { M1State, setDoc, setTray } = await import('../sidecars/reader/modules/state.js');
  setDoc({ id: 'window-a' });
  setTray([{ id: 'one', selected: false }], 'db:10');
  assert.equal(setTray([{ id: 'one', selected: true }], 'db:9'), false);
  assert.equal(M1State.trayItems[0].selected, false);
  setTray([], 'db:11');
  setTray([{ id: 'one' }], 'db:10');
  assert.deepEqual(M1State.trayItems, []);
  setDoc({ id: 'window-b' });
  assert.equal(setTray([{ id: 'two' }], 'db:1'), true);
});

test('stale tray response still restores the saved prompt without reverting materials', async (t) => {
  const { M1State, setDoc, setTray } = await import('../sidecars/reader/modules/state.js');
  const { trayApi } = await import('../sidecars/reader/modules/api.js');
  const { getTrayDraftState, refreshTray } = await import('../sidecars/reader/modules/tray.js');
  const book = { id: 'reopened', fp: 'current-edition' };
  const pending = [];
  t.mock.method(trayApi, 'list', () => new Promise(resolve => pending.push(resolve)));
  globalThis.document = { getElementById: () => null };
  t.after(() => { delete globalThis.document; });

  setDoc(book);
  const initial = refreshTray(book);
  assert.deepEqual(getTrayDraftState(), {});
  const materials = [{ id: 'newly-added', selected: true }];
  setTray(materials, 'db:2');
  pending[0]({ items: [], sig: 'db:1', tray_prompt: 'Previously saved draft' });
  assert.equal(await initial, true);
  assert.deepEqual(M1State.trayItems, materials);
  assert.equal(M1State.traySig, 'db:2');
  assert.deepEqual(getTrayDraftState(), {
    tray_prompt: 'Previously saved draft',
    tray_prompt_fp: book.fp,
  });

  // Item revisions do not order drafts, and a later read must not initialize twice.
  const subsequent = refreshTray(book);
  pending[1]({ items: materials, sig: 'db:2', tray_prompt: 'Older draft copy' });
  assert.equal(await subsequent, true);
  assert.equal(M1State.trayPrompt, 'Previously saved draft');
});

test('pending tray reads cannot replace a local edit or an intentional empty prompt', async (t) => {
  const { setDoc, setTrayPrompt } = await import('../sidecars/reader/modules/state.js');
  const { trayApi } = await import('../sidecars/reader/modules/api.js');
  const { getTrayDraftState, refreshTray } = await import('../sidecars/reader/modules/tray.js');
  globalThis.document = { getElementById: () => null };
  t.after(() => { delete globalThis.document; });
  let resolve;
  t.mock.method(trayApi, 'list', () => new Promise(done => { resolve = done; }));

  for (const [fp, text] of [['edition-with-edit', 'Newer local draft'], ['edition-with-empty', '']]) {
    const book = { id: 'edited-book', fp };
    setDoc(book);
    const initial = refreshTray(book);
    setTrayPrompt(text);
    resolve({ items: [], sig: 'db:1', tray_prompt: 'A previous draft' });
    assert.equal(await initial, true);
    assert.deepEqual(getTrayDraftState(), { tray_prompt: text, tray_prompt_fp: fp });
  }
});

test('tray refresh shares an in-flight request only within the same open edition', async (t) => {
  const { M1State, setDoc } = await import('../sidecars/reader/modules/state.js');
  const { trayApi } = await import('../sidecars/reader/modules/api.js');
  const { refreshTray } = await import('../sidecars/reader/modules/tray.js');
  const old = { id: 'book', fp: 'old' };
  const revised = { id: 'book', fp: 'new' };
  const pending = [];
  const mock = t.mock.method(trayApi, 'list', doc => new Promise(resolve => pending.push({ fp: doc.fp, resolve })));
  globalThis.document = { getElementById: () => null };
  t.after(() => { delete globalThis.document; });
  setDoc(old);
  const first = refreshTray(old);
  const repeat = refreshTray(old);
  assert.equal(mock.mock.callCount(), 1);
  setDoc(revised);
  const second = refreshTray(revised);
  assert.equal(mock.mock.callCount(), 2);
  const afterWrite = refreshTray(revised, { afterWrite: true });
  assert.equal(mock.mock.callCount(), 3);
  assert.deepEqual(pending.map(it => it.fp), ['old', 'new', 'new']);
  pending[1].resolve({ items: [{ id: 'before-write' }], sig: 'db:2', tray_prompt: 'Superseded prompt' });
  assert.equal(await second, false);
  assert.equal(M1State.trayPrompt, '');
  pending[2].resolve({ items: [{ id: 'current' }], sig: 'db:3', tray_prompt: 'New edition prompt' });
  assert.equal(await afterWrite, true);
  pending[0].resolve({ items: [{ id: 'obsolete' }], sig: 'db:9', tray_prompt: 'Discarded edition prompt' });
  assert.deepEqual(await Promise.all([first, repeat]), [false, false]);
  assert.deepEqual(M1State.trayItems, [{ id: 'current' }]);
  assert.equal(M1State.trayPrompt, 'New edition prompt');
});

test('a completed MCP replay never copies a stale instruction or restarts polling', async (t) => {
  const { M1State, setDoc } = await import('../sidecars/reader/modules/state.js');
  const { aiApi } = await import('../sidecars/reader/modules/api.js');
  const { startAiAnnotationTask } = await import('../sidecars/reader/modules/ai-annot.js');
  const copies = [];
  const focused = [];
  globalThis.window = { __pdfReaderBridge: {
    copyText: text => copies.push(text),
    focusAnnotation: id => focused.push(id),
  } };
  t.after(() => { delete globalThis.window; });
  setDoc({ id: 'replayed' });
  t.mock.method(aiApi, 'annotate', async () => ({
    execution_mode: 'mcp',
    task: { id: 'tk_done', doc_id: 'replayed', execution_mode: 'mcp', status: 'done', result_note_id: 'n1' },
  }));
  await startAiAnnotationTask({ docId: 'replayed', key: 'test-replayed',
    singleSelection: { kind: 'selection', page: 1, quote: 'A passage' }, delivery: { chat: null } });
  assert.equal(M1State.activeTask, null);
  assert.deepEqual(copies, []);
  assert.deepEqual(focused, ['n1']);
});

test('an older reader poll cannot revive a completed or cancelled annotation', async t => {
  const { M1State, setDoc } = await import('../sidecars/reader/modules/state.js');
  const { aiApi } = await import('../sidecars/reader/modules/api.js');
  const { startAiAnnotationTask, syncActiveTasksFromPoll } = await import('../sidecars/reader/modules/ai-annot.js');
  globalThis.window = {};
  t.after(() => { setDoc(null); delete globalThis.window; });
  setDoc({ id: 'late-poll', fp: 'edition' });
  let terminal;
  t.mock.method(aiApi, 'annotate', async () => ({ task: terminal }));
  for (const status of ['done', 'cancelled']) {
    terminal = { id: 'mcp-' + status, doc_id: 'late-poll', source_fp: 'edition', status,
      target_mode: 'pdf_annotation', execution_mode: 'mcp' };
    assert.equal(await startAiAnnotationTask({ docId: 'late-poll', key: terminal.id,
      singleSelection: { kind: 'selection', page: 1, quote: 'A passage' }, delivery: { chat: null } }), true);
    assert.equal(M1State.activeTask, null);
    syncActiveTasksFromPoll([{ ...terminal, status: 'streaming', updated_at: new Date().toISOString(),
      expires_at: Date.now() / 1000 + 60 }]);
    assert.equal(M1State.activeTask, null);
  }
});

test('map orders prerequisites and treats examples as weak evidence without changing learning progress', async () => {
  const { ranks, candidates, lookup } = await import('../sidecars/reader/modules/knowledge.js');
  const nodes = ['b','a','c'].map(id => ({ id }));
  const edges = [
    { source: 'a', target: 'b', relation: 'requires' },
    { source: 'b', target: 'c', relation: 'requires' },
    { source: 'c', target: 'a', relation: 'related' },
  ];
  assert.equal(ranks(nodes, edges).get('c'), 2);
  const pages = [
    { page: 1, text: '例如梯度下降可用于这里。' },
    { page: 2, text: '梯度下降是指沿负梯度更新参数的方法。' },
    { page: 3, text: 'Gradient descent is defined as an optimization method.' },
    { page: 4, text: '我们认为，反馈的延迟影响学习。' },
  ];
  const cards = candidates(pages);
  assert.ok(cards.some(n => n.name === '梯度下降' && n.page === 2));
  assert.ok(cards.some(n => n.origin === 'author'));
  assert.ok(!cards.some(n => n.page === 1));
  const evidence = lookup(pages, { name: '梯度下降', aliases: 'gradient descent' });
  assert.deepEqual(evidence.map(h => h.page), [2, 3, 1]);
  assert.equal(evidence.at(-1).role, 'passing');
  assert.equal(lookup([{ page: 1, text: 'C++' }], { name: 'C++' }).length, 1);
  assert.equal(lookup([{ page: 1, text: 'apple' }], { name: 'app' }).length, 0);
});

test('page groups are contiguous, bounded and independent of text, OCR or printed labels', async () => {
  const { pdfPageGroups } = await import('../sidecars/reader/modules/book-index.js');
  assert.deepEqual(pdfPageGroups(0), []);
  assert.deepEqual(pdfPageGroups(1), [{ first: 1, last: 1, label: 'PDF 1' }]);
  for (const total of [2, 10, 11, 20, 21, 40, 41, 100, 1999, 2000, 2001, 900_000]) {
    const groups = pdfPageGroups(total);
    assert.ok(groups.length > 0 && groups.length <= 100);
    let cursor = 1;
    for (const { first, last } of groups) {
      assert.equal(first, cursor);
      assert.ok(first <= last && last <= total);
      cursor = last + 1;
    }
    assert.equal(cursor, total + 1);
  }
});

test('index joins native text and fresh OCR without losing evidence or mixing ranges', async () => {
  const { collectIndex } = await import('../sidecars/reader/modules/book-index.js');
  const box = [0.2, 0.15, 0.5, 0.1];
  const blank = { blocks: [], text: '' };
  const rows = [
    { page: 2, text: '1.2 梯度下降', status: 'text', ocr: blank },
    { page: 4, text: 'Header', status: 'text', ocr: { blocks: [
      { text: '梯度下降是指迭代优化参数。', bbox: box },
    ], text: '梯度下降是指迭代优化参数。' } },
    { page: 5, text: '', status: 'empty', ocr: blank },
    { page: 7, text: '', status: 'failed', ocr: blank },
    { page: 8, text: 'For example, gradient descent is applied here.', status: 'text', ocr: blank },
  ];
  const collect = node => collectIndex({ total: 8, indexed: 5 }, node,
    async first => rows.filter(r => r.page >= first).slice(0, 1), () => true);
  const suggestions = await collect(null);
  assert.equal(suggestions.results.length, 1);
  assert.equal(suggestions.results[0].source, 'OCR');
  assert.deepEqual(suggestions.results[0].bbox, box);
  assert.deepEqual(suggestions.empty, [5]);
  assert.deepEqual(suggestions.failed, [7]);
  const hits = await collect({ name: '梯度下降', aliases: 'gradient descent' });
  assert.deepEqual(hits.results.map(h => h.page), [4, 2, 8]);
  assert.equal(hits.results[0].role, 'definition');
  assert.equal(hits.results.at(-1).role, 'passing');
});

test('evidence review checks saved excerpts independently of ranking and keeps snapshots intact', async () => {
  const { collectIndex } = await import('../sidecars/reader/modules/book-index.js');
  const bbox = [0.2, 0.15, 0.5, 0.1];
  const evidence = [
    { page: 1, quote: 'Alpha example' },
    { page: 1, quote: 'Alpha is defined as X', bbox },
    { page: 1, quote: 'Alpha old' },
    { page: 2, quote: 'Alpha elsewhere' },
  ];
  const original = structuredClone(evidence);
  const block = { text: 'Alpha is defined as X', bbox: [0.4, 0.15, 0.5, 0.1] };
  const read = () => collectIndex({ total: 2, indexed: 1 }, { name: 'Alpha', evidence },
    async () => [{ page: 1, text: 'Alpha   example', ocr: { blocks: [block], text: block.text } }], () => true);
  const report = await read();
  assert.equal(report.results[0].quote, block.text);
  assert.deepEqual(report.reviews.map(r => r.reason), ['position', 'missing', 'unindexed']);
  block.bbox = [0.20001, 0.15, 0.5, 0.1];
  assert.deepEqual((await read()).reviews.map(r => r.reason), ['missing', 'unindexed']);
  block.text = 'No match';
  assert.equal((await read()).reviews[0].reason, 'missing');
  assert.deepEqual(evidence, original);
});

test('review offers OCR regions outside ranked results and distinguishes failed extraction', async () => {
  const { collectIndex } = await import('../sidecars/reader/modules/book-index.js');
  const pin = { page: 1, quote: 'Alpha', bbox: [0, 0, 0.2, 0.3] };
  const block = { text: 'Alpha', bbox: [0.1, 0, 0.2, 0.3] };
  const rows = [
    { page: 1, text: 'Alpha is defined as X', ocr: { blocks: [block], text: 'Alpha' } },
    { page: 2, status: 'failed', ocr: { blocks: [], text: '' } },
    { page: 3, status: 'failed', ocr: { blocks: [block], text: '' } },
  ];
  const node = { name: 'Alpha', evidence: [pin, { ...pin, page: 2 }, { ...pin, page: 3 }] };
  const collect = () => collectIndex({ total: 3, indexed: 3 }, node, async () => rows, () => true);
  for (const text of ['Alpha is defined as X', 'Alpha']) {
    rows[0].text = text;
    const report = await collect();
    assert.equal(report.results[0].source, 'PDF');
    assert.deepEqual(report.failed, [2]);
    assert.deepEqual(report.reviews.map(r => r.reason), ['position', 'unreadable', 'position']);
    assert.deepEqual(report.reviews[0].regions.map(r => r.bbox), [block.bbox]);
  }
});

test('focus groups direct neighbors with one card per concept and preserves direction', async () => {
  const { neighborhood } = await import('../sidecars/reader/modules/knowledge.js');
  const groups = neighborhood([
    { source: 'a', target: 'b', relation: 'requires' },
    { source: 'b', target: 'a', relation: 'related' },
    { source: 'b', target: 'c', relation: 'requires' },
    { source: 'd', target: 'b', relation: 'contrasts' },
    { source: 'e', target: 'd', relation: 'related' },
  ], 'b');
  assert.equal(groups.size, 3);
  assert.deepEqual(['a', 'c', 'd'].map(id => groups.get(id).side), [-1, 1, 0]);
  assert.equal(groups.get('a').links.length, 2);
});

test('only live annotation generation lights the beacon', async () => {
  const { isGeneratingAnnotation } = await import('../sidecars/reader/modules/ai-annot.js');
  const now = Date.now();
  const book = { id: 'book', fp: 'edition' };
  const task = {
    target_mode: 'pdf_annotation', execution_mode: 'mcp', status: 'streaming',
    doc_id: book.id, source_fp: book.fp, expires_at: now / 1000 + 3600,
    updated_at: new Date(now).toISOString(),
  };
  const lit = patch => isGeneratingAnnotation({ ...task, ...patch }, book, now);
  assert.equal(lit({}), true);
  for (const status of ['queued', 'thinking', 'anchoring', 'writing', 'done', 'error', 'expired', 'cancelled', 'document_changed']) {
    assert.equal(lit({ status }), false, status);
  }
  for (const patch of [{ stalled: true }, { target_mode: 'chat_handoff' }, { doc_id: 'other' },
    { source_fp: 'other' }, { expires_at: 1 }]) {
    assert.equal(lit(patch), false);
  }
  assert.equal(lit({ updated_at: new Date(now - 600000).toISOString() }), true, 'MCP drafts have no progress heartbeat');
  assert.equal(lit({ execution_mode: 'direct', lease_expires_at: now / 1000 + 5 }), true);
  assert.equal(lit({ execution_mode: 'direct', lease_expires_at: 1 }), false);
});
