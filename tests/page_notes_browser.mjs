// Standalone Chromium check: PyMuPDF + Playwright required.
// Run: node tests/page_notes_browser.mjs
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const { chromium } = createRequire(import.meta.url)('playwright');
const root = mkdtempSync(join(tmpdir(), 'page-notes-browser-'));
const pdf = join(root, 'sample.pdf');
const notes = join(root, 'notes');
const python = process.env.PDF_READER_PYTHON || 'python3';
const env = {
  ...process.env, PDF_READER_NOTES_DIR: notes, PDF_READER_RUN_DIR: join(root, 'run'),
  PDF_READER_HOST: 'standalone', PDF_READER_PYTHON: python, PYTHONDONTWRITEBYTECODE: '1',
};
let browser, gateway;
try {
  execFileSync(python, ['-c', `
import pymupdf, sys
with pymupdf.open() as doc:
    doc.new_page().insert_text((72, 72), "Sample page")
    doc.save(sys.argv[1])
`, pdf], { env });
  gateway = spawn(process.execPath, ['sidecars/reader/main.mjs', '--standalone'], {
    env, stdio: ['ignore', 'pipe', 'inherit'],
  });
  const [out] = await once(gateway.stdout, 'data', { signal: AbortSignal.timeout(10000) });
  const url = String(out).match(/http:\/\/127\.0\.0\.1:\d+/)[0];
  browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1180, height: 800 }, locale: 'en-US' });
  page.setDefaultTimeout(8000);
  const sent = [];
  const annotEndpoint = url => url.endsWith('/api/annot/upsert');
  page.on('request', req => { if (annotEndpoint(req.url())) sent.push(req.postDataJSON()); });
  await page.goto(url + '/?file=' + encodeURIComponent(pdf));
  await page.waitForFunction(() => window.__pdfReaderBridge?.itemsReady);
  await page.click('#btn-page-note');
  const textarea = page.locator('#ns-textarea');
  const exact = '字🙂'.repeat(10000);
  const over = exact + '尾';

  // At the exact code-point limit (more than 20,000 UTF-16 code units),
  // the real reader and store must preserve the whole note.
  const save = page.waitForResponse(r => annotEndpoint(r.url()));
  await textarea.fill(exact);
  await page.keyboard.press('Control+s');
  const response = await save;
  assert.equal(response.status(), 200);
  const { item } = await response.json();
  assert.equal(item.comment, exact);
  await page.waitForSelector('#ns-status-badge.is-synced');

  // Never turn an oversized edit into a successful write or discard it.
  await textarea.fill(over);
  await page.locator('#ns-status-badge').getByText(/limited to 20,000|最多 20,000/).waitFor();
  await page.keyboard.press('Control+s');
  assert.equal(await textarea.inputValue(), over);
  assert.equal(sent.length, 1);

  // A direct call (older reader client) also must fail atomically.
  const bad = await page.evaluate(async ({ body, over }) => {
    const res = await window.sidecar.fetch('/api/annot/upsert', {
      method: 'POST',
      body: JSON.stringify({ ...body, item: { ...body.item, comment: over } }),
    });
    return await res.json();
  }, { body: sent[0], over });
  assert.equal(bad.ok, false);
  assert.match(bad.error, /20,000 characters/);

  // Cancel a reload while the oversized text is still unsaved.
  await textarea.click();
  const prompt = once(page, 'dialog', { signal: AbortSignal.timeout(4000) });
  const reload = page.reload({ timeout: 2000 }).catch(error => error);
  const [dialog] = await prompt;
  assert.equal(dialog.type(), 'beforeunload');
  await dialog.dismiss();
  await reload;
  assert.equal(await textarea.inputValue(), over);

  // After an accepted, corrected write there is no warning on reload.
  const corrected = page.waitForResponse(r => annotEndpoint(r.url()));
  await textarea.fill(exact);
  await page.keyboard.press('Control+s');
  assert.equal((await (await corrected).json()).item.comment, exact);
  await page.waitForFunction(() => !document.querySelector('#ns-status-badge.is-saving'));
  await page.reload();
  await page.waitForFunction(() => window.__pdfReaderBridge?.itemsReady);
  await page.click('#btn-page-note');
  assert.equal(await textarea.inputValue(), exact);
  assert.equal(await page.evaluate(() => window.__pdfReaderBridge.items.filter(x => x.kind === 'note').length), 1);
  console.log('Page note limit: end-to-end reader and direct API passed.');
} finally {
  await browser?.close();
  if (gateway && gateway.exitCode === null && gateway.signalCode === null) {
    const exited = once(gateway, 'exit');
    gateway.kill();
    await exited;
  }
  rmSync(root, { recursive: true, force: true });
}
