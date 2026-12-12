// Optional standalone browser acceptance test. Run with Playwright and
// PyMuPDF installed: node tests/reader_browser.mjs
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { once } from 'node:events';

const { chromium } = createRequire(import.meta.url)('playwright');
const root = mkdtempSync(join(tmpdir(), 'reader-browser-'));
const pdf = join(root, 'sample.pdf');
const notes = join(root, 'notes');
const python = process.env.PDF_READER_PYTHON || 'python3';
let browser, server;
try {
  execFileSync(python, ['-c', `
import pymupdf, sys
doc = pymupdf.open()
doc.new_page().insert_text((72, 72), "Reader test")
doc.new_page()
doc.save(sys.argv[1])
`, pdf]);
  server = spawn(process.execPath, ['sidecars/reader/main.mjs', '--standalone'], {
    env: { ...process.env, PDF_READER_NOTES_DIR: notes, PDF_READER_RUN_DIR: join(root, 'run'),
      PDF_READER_AI_PROVIDER: 'test-disabled', PDF_READER_PYTHON: python },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  const [output] = await once(server.stdout, 'data', { signal: AbortSignal.timeout(10000) });
  const url = String(output).match(/http:\/\/127\.0\.0\.1:\d+/)[0];
  browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1180, height: 800 } });
  page.setDefaultTimeout(8000);
  const errors = [];
  page.on('pageerror', err => { errors.push(err.message); console.error(err.message); });
  page.on('response', res => {
    if (res.status() >= 400 && !res.url().endsWith('/favicon.ico')) errors.push(res.url());
  });
  await page.goto(url + '/?file=' + encodeURIComponent(pdf));
  await page.waitForFunction(() => window.__pdfReaderBridge?.itemsReady);
  assert.ok(await page.evaluate(() => window.__pdfReaderM1.state.doc?.id));
  await page.click('#btn-page-note');
  await page.fill('#ns-textarea', 'Energy $E=mc^2$');
  await page.waitForSelector('#ns-preview .katex');
  await page.keyboard.press('Control+s');
  await page.waitForSelector('#ns-status-badge.is-synced');
  await page.click('#ns-close');
  await page.click('#btn-drawer');
  await page.click('[data-tab=notes]');
  const card = page.locator('.card-comment');
  await card.locator('.m1-edit').click();
  await card.locator('textarea').fill('discard');
  await page.keyboard.press('Escape');
  await card.locator('.m1-md-preview .katex').waitFor();
  await card.locator('.m1-md-preview').dblclick();
  await card.locator('textarea').fill('Saved $$x^2$$');
  await card.locator('.m1-dual-live .katex-display').waitFor();
  await page.keyboard.press('Control+Enter');
  await card.locator('.m1-md-preview .katex-display').waitFor();
  const md = join(notes, readdirSync(notes).find(name => name.endsWith('.md')));
  assert.match(readFileSync(md, 'utf8'), /Saved \$\$x\^2\$\$/);
  await page.reload();
  await page.waitForFunction(() => window.__pdfReaderBridge?.items[0]?.comment === 'Saved $$x^2$$');
  await page.setViewportSize({ width: 630, height: 780 });
  await page.click('#btn-page-note');
  await page.waitForSelector('#stage.split-vertical.notes-split-open');
  await page.click('#ns-tab-book');
  await page.fill('#ns-textarea', 'Book summary');
  await page.keyboard.press('Control+s');
  await page.waitForSelector('#ns-status-badge.is-synced');
  assert.match(readFileSync(md, 'utf8'), /Book summary/);
  assert.deepEqual(errors, []);
  console.log('Standalone browser acceptance passed');
} finally {
  await browser?.close();
  if (server && server.exitCode === null) {
    const exited = once(server, 'exit');
    server.kill();
    await exited;
  }
  rmSync(root, { recursive: true, force: true });
}
