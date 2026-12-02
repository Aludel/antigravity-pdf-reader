/**
 * Node.js test suite (`npm test` / `node --test`) for `@aludel/pdf-reader`.
 *
 * Verifies:
 *   1. All 11 MCP tools (`pdf_current`, `pdf_open`, `pdf_read`, `pdf_search`,
 *      `pdf_outline`, `pdf_page_image`, `pdf_notes`, `pdf_add_note`,
 *      `pdf_edit_note`, `pdf_save_answer`, `pdf_export_notes`) and their
 *      explicit 4-hint annotations across `server/mcp_server.py` and `manifest.json`.
 *   2. Storage & Markdown rendering parity (`sidecars/reader/lib/store.mjs` vs `server/mcp_server.py`).
 *   3. Standalone HTTP reader startup self-test (`sidecars/reader/main.mjs --standalone --self-test`).
 *   4. DeepSeek Harness (`dsh`) Cordis plugin entry (`integrations/deepseek-harness/index.mjs`).
 *   5. Python `unittest` suite (`tests/test_mcp_server.py`) when Python + dependencies are installed.
 */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..');

const EXPECTED_TOOLS = [
  'pdf_current',
  'pdf_open',
  'pdf_read',
  'pdf_search',
  'pdf_outline',
  'pdf_page_image',
  'pdf_notes',
  'pdf_add_note',
  'pdf_edit_note',
  'pdf_save_answer',
  'pdf_export_notes',
];

const REQUIRED_HINTS = [
  'readOnlyHint',
  'destructiveHint',
  'idempotentHint',
  'openWorldHint',
];

test('manifest.json and server/mcp_server.py declare all 11 tools with 4 boolean hints', () => {
  const manifest = JSON.parse(readFileSync(join(ROOT, 'manifest.json'), 'utf-8'));
  const manifestToolNames = manifest.tools.map((t) => t.name);
  assert.deepEqual(manifestToolNames, EXPECTED_TOOLS);

  const pySource = readFileSync(join(ROOT, 'server', 'mcp_server.py'), 'utf-8');
  for (const toolName of EXPECTED_TOOLS) {
    const fnPattern = new RegExp(
      `@mcp\\.tool\\(\\s*annotations=\\{([\\s\\S]*?)\\}\\s*\\)\\s*def\\s+${toolName}\\b`,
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

test('PRIVACY.md, SECURITY.md, LICENSE, and pyproject.toml exist and match version', () => {
  const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf-8'));
  const plugin = JSON.parse(readFileSync(join(ROOT, 'plugin.json'), 'utf-8'));
  const manifest = JSON.parse(readFileSync(join(ROOT, 'manifest.json'), 'utf-8'));
  assert.equal(pkg.version, plugin.version);
  assert.equal(pkg.version, manifest.version);

  for (const doc of ['PRIVACY.md', 'SECURITY.md', 'LICENSE', 'README.md', 'pyproject.toml', 'server.json']) {
    assert.ok(existsSync(join(ROOT, doc)), `${doc} should exist`);
  }

  const serverJson = JSON.parse(readFileSync(join(ROOT, 'server.json'), 'utf-8'));
  assert.equal(serverJson.name, pkg.mcpName);
  assert.equal(serverJson.version, pkg.version);
  assert.ok(serverJson.description.length <= 100, 'MCP Registry description must be <= 100 chars');
  for (const p of serverJson.packages) {
    assert.equal(p.version, pkg.version);
  }
  const readme = readFileSync(join(ROOT, 'README.md'), 'utf-8');
  assert.ok(readme.includes(`mcp-name: ${serverJson.name}`), 'README.md must include mcp-name marker for PyPI verification');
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
  assert.equal(registered.length, 1);
  assert.equal(registered[0].name, 'pdf-reader');
  assert.match(registered[0].content, /pdf_search/);
});

test('standalone reader HTTP server starts on 127.0.0.1 and passes --self-test', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'pdf-reader-standalone-'));
  try {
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
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('Node store.mjs and Python mcp_server.py render identical Markdown output', async (t) => {
  const tmp = mkdtempSync(join(tmpdir(), 'pdf-reader-parity-'));
  try {
    process.env.PDF_READER_NOTES_DIR = join(tmp, 'notes');
    const store = await import(`../sidecars/reader/lib/store.mjs?t=${Date.now()}`);

    const samplePayload = {
      now: '2026-12-02T11:00:00+08:00',
      user: 'Summary note preserved across syncs.',
      doc: {
        id: 'a1b2c3d4e5f6',
        name: 'attention.pdf',
        title: 'Attention Paper',
        path: '/tmp/attention.pdf',
        pages: 12,
      },
      items: [
        {
          id: 'hl_20261202_110000_aa11',
          kind: 'highlight',
          page: 3,
          color: 'yellow',
          quote: 'Scaled Dot-Product Attention',
          comment: 'Key mechanism',
          rects: [[0.1, 0.2, 0.5, 0.03]],
          created_at: '2026-12-02T11:00:00+08:00',
        },
        {
          id: 'nt_20261202_110100_bb22',
          kind: 'note',
          page: 3,
          comment: 'Compare complexity with recurrent layers.',
          rects: [],
          created_at: '2026-12-02T11:01:00+08:00',
        },
        {
          id: 'qa_20261202_110200_cc33',
          kind: 'qa',
          page: 4,
          quote: 'MultiHead(Q, K, V)',
          question: 'Why multiple heads?',
          answer: 'Each head attends to a distinct representation subspace.',
          answer_status: 'done',
          rects: [],
          created_at: '2026-12-02T11:02:00+08:00',
        },
      ],
    };

    const nodeMd = store.renderMarkdown(
      samplePayload.doc,
      samplePayload.items,
      samplePayload.user,
      new Date(samplePayload.now),
    );

    const payloadPath = join(tmp, 'payload.json');
    writeFileSync(payloadPath, JSON.stringify(samplePayload), 'utf-8');

    const pyCandidates = ['/opt/miniconda3/bin/python3', '/opt/homebrew/bin/python3', 'python3'];
    const py = pyCandidates.find((bin) => {
      const check = spawnSync(bin, ['-c', 'import pydantic'], { stdio: 'ignore', timeout: 3000 });
      return check.status === 0;
    });
    if (!py) {
      t.skip('Python with pydantic not available in this environment');
      return;
    }

    const pyRender = spawnSync(py, [join(ROOT, 'server', 'mcp_server.py'), '--render-json', payloadPath], {
      encoding: 'utf-8',
      timeout: 8000,
    });
    assert.equal(pyRender.status, 0, pyRender.stderr);
    assert.equal(pyRender.stdout, nodeMd);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('Python end-to-end MCP tool suite passes when PyMuPDF is available', (t) => {
  const pyCandidates = ['/opt/miniconda3/bin/python3', '/opt/homebrew/bin/python3', 'python3'];
  const py = pyCandidates.find((bin) => {
    const check = spawnSync(bin, ['-c', 'import mcp, pymupdf'], { stdio: 'ignore', timeout: 4000 });
    return check.status === 0;
  });
  if (!py) {
    t.skip('Python with mcp + pymupdf not installed in this environment');
    return;
  }

  const run = spawnSync(py, ['-m', 'unittest', 'discover', '-s', join(ROOT, 'tests'), '-v'], {
    encoding: 'utf-8',
    timeout: 30000,
  });
  assert.equal(run.status, 0, `Python unittest failed:\n${run.stdout}\n${run.stderr}`);
});
