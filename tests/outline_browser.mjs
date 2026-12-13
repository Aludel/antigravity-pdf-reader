// Real PDF.js drawer and Python local index, without an AI provider or OCR.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const { chromium } = createRequire(import.meta.url)('playwright');
const root = mkdtempSync(join(tmpdir(), 'reader-outline-'));
const handout = join(root, 'handout.pdf'), book = join(root, 'book.pdf'), broken = join(root, 'broken.pdf');
const missing = join(root, 'missing.pdf'), named = join(root, 'named.pdf'), external = join(root, 'external.pdf');
const python = process.env.PDF_READER_PYTHON || 'python3';
let reader, browser;
try {
  execFileSync(python, ['-c', `
import pymupdf, sys
with pymupdf.open() as doc:
    for n in range(1, 44):
        page = doc.new_page()
        if n <= 40:
            page.insert_text((72, 72), f"Method {n} is defined as a practical example.")
    doc.save(sys.argv[1])
    doc.set_toc([[1, "Introduction", 1], [1, "Methods", 12]])
    doc.save(sys.argv[2])
    doc.set_toc([[1, "Heading with no destination", -1]])
    doc.save(sys.argv[3])
    doc.set_toc([[1, "Dangling named bookmark", 1]])
    ref = doc.get_outline_xrefs()[0]
    doc.xref_set_key(ref, "A", "null")
    doc.xref_set_key(ref, "Dest", "(missing-chapter)")
    doc.save(sys.argv[4])
    doc.set_toc([[1, "Named chapter", 12]])
    ref = doc.get_outline_xrefs()[0]
    doc.xref_set_key(ref, "A", "null")
    doc.xref_set_key(ref, "Dest", "(methods)")
    doc.xref_set_key(doc.pdf_catalog(), "Names", f"<< /Dests << /Names [(methods) [{doc.page_xref(11)} 0 R /Fit]] >> >>")
    doc.save(sys.argv[5])
    doc.set_toc([[1, "Removed chapter", 1], [1, "Companion site", 1]])
    missing, ext = doc.get_outline_xrefs()
    doc.xref_set_key(missing, "A", "null")
    doc.xref_set_key(missing, "Dest", "(missing-chapter)")
    doc.xref_set_key(ext, "A", "<< /S /URI /URI (https://example.com/companion) >>")
    doc.save(sys.argv[6])
`, handout, book, broken, missing, named, external]);
  reader = spawn(process.execPath, ['sidecars/reader/main.mjs', '--standalone'], {
    env: { ...process.env, PDF_READER_PYTHON: python, PDF_READER_NOTES_DIR: join(root, 'notes'),
      PDF_READER_RUN_DIR: join(root, 'run'), PDF_READER_HOST: 'standalone', PDF_READER_AI_PROVIDER: 'disabled',
      OPENAI_API_KEY: '', ANTHROPIC_API_KEY: '', GEMINI_API_KEY: '', DEEPSEEK_API_KEY: '' },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  const [chunk] = await once(reader.stdout, 'data', { signal: AbortSignal.timeout(15_000) });
  const url = String(chunk).match(/http:\/\/127\.0\.0\.1:\d+/)[0];
  browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1180, height: 880 }, locale: 'en-US' });
  page.setDefaultTimeout(12_000);
  const errors = [], requests = [];
  page.on('pageerror', err => errors.push(err.message));
  page.on('request', req => {
    if (req.url().endsWith('/api/book-index')) requests.push(req.postDataJSON());
  });
  async function open(file) {
    await page.goto(url + '/?file=' + encodeURIComponent(file));
    await page.waitForFunction(() => window.__pdfReaderBridge?.itemsReady);
    await page.click('#btn-drawer');
    await page.click('[data-tab=toc]');
    await page.waitForSelector('.toc-item');
  }
  async function initialize() {
    await page.click('#drawer-close');
    await page.click('#btn-more');
    await page.click('#mi-initialize');
    await page.waitForSelector('.kg-chapter');
  }
  const range = () => page.locator('.kg-range input').evaluateAll(inputs => inputs.map(i => i.valueAsNumber));
  await open(handout);
  assert.deepEqual(await page.locator('.toc-range').allTextContents(), ['PDF 1–20', 'PDF 21–40', 'PDF 41–43']);
  await page.locator('.toc-range').last().click();
  await page.waitForFunction(() => window.__pdfReaderBridge.page === 41);
  assert.equal(await page.locator('.toc-range[aria-current=location]').innerText(), 'PDF 41–43');
  assert.equal(requests.length, 0, 'opening the page list must not start indexing');
  await initialize();
  assert.match(await page.innerText('.kg-outline-fallback'), /page range/i);
  assert.deepEqual(await range(), [41, 43]);
  assert.deepEqual(requests.map(req => req.op), ['status']);
  await page.click('.kg-start');
  await page.waitForSelector('.kg-scan-banner');
  assert.match(await page.innerText('.kg-indexed-ranges'), /41–43/);
  assert.deepEqual(requests.filter(req => req.op === 'start').map(r => [r.first, r.last]), [[41, 43]]);
  assert.ok(!requests.some(req => req.op === 'ocr'), 'never OCR scan-heavy groups automatically');
  await page.selectOption('.kg-chapter', { label: 'PDF 21–40' });
  assert.deepEqual(await range(), [21, 40]);
  await page.fill('.kg-range [name=last]', '8');
  await page.click('.kg-start');
  assert.match(await page.innerText('.kg-error'), /exceeds/);
  assert.equal(requests.filter(req => req.op === 'start').length, 1, 'reject inverted page ranges');
  await page.fill('.kg-range [name=first]', '7');
  assert.equal(await page.inputValue('.kg-chapter'), 'custom');
  await page.click('.kg-start');
  await page.waitForSelector('.kg-hit');
  assert.match(await page.innerText('.kg-indexed-ranges'), /7–8, 41–43/);
  await page.selectOption('.kg-chapter', 'all');
  assert.deepEqual(await range(), [1, 43]);

  await open(book);
  assert.deepEqual(await page.locator('.toc-item').allTextContents(), ['Introduction', 'Methods']);
  assert.equal(await page.locator('.toc-range').count(), 0);
  await initialize();
  assert.equal(await page.locator('.kg-outline-fallback').count(), 0);
  await page.selectOption('.kg-chapter', '0');
  assert.deepEqual(await range(), [1, 11]);
  await page.selectOption('.kg-chapter', '1');
  assert.deepEqual(await range(), [12, 43]);

  await open(broken);
  assert.deepEqual(await page.locator('.toc-range').allTextContents(), ['PDF 1–20', 'PDF 21–40', 'PDF 41–43']);
  await open(missing);
  assert.deepEqual(await page.locator('.toc-range').allTextContents(), ['PDF 1–20', 'PDF 21–40', 'PDF 41–43']);
  await page.locator('.toc-range').nth(1).click();
  await page.waitForFunction(() => window.__pdfReaderBridge.page === 21);

  await open(external);
  assert.deepEqual(await page.locator('.toc-item').allTextContents(), [
    'PDF 1–20', 'PDF 21–40', 'PDF 41–43', 'Companion site',
  ]);
  await page.evaluate(() => { window.open = url => { window.lastOpenedUrl = url; }; });
  await page.getByRole('button', { name: 'Companion site' }).click();
  assert.equal(await page.evaluate(() => window.lastOpenedUrl), 'https://example.com/companion');

  await open(named);
  assert.deepEqual(await page.locator('.toc-item').allTextContents(), ['Named chapter']);
  await page.locator('.toc-item').click();
  await page.waitForFunction(() => window.__pdfReaderBridge.page === 12);
  assert.deepEqual(errors, []);
  console.log('Native outline and page-range fallback browser acceptance passed');
} finally {
  await browser?.close();
  if (reader?.exitCode === null) {
    const stopped = once(reader, 'exit');
    reader.kill();
    await stopped;
  }
  rmSync(root, { recursive: true, force: true });
}
