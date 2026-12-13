/**
 * Node.js test suite (`npm test` / `node --test`) for `@aludel/pdf-reader` v2.
 *
 * Verifies:
 *   1. All 18 MCP tools and their explicit 4-hint annotations across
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
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { MAX_PNG_BYTES, PdfUploads, requestBodyLimit } from '../sidecars/reader/transfers.mjs';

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
    const saved = path === '/api/state' ? join(runDir, 'context_capture.png')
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
        res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString('utf-8') }));
      },
    );
    req.on('error', reject);
    if (body !== null) req.write(body);
    req.end();
  });
}

test('manifest.json and server/mcp_server.py declare all 18 tools with 4 boolean hints', () => {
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
  for (const mod of ['chatgpt_mcp', 'mcp_server', 'pdf_store', 'pdf_db', 'pdf_knowledge', 'pdf_project', 'pdf_layout', 'pdf_export', 'pdf_appendix', 'pdf_index', 'pdf_graph', 'pdf_ocr_mac']) {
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
  assert.match(agentRules, /snapshot\.\n\nOnly when no snapshot was requested/);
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
  assert.match(registered[0].content, /pdf_search/);
  assert.match(registered[1].content, /pdf_graph_batch/);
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
    assert.deepEqual(readdirSync(run).sort(), [live, unrelated].sort());
  } finally {
    rmSync(tmp, { recursive: true, force: true });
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
      doc: doc.id,
      id: trayItem.id,
      selected: true,
      expected_sig: JSON.parse(trayAddRes.body).sig,
    });
    assert.equal(trayUpdRes.status, 200, trayUpdRes.body);
    const stale = await httpRequest(port, '/api/tray/update', headers, {
      doc: doc.id, id: trayItem.id, selected: false, expected_sig: JSON.parse(trayAddRes.body).sig,
    });
    assert.match(stale.body, /tray changed/);
    const staleRemove = await httpRequest(port, '/api/tray/remove', headers, {
      doc: doc.id, id: trayItem.id, expected_sig: JSON.parse(trayAddRes.body).sig,
    });
    assert.match(staleRemove.body, /tray changed/);
    const unsignedRemove = await httpRequest(port, '/api/tray/remove', headers, {
      doc: doc.id, id: trayItem.id,
    });
    assert.equal(JSON.parse(unsignedRemove.body).ok, false);
    assert.match(unsignedRemove.body, /tray version is required/);

    const handoffRes = await httpRequest(port, '/api/tray/handoff', headers, {
      doc: doc.id, fp: doc.fp,
      prompt: 'Explain attention',
    });
    assert.equal(handoffRes.status, 200, handoffRes.body);
    const handoffData = JSON.parse(handoffRes.body);
    assert.ok(handoffData.handoff_id && handoffData.handoff_id.startsWith('ho_'));

    const aiCfgRes = await httpRequest(port, '/api/ai/config', headers, {});
    assert.equal(aiCfgRes.status, 200, aiCfgRes.body);
    const cfg = JSON.parse(aiCfgRes.body);
    assert.equal(cfg.directAvailable, true);
    assert.equal(cfg.recipient, 'api.deepseek.com');
    assert.equal(cfg.provider, 'deepseek');
    assert.ok(!aiCfgRes.body.includes('test-only'));

    // Even a configured gateway must never infer consent from an API key.

    for (const recipient of [undefined, '', 'other.example']) {
      const rejected = await httpRequest(port, '/api/ai/annotate', headers, {
        doc: doc.id, execution_mode: 'direct', recipient,
      });
      assert.match(rejected.body, /recipient unavailable or changed/);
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

    const trayClearRes = await httpRequest(port, '/api/tray/clear', headers, { doc: doc.id });
    assert.equal(trayClearRes.status, 200, trayClearRes.body);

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

test('single annotation HTTP route confirms direct destination and sends only its frozen crop', async t => {
  const py = findPython('pymupdf, pydantic');
  if (!py) {
    t.skip('Python with pymupdf + pydantic not available in this environment');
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
  const paths = [];
  let sawInFlight;
  const inFlight = new Promise(resolve => { sawInFlight = resolve; });
  const provider = http.createServer(async (req, res) => {
    let json = '';
    for await (const chunk of req) json += chunk;
    sent.push(JSON.parse(json));
    paths.push(req.url);
    if (sent.length === 1) {
      res.writeHead(503).end('Fixture temporarily unavailable');
    } else if (sent.length === 3) {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write('data: {"choices":[{"delta":{"content":"Unfinished"},"finish_reason":null}]}\n\n');
      sawInFlight(res);
    } else {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' }).end(
        'data: {"choices":[{"delta":{"content":"A complete answer"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
    }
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
  const state = { doc: doc.id, page: 1, tray_prompt: 'Separate draft for chat' };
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
  assert.equal(JSON.parse(readFileSync(join(runDir, 'state.json'), 'utf8')).question_flows, 2);
  const tray = await post('/api/tray/add', { ...book, kind: 'selection', page: 1, quote: 'Draft tray excerpt' });
  assert.equal(tray.ok, true);
  const cfg = await post('/api/ai/config', {});
  const endpoint = 'http://' + recipient + '/reviewed/v1/chat/completions';
  const endpoint_id = createHash('sha256').update(endpoint).digest('hex');
  const staleEndpoint = createHash('sha256').update(endpoint.replace('/reviewed/', '/old/')).digest('hex');
  assert.equal(cfg.endpoint_label, endpoint);
  assert.equal(cfg.endpoint_id, endpoint_id);
  const reader_view_id = 'rv_' + '1'.repeat(32);
  const request = { ...book, execution_mode: 'direct', idempotency_key: 'direct-crop-key',
    recipient, provider: 'openai', model: 'fixture-model', endpoint_id, reader_view_id, prompt: 'Explain the formula',
    single_selection: { kind: 'area', page: 2, bbox: [.1, .2, .3, .4],
      image_data_url: 'data:image/png;base64,' + TINY_PNG_B64 } };
  for (const mixed of [{ model: 'unconfirmed-model' }, { endpoint_id: staleEndpoint }, { endpoint_id: undefined },
    { tray_ids: [tray.item.id] }, { auto_annotate: false }]) {
    assert.equal((await post('/api/ai/annotate', { ...request, ...mixed })).ok, false);
  }
  assert.equal(sent.length, 0);
  // Simulate a gateway stopped after SQLite commit, before it claimed a provider call.
  // Seed via the actual worker protocol; the new gateway receives only the same UI key.
  const queued = spawnSync(py, [join(ROOT, 'server', 'pdf_store.py'), '--stdio-worker'], {
    input: JSON.stringify({ id: 1, method: 'ai_task_create', params: { ...request,
      owner_id: 'departed-gateway', single_destination: JSON.stringify([cfg.provider, cfg.recipient, cfg.model, endpoint_id]) } }) + '\n',
    env: { ...process.env, PDF_READER_NOTES_DIR: notes, PDF_READER_RUN_DIR: runDir },
    encoding: 'utf-8', timeout: 8000,
  });
  assert.equal(queued.status, 0, queued.stderr);
  const saved = JSON.parse(queued.stdout).result.task;
  assert.equal(saved.status, 'queued');
  assert.equal(saved.owner_id, null);
  const [first, same] = await Promise.all([post('/api/ai/annotate', request), post('/api/ai/annotate', request)]);
  assert.equal(first.task_id, saved.id);
  assert.equal(first.ok, true, first.error);
  assert.equal(same.task_id, first.task_id);
  assert.equal(first.task.snapshot.input_mode, 'single_selection');
  assert.equal(first.task.snapshot.tray_items.length, 1);
  assert.equal(first.task.anchor_page, 2);

  async function waitForTerminal(id) {
    const deadline = Date.now() + 4000;
    while (Date.now() < deadline) {
      const result = await post('/api/ai/task-status', { doc: doc.id, id });
      if (['error', 'done', 'cancelled'].includes(result.status)) return result;
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    assert.fail('Direct task did not settle');
  }
  assert.equal((await waitForTerminal(first.task_id)).status, 'error');
  assert.equal(sent.length, 1);
  const retry = await post('/api/ai/annotate', { ...request, idempotency_key: 'direct-crop-retry', retry_of: first.task_id });
  assert.equal(retry.ok, true, retry.error);
  assert.equal((await waitForTerminal(retry.task_id)).status, 'done');
  assert.equal(sent.length, 2);
  assert.deepEqual(sent[0], sent[1]);
  assert.equal(sent[0].model, request.model);
  const [text, image] = sent[0].messages[0].content;
  assert.match(text.text, /Explain the formula/);
  assert.doesNotMatch(text.text, /Draft tray excerpt|Separate draft for chat/);
  assert.equal(image.image_url.url, request.single_selection.image_data_url);
  assert.deepEqual(await post('/api/tray/list', book), { ok: true, items: [tray.item], sig: tray.sig, tray_prompt: state.tray_prompt });
  const snapshot = await post('/api/doc', { doc: doc.id });
  assert.equal(snapshot.items.length, 1);
  assert.equal(snapshot.items[0].page, 2);
  assert.equal(snapshot.items[0].comment, 'A complete answer');

  const pending = await post('/api/ai/annotate', { ...request, idempotency_key: 'switch-doc-during-request' });
  assert.equal(pending.ok, true, pending.error);
  const unfinished = await Promise.race([inFlight, new Promise((_, reject) =>
    setTimeout(() => reject(new Error('Provider did not start')), 4000).unref())]);
  assert.equal((await post('/api/ai/revoke-view', { ...book, reader_view_id })).ok, true);
  unfinished.end('data: {"choices":[{"delta":{"content":"Late"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
  assert.equal((await waitForTerminal(pending.task_id)).status, 'cancelled');
  assert.equal((await post('/api/ai/annotate', { ...request, idempotency_key: 'revoked-late-submit' })).ok, false);
  assert.equal((await post('/api/doc', { doc: doc.id })).items.length, 1);
  assert.deepEqual(paths, Array(3).fill('/reviewed/v1/chat/completions'));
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

test('AI submission keeps its recipient and reuses the key on an ambiguous failure', async (t) => {
  const { M1State, setAiConfig, setDoc } = await import('../sidecars/reader/modules/state.js');
  const { aiApi } = await import('../sidecars/reader/modules/api.js');
  const { startAiAnnotationTask } = await import('../sidecars/reader/modules/ai-annot.js');
  const { on } = await import('../sidecars/reader/modules/bus.js');
  globalThis.window = {};
  t.after(() => { delete globalThis.window; });
  setDoc({ id: 'book' });
  setAiConfig({ directAvailable: true, recipient: 'api.example.org' });
  assert.equal(M1State.aiConfig.recipient, 'api.example.org');
  const requests = [];
  const busy = [];
  t.after(on('ai:launching', (value) => busy.push(value)));
  t.mock.method(aiApi, 'annotate', async (_, body) => {
    requests.push(body);
    throw new Error('response lost');
  });
  const payload = { docId: 'book', recipient: M1State.aiConfig.recipient, executionMode: 'direct' };
  await startAiAnnotationTask(payload);
  await startAiAnnotationTask(payload);
  await startAiAnnotationTask({ ...payload, prompt: 'changed' });
  assert.deepEqual(busy, [true, false, true, false, true, false]);
  assert.equal(requests[0].recipient, 'api.example.org');
  assert.ok(requests[0].idempotency_key);
  assert.equal(requests[1].idempotency_key, requests[0].idempotency_key);
  assert.notEqual(requests[2].idempotency_key, requests[0].idempotency_key);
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
  await startAiAnnotationTask({ docId: 'replayed' });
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
  for (const mode of ['direct', 'mcp']) {
    for (const status of ['done', 'cancelled']) {
      terminal = { id: mode + status, doc_id: 'late-poll', source_fp: 'edition', status,
        target_mode: 'pdf_annotation', execution_mode: mode };
      await startAiAnnotationTask({ docId: 'late-poll', executionMode: mode });
      assert.equal(M1State.activeTask, null);
      syncActiveTasksFromPoll([{ ...terminal, status: 'streaming', updated_at: new Date().toISOString(),
        expires_at: Date.now() / 1000 + 60, lease_expires_at: Date.now() / 1000 + 60 }]);
      assert.equal(M1State.activeTask, null);
    }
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
