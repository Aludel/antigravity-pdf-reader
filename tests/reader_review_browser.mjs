// Standalone UI regression check: Playwright + PyMuPDF, no real OCR or AI.
// Run from the repository root: node tests/reader_review_browser.mjs
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const { chromium } = createRequire(import.meta.url)('playwright');
const root = mkdtempSync(join(tmpdir(), 'reader-ui-review-'));
const pdf = join(root, 'Two pages.pdf');
const python = process.env.PDF_READER_PYTHON || 'python3';
let server, browser;

try {
  execFileSync(python, ['-c', [
    'import pymupdf, sys',
    'doc = pymupdf.open()',
    'doc.new_page().insert_text((72, 72), "First sample page")',
    'doc.new_page().insert_text((72, 72), "Second sample page")',
    'doc.save(sys.argv[1])',
  ].join('\n'), pdf]);
  server = spawn(process.execPath, ['sidecars/reader/main.mjs', '--standalone'], {
    env: { ...process.env, PDF_READER_PYTHON: python, PDF_READER_NOTES_DIR: join(root, 'notes'),
      PDF_READER_RUN_DIR: join(root, 'run'), PDF_READER_HOST: 'standalone',
      PDF_READER_AI_PROVIDER: 'disabled', OPENAI_API_KEY: '', ANTHROPIC_API_KEY: '', GEMINI_API_KEY: '', DEEPSEEK_API_KEY: '' },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  const [output] = await once(server.stdout, 'data', { signal: AbortSignal.timeout(10_000) });
  const url = String(output).match(/http:\/\/127\.0\.0\.1:\d+/)[0] + '/?file=' + encodeURIComponent(pdf);
  browser = await chromium.launch();
  const errors = [];
  async function open(options) {
    const page = await browser.newPage({ ...options, locale: 'en-US', reducedMotion: 'reduce' });
    page.setDefaultTimeout(8_000);
    page.on('pageerror', e => errors.push(e.message));
    await page.goto(url);
    await page.waitForFunction(() => window.__pdfReaderBridge?.itemsReady);
    return page;
  }
  const at = (page, number) => page.waitForFunction(n => window.__pdfReaderBridge.page === n, number);
  async function jump(page, number) {
    await page.locator('#page-input').fill(String(number));
    await page.locator('#page-input').press('Enter');
    await at(page, number);
  }

  const mobile = await open({ viewport: { width: 390, height: 810 }, isMobile: true, hasTouch: true });
  await at(mobile, 1);
  await jump(mobile, 2);
  assert.equal(await mobile.locator('#btn-back').isVisible(), false);
  await mobile.locator('#btn-more').tap();
  assert.match(await mobile.locator('#mi-jump-back').innerText(), /Back to p\. 1/);
  await mobile.locator('#mi-jump-back').tap();
  await at(mobile, 1);
  await mobile.locator('#btn-more').tap();
  await mobile.locator('#mi-jump-forward').tap();
  await at(mobile, 2);
  await mobile.close();

  const page = await open({ viewport: { width: 1280, height: 820 } });
  await page.locator('#btn-more').click();
  assert.equal(await page.locator('#mi-jump-back').isVisible(), false);
  await page.locator('#btn-more').click();
  await page.locator('#btn-page-note').click();
  await page.waitForFunction(() => !document.querySelector('#ns-textarea').disabled && !!window.katex);
  const preview = page.locator('#ns-preview');
  await page.locator('#ns-textarea').fill('[Paper](https://example.org/notes');
  assert.equal(await preview.innerText(), '[Paper](https://example.org/notes');
  await page.locator('#ns-textarea').fill('[A\\_1](https://example.org/notes)');
  assert.equal(await preview.locator('a').innerText(), 'A_1');
  await page.locator('#ns-textarea').fill('$$\na\n> b\n$$');
  assert.equal(await preview.locator('annotation').textContent(), 'a\n> b');
  assert.equal(await preview.locator('blockquote, .katex-error').count(), 0);
  await page.locator('#ns-textarea').fill('');

  await page.evaluate(async () => {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 24;
    const bridge = window.__pdfReaderBridge;
    await bridge.saveItem({ kind: 'area', page: 2, rects: [[0.35, 0.35, 0.3, 0.2]], color: 'yellow' },
      canvas.toDataURL('image/png').split(',')[1]);
    bridge.afterItemsChanged();
    const create = URL.createObjectURL.bind(URL);
    const revoke = URL.revokeObjectURL.bind(URL);
    window.reviewThumbnails = { created: 0, active: new Set() };
    URL.createObjectURL = blob => {
      const url = create(blob);
      if (blob.type === 'image/png') {
        window.reviewThumbnails.created++;
        window.reviewThumbnails.active.add(url);
      }
      return url;
    };
    URL.revokeObjectURL = url => {
      window.reviewThumbnails.active.delete(url);
      revoke(url);
    };
  });
  let calls = 0;
  let release;
  const pending = [];
  await page.route('**/api/capture', async route => {
    calls++;
    const response = await route.fetch();
    pending.push(() => route.fulfill({ response }));
    release?.();
  });
  const waitCapture = async () => {
    if (!pending.length) {
      await new Promise((resolve, reject) => {
        const timeout = setTimeout(() => reject(new Error('No capture request arrived')), 8_000);
        release = () => { clearTimeout(timeout); resolve(); };
      });
    }
    release = null;
    return pending.shift();
  };
  await page.locator('#ns-mode-overview').click();
  const firstCapture = await waitCapture();
  const nextPage = await page.evaluate(() => window.__pdfReaderBridge.page === 1 ? 2 : 1);
  await jump(page, nextPage);
  await firstCapture();
  await page.locator('#ns-overview img').waitFor();
  assert.equal(calls, 1, 'only one fetch even though the overview rerendered');
  await page.locator('#ns-close').click();
  assert.equal(await page.evaluate(() => window.reviewThumbnails.active.size), 0);
  await page.locator('#btn-page-note').click();
  await page.locator('#ns-mode-overview').click();
  const secondCapture = await waitCapture();
  await page.locator('#ns-close').click();
  await secondCapture();
  await page.waitForFunction(() => window.reviewThumbnails.created === 2);
  assert.equal(await page.evaluate(() => window.reviewThumbnails.active.size), 0, 'discard late pending URL');

  // Linux cannot run Apple Vision. Stub the OCR/index API, while exercising
  // the live reader's actual buttons, requests, and refresh and retry logic.
  const sent = [], scopes = [];
  await page.route('**/api/book-index', async route => {
    const request = route.request().postDataJSON();
    const indexed = sent.length > 0;
    if (request.op === 'status') {
      return route.fulfill({ json: { can_ocr: true, indexed: Number(indexed), total: 2, chapters: [],
        ranges: indexed ? [[2, 2]] : [], reviews: {},
        job: indexed ? { token: 'test-only', next_page: 3, status: 'done' } : {},
        signature: 'mock-signature', index_scope: indexed ? 'mock-OCR-scope' : undefined } });
    }
    if (request.op === 'pages') {
      scopes.push(request.index_scope);
      return route.fulfill({ json: { pages: [{
        page: 2, text: '', status: 'done', ocr: { text: sent.length >= 2 ? 'Recognized words' : '', blocks: [] },
      }] } });
    }
    assert.equal(request.op, 'ocr');
    sent.push({ page: request.page, force: request.force });
    return route.fulfill({ json: { ok: true, recognized: sent.length === 2, index_changed: sent.length === 1, cached: false } });
  });
  await page.locator('#btn-more').click();
  await page.locator('#mi-initialize').click();
  const manual = page.locator('.kg-ocr-page');
  await manual.locator('summary').click();
  await manual.locator('input').fill('2');
  await manual.locator('button').click();
  await manual.getByRole('button', { name: 'No text · retry' }).click();
  await manual.getByRole('button', { name: 'Run OCR again' }).waitFor();
  await manual.locator('input').fill('1');
  await manual.getByRole('button', { name: 'Local OCR' }).click();
  await manual.getByRole('button', { name: 'No text · retry' }).waitFor();
  assert.deepEqual(scopes, ['mock-OCR-scope', 'mock-OCR-scope']);
  assert.deepEqual(sent, [{ page: 2, force: undefined }, { page: 2, force: true }, { page: 1, force: undefined }]);
  assert.deepEqual(errors, []);
  console.log('Mobile history, live preview, capture URL ownership and manual OCR retry passed.');
} finally {
  await browser?.close();
  if (server?.exitCode === null) {
    const exit = once(server, 'exit');
    server.kill();
    await exit;
  }
  rmSync(root, { recursive: true, force: true });
}
