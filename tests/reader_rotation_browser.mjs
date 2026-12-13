// Rotation must affect display only. Verify browser selection and image
// crops against real PDF text and painted pixels, then open the PDF export.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const { chromium } = createRequire(import.meta.url)('playwright');
const root = mkdtempSync(join(tmpdir(), 'reader-rotation-'));
const pdf = join(root, 'Rotation.pdf');
const output = join(root, 'Exported.pdf');
const python = process.env.PDF_READER_PYTHON || 'python3';
let gateway, browser;

try {
  execFileSync(python, ['-c', `
import pymupdf as f, sys
with f.open() as doc:
    for index, rotation in enumerate((0, 90), 1):
        page = doc.new_page(width=480, height=620)
        page.insert_text((60, 95), f'Anchor {index}', fontsize=16)
        page.draw_rect(f.Rect(78, 220, 178, 270), color=(1,0,0), fill=(1,0,0))
        page.draw_rect(f.Rect(225, 140, 270, 250), color=(0,1,0), fill=(0,1,0))
        page.set_rotation(rotation)
    scan = doc.new_page(width=480, height=620)
    scan.draw_rect(f.Rect(75, 95, 170, 140), color=(0.3, 0.3, 0.3), fill=(0.3, 0.3, 0.3))
    doc.save(sys.argv[1])
`, pdf]);
  execFileSync(python, ['-c', `
import sys
sys.path.insert(0, 'server')
import pdf_store
doc = pdf_store.register_doc(sys.argv[1])
pdf_store.save_ocr_pages(doc["id"], doc["fp"], 'en', {3: {
    "text": "Cached OCR marker", "blocks": [{"text": "Cached OCR marker", "bbox": [.16, .15, .23, .075]}]
}})
`, pdf], { env: { ...process.env, PDF_READER_NOTES_DIR: join(root, 'notes'), PDF_READER_RUN_DIR: join(root, 'run') } });
  const original = readFileSync(pdf);
  gateway = spawn(process.execPath, ['sidecars/reader/main.mjs', '--standalone'], {
    env: { ...process.env, PDF_READER_PYTHON: python, PDF_READER_NOTES_DIR: join(root, 'notes'),
      PDF_READER_RUN_DIR: join(root, 'run'), PDF_READER_HOST: 'standalone',
      PDF_READER_AI_PROVIDER: 'disabled', OPENAI_API_KEY: '', ANTHROPIC_API_KEY: '',
      GEMINI_API_KEY: '', DEEPSEEK_API_KEY: '' },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  const [log] = await once(gateway.stdout, 'data', { signal: AbortSignal.timeout(10_000) });
  const url = String(log).match(/http:\/\/127\.0\.0\.1:\d+/)[0] + '/?file=' + encodeURIComponent(pdf);
  browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1100, height: 800 }, locale: 'en-US' });
  page.setDefaultTimeout(8_000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  let scanReads = 0;
  page.on('request', request => {
    if (request.url().endsWith('/api/doc/ocr') && request.postDataJSON().page === 3) scanReads++;
  });
  const ready = () => page.waitForFunction(() => window.__pdfReaderBridge?.itemsReady);
  await page.goto(url + '&page=1');
  await ready();
  await page.click('#btn-zoom-mode'); // Fit Page so the precise crop is visible.

  const pageView = n => page.locator(`.page[data-page-number="${n}"]`);
  const text = n => pageView(n).locator('.textLayer span').getByText('Anchor ' + n, { exact: true });
  const api = (path, body) => page.evaluate(async ([p, payload]) => (
    await window.sidecar.fetch(p, { method: 'POST', body: JSON.stringify(payload) })
  ).json(), [path, body]);

  async function jump(n) {
    await page.fill('#page-input', String(n));
    await page.press('#page-input', 'Enter');
    await page.waitForFunction(number => window.__pdfReaderBridge.page === number, n);
    if (n < 3) await text(n).waitFor();
  }
  async function turn(n) {
    const wasWide = await pageView(n).evaluate(el => el.clientWidth > el.clientHeight);
    await page.click('#btn-more');
    await page.click('#mi-rotate');
    await page.waitForFunction(([n, wasWide]) => {
      const el = document.querySelector(`.page[data-page-number="${n}"]`);
      return el?.querySelector('.textLayer span, .pr-ocr-span') && (el.clientWidth > el.clientHeight) !== wasWide;
    }, [n, wasWide]);
    if (n < 3) await text(n).waitFor();
  }

  async function makeHighlight(n) {
    await text(n).evaluate(node => {
      const range = document.createRange(), selection = window.getSelection();
      range.selectNodeContents(node);
      selection.removeAllRanges();
      selection.addRange(range);
      node.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerType: 'mouse', button: 0 }));
    });
    await page.locator('#sel-main-row [data-color=yellow]').click();
    await page.waitForFunction(n => window.__pdfReaderBridge.items.some(item => item.kind === 'highlight' && item.page === n), n);
    // Clear the followup bar without triggering a screen-dependent timeout.
    await page.keyboard.press('Escape');
  }

  async function normalizedBox(n, selector) {
    const box = await page.waitForFunction(([n, selector]) => {
      const pg = document.querySelector(`.page[data-page-number="${n}"]`);
      const node = pg?.querySelector(selector);
      if (!node) return null;
      const p = pg.getBoundingClientRect(), r = node.getBoundingClientRect();
      if (!p.width || !p.height) return null;
      return [(r.left - p.left) / p.width, (r.top - p.top) / p.height, r.width / p.width, r.height / p.height];
    }, [n, selector]);
    return box.jsonValue();
  }
  const center = ([x,y,w,h]) => [x + w / 2, y + h / 2];
  function assertCentersNear(left, right, text) {
    const a = center(left), b = center(right);
    assert.ok(a.every((v, i) => Math.abs(v - b[i]) < 0.025), text + ': ' + JSON.stringify({ a, b }));
  }
  const targetBox = n => pageView(n).locator('.canvasWrapper canvas').first().evaluate(c => {
    const { width, height } = c;
    const pixels = c.getContext('2d').getImageData(0, 0, width, height).data;
    let minX = width, minY = height, maxX = 0, maxY = 0;
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      if (pixels[i] < 225 || pixels[i + 1] > 30 || pixels[i + 2] > 30) continue;
      minX = Math.min(minX, x); minY = Math.min(minY, y);
      maxX = Math.max(maxX, x); maxY = Math.max(maxY, y);
    }
    if (maxX <= minX || maxY <= minY) return null;
    return [minX / width, minY / height, (maxX - minX) / width, (maxY - minY) / height];
  });

  async function cropMarker(n) {
    await page.click('#btn-area');
    await pageView(n).locator('.canvasWrapper canvas').first().waitFor();
    const target = await targetBox(n);
    assert.ok(target, 'the red reference mark is present');
    const r = await pageView(n).boundingBox(), [x, y, w, h] = target;
    await page.mouse.move(r.x + r.width * (x + w * 0.15), r.y + r.height * (y + h * 0.15));
    await page.mouse.down();
    await page.mouse.move(r.x + r.width * (x + w * 0.85), r.y + r.height * (y + h * 0.85), { steps: 7 });
    await page.mouse.up();
    await page.locator('#area-toolbar [data-area-color]').first().click();
    await page.waitForFunction(n => window.__pdfReaderBridge.items.some(item => item.kind === 'area' && item.page === n), n);
    await page.click('#btn-area');
    // Independently verify the saved PNG pixels. Right rectangle and wrong
    // capture, or vice versa, should both fail the test.
    const sample = await page.evaluate(async n => {
      const shot = window.__pdfReaderBridge.items.find(item => item.kind === 'area' && item.page === n);
      const response = await window.sidecar.fetch('/api/capture', { method: 'POST', body: JSON.stringify({ image: shot.image }) });
      const image = await createImageBitmap(await response.blob());
      const canvas = document.createElement('canvas');
      canvas.width = image.width; canvas.height = image.height;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(image, 0, 0);
      return [...ctx.getImageData(image.width >> 1, image.height >> 1, 1, 1).data];
    }, n);
    assert.deepEqual(sample, [255, 0, 0, 255], 'crop samples the visible red marker');
    assertCentersNear(await normalizedBox(n, '.pr-area'), target, 'visible crop overlay');
  }

  // Existing highlight from the unrotated reader follows each quarter-turn.
  await makeHighlight(1);
  await turn(1);
  assertCentersNear(await normalizedBox(1, '.pr-hl'), await normalizedBox(1, '.textLayer span'), 'existing highlight at 90°');
  await cropMarker(1);
  await turn(1);
  assertCentersNear(await normalizedBox(1, '.pr-hl'), await normalizedBox(1, '.textLayer span'), 'existing highlight at 180°');
  await turn(1);
  assertCentersNear(await normalizedBox(1, '.pr-hl'), await normalizedBox(1, '.textLayer span'), 'existing highlight at 270°');

  // Page 2 is intrinsically rotated. The user's additional 270° turn is not
  // that page's document orientation. Save both text and image in this view.
  await jump(2);
  await makeHighlight(2);
  await cropMarker(2);
  const geo = await page.evaluate(() => window.__pdfReaderBridge.items.map(item =>
    ({ page: item.page, kind: item.kind, rects: item.rects })));
  const doc = await page.evaluate(() => window.__pdfReaderBridge.doc);
  const exported = await api('/api/export', { doc: doc.id, fp: doc.fp, format: 'annotated_pdf', open: 'none', output_path: output });
  assert.equal(exported.ok, true, JSON.stringify(exported));
  assert.deepEqual(readFileSync(pdf), original, 'export did not change the source file');
  execFileSync(python, ['-c', `
import pymupdf as f, sys
with f.open(sys.argv[1]) as doc:
    for index, expected_rotation in enumerate((0, 90), 1):
        page = doc[index - 1]
        assert page.rotation == expected_rotation
        items = {a.type[1]: {"rect": a.rect, "vertices": a.vertices} for a in page.annots()}
        highlight = items["Highlight"]["vertices"]
        x, y = [sum(p[i] for p in highlight) / len(highlight) for i in (0, 1)]
        text = page.search_for(f"Anchor {index}")[0]
        assert text.contains(f.Point(x, y)), (index, text, x, y)
        shape = items["Square"]["rect"]
        assert f.Rect(78, 220, 178, 270).contains(shape), (index, shape)
`, output]);

  // Reload without a temporary turn and confirm both persisted items still
  // point at the same pixels, then verify a navigation highlight round trip.
  await page.reload();
  await ready();
  for (const n of [1, 2]) {
    await jump(n);
    assertCentersNear(await normalizedBox(n, '.pr-hl'), await normalizedBox(n, '.textLayer span'), 'highlight after reopening ' + n);
    const marker = await targetBox(n);
    assert.ok(marker);
    assertCentersNear(await normalizedBox(n, '.pr-area'), marker, 'crop after reopening ' + n);
  }
  await turn(2);
  await page.evaluate(() => {
    const bridge = window.__pdfReaderBridge;
    const area = bridge.items.find(item => item.kind === 'area' && item.page === 2);
    return bridge.locateEvidence({ page: 2, bbox: area.rects[0] });
  });
  await pageView(2).locator('.pr-spotlight').waitFor();
  assertCentersNear(await normalizedBox(2, '.pr-spotlight'), await normalizedBox(2, '.pr-area'), 'navigation spot in rotated view');
  assert.deepEqual(await page.evaluate(() => window.__pdfReaderBridge.items.map(item =>
    ({ page: item.page, kind: item.kind, rects: item.rects }))), geo, 'rotation/reload does not rewrite stored geometry');
  // Cached OCR boxes already use the intrinsic orientation. Zoom/rotate
  // may recycle the overlay but should not lose it or refetch its blocks.
  await jump(3);
  const scan = pageView(3).getByText('Cached OCR marker', { exact: true });
  await scan.waitFor();
  assertCentersNear(await normalizedBox(3, '.pr-ocr-span'), [.775, .16, .075, .23], 'OCR projected at 90°');
  const reads = scanReads;
  await page.click('#btn-zoom-in');
  await scan.waitFor();
  assertCentersNear(await normalizedBox(3, '.pr-ocr-span'), [.775, .16, .075, .23], 'OCR after zoom');
  await turn(3);
  assertCentersNear(await normalizedBox(3, '.pr-ocr-span'), [.61, .775, .23, .075], 'OCR projected at 180°');
  assert.equal(scanReads, reads, 'remounting cached OCR did not reread it');
  assert.deepEqual(errors, []);
  console.log('Reader rotation: screen, stored anchors, crop pixels, OCR and PDF export agree');
} finally {
  await browser?.close();
  if (gateway && gateway.exitCode === null && gateway.signalCode === null) {
    const stopped = once(gateway, 'exit');
    gateway.kill();
    await stopped;
  }
  rmSync(root, { recursive: true, force: true });
}
