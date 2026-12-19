// Real standalone gateway, PDF.js viewer and SQLite on a synthetic PDF.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const { chromium } = createRequire(import.meta.url)('playwright');
const root = mkdtempSync(join(tmpdir(), 'reader-settings-'));
const pdf = join(root, 'Link and notes.pdf');
const python = process.env.PDF_READER_PYTHON || 'python3';
const getPath = req => new URL(req.url()).pathname;
const optionalAssets = [
  '/knowledge.css', ...['book-index', 'graph-ai', 'knowledge', 'knowledge-links', 'knowledge-link-ai', 'knowledge-mastery']
    .map(name => '/modules/' + name + '.js'),
];
let gateway, browser;
try {
  execFileSync(python, ['-c', `
import pymupdf, sys
book = pymupdf.open()
for n in range(3):
    book.new_page().insert_text((72, 72), f'Book page {n+1} contents')
book.set_page_labels([{'startpage': 0, 'prefix': 'Appendix-B-Supplement-', 'style': 'D'}])
page = book[0]
page.insert_text((72, 116), 'Jump to page three')
page.insert_link({'kind': pymupdf.LINK_GOTO, 'from': pymupdf.Rect(72, 98, 200, 145), 'page': 2, 'to': pymupdf.Point(0, 10)})
page.add_text_annot((200, 160), 'Existing annotation inside the PDF.')
book.save(sys.argv[1])
`, pdf]);
  gateway = spawn(process.execPath, ['sidecars/reader/main.mjs', '--standalone'], {
    env: { ...process.env, PDF_READER_PYTHON: python, PDF_READER_NOTES_DIR: join(root, 'notes'),
      PDF_READER_RUN_DIR: join(root, 'run'), PDF_READER_HOST: 'standalone',
      PDF_READER_AI_PROVIDER: 'disabled', OPENAI_API_KEY: '', ANTHROPIC_API_KEY: '',
      GEMINI_API_KEY: '', DEEPSEEK_API_KEY: '' },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  const [chunk] = await once(gateway.stdout, 'data', { signal: AbortSignal.timeout(10_000) });
  const url = String(chunk).match(/http:\/\/127\.0\.0\.1:\d+/)[0] + '/?file=' + encodeURIComponent(pdf);
  browser = await chromium.launch();
  const errors = [];
  function monitor(page) {
    const assets = [], privateWrites = [], native = [];
    page.on('pageerror', err => errors.push(err.message));
    page.on('request', req => {
      const path = getPath(req);
      if (optionalAssets.includes(path)) assets.push(path);
      if (path === '/api/doc/native-annots') native.push(req);
      if (path === '/api/knowledge' && req.postDataJSON()?.op !== 'read'
          || /^\/api\/(?:ai\/annotate|tray\/handoff|knowledge\/(?:links|mastery)|graph\/run|book-index)$/.test(path)) privateWrites.push(path);
    });
    return { assets, privateWrites, native };
  }

  const desktop = await browser.newContext({ viewport: { width: 1280, height: 820 }, locale: 'en-US' });
  const page = await desktop.newPage();
  page.setDefaultTimeout(7_000);
  const { assets, privateWrites, native } = monitor(page);
  await page.goto(url);
  await page.waitForFunction(() => window.__pdfReaderBridge?.itemsReady);
  const olderTab = await desktop.newPage();
  await olderTab.goto(url);
  await olderTab.waitForFunction(() => window.__pdfReaderBridge?.itemsReady);
  const settings = page.locator('#reader-settings');
  const gear = page.getByRole('button', { name: 'Settings', exact: true });
  const close = async () => {
    await settings.locator('#settings-done').click();
    await settings.waitFor({ state: 'hidden' });
  };
  const open = async () => {
    await page.locator('#btn-settings').click();
    await page.getByRole('dialog', { name: /Reader settings|阅读器设置/ }).waitFor();
  };
  assert.deepEqual(assets, [], 'normal reading never fetches optional graph assets');
  assert.deepEqual(native, [], 'native reader annotations are opt-in');
  await gear.press('Enter');
  assert.ok(await settings.evaluate(d => d.matches(':modal')));
  assert.equal(await page.evaluate(() => document.activeElement.id), 'settings-title');
  await page.keyboard.press('Tab');
  assert.equal(await page.evaluate(() => document.activeElement.id), 'settings-lang');
  await page.keyboard.press('Escape');
  await settings.waitFor({ state: 'hidden' });
  assert.ok(await gear.evaluate(b => b === document.activeElement));

  // Turn off optional features before using them, then reload the same origin.
  await open();
  for (const [id, checked] of [['map', true], ['previews', true], ['native', false], ['night', false], ['autohide', false]]) {
    assert.equal(await settings.locator('#settings-' + id).isChecked(), checked);
  }
  await settings.locator('#settings-map').uncheck();
  await settings.locator('#settings-previews').uncheck();
  await settings.locator('#settings-night').check();
  await settings.locator('#settings-autohide').check();
  await settings.locator('#settings-lang').selectOption('zh');
  assert.equal(await settings.locator('#settings-title').innerText(), '阅读器设置');
  await close();
  // A stale tab's unrelated zoom update must not restore old feature flags.
  await olderTab.click('#btn-zoom-in');
  await olderTab.close();
  await page.reload();
  await page.waitForFunction(() => window.__pdfReaderBridge?.itemsReady);
  assert.equal(await page.locator('html').getAttribute('lang'), 'zh-CN');
  assert.ok(await page.locator('body').evaluate(el => el.classList.contains('night-pages')));
  assert.equal(await page.locator('#btn-knowledge').isVisible(), false);
  await page.click('#btn-more');
  assert.equal(await page.locator('#mi-initialize').isVisible(), false);
  assert.equal(await page.locator('#mi-lang,#mi-native,#mi-night,#mi-autohide').count(), 0);
  await page.keyboard.press('Escape');
  await page.keyboard.press('k');
  await page.evaluate(() => window.__pdfReaderM1.openKnowledge(true));
  assert.deepEqual(assets, []);

  // Disabling previews leaves PDF.js links and the no-bookmark TOC usable.
  const monitorPreview = () => page.evaluate(() => {
    window.peekRenders = 0;
    const canvas = document.querySelector('#link-peek-canvas');
    const original = canvas.getContext;
    canvas.getContext = function (...args) { window.peekRenders++; return original.apply(this, args); };
  });
  await monitorPreview();
  const link = page.locator('.annotationLayer a[href^="#"]').first();
  await link.waitFor();
  await link.hover({ position: { x: 10, y: 32 } });
  await page.waitForTimeout(430);
  assert.equal(await page.evaluate(() => window.peekRenders), 0);
  assert.equal(await page.locator('#link-peek-canvas').evaluate(c => c.width * c.height), 0);
  await link.click();
  await page.waitForFunction(() => window.__pdfReaderBridge.page === 3);
  await page.click('#btn-drawer');
  await page.click('#drawer [data-tab=toc]');
  await page.getByRole('button', { name: 'PDF 1', exact: true }).click();
  await page.waitForFunction(() => window.__pdfReaderBridge.page === 1);
  await page.click('#drawer-close');
  assert.deepEqual(assets, []);

  await open();
  assert.equal(await settings.locator('#settings-autohide').isChecked(), true);
  await settings.locator('#settings-autohide').uncheck();
  await settings.locator('#settings-lang').selectOption('en');
  await settings.locator('#settings-previews').check();
  await settings.locator('#settings-map').check();
  await close();
  assert.deepEqual(assets, [], 're-enabling does not prefetch graph assets');
  await page.reload();
  await page.waitForFunction(() => window.__pdfReaderBridge?.itemsReady);
  await monitorPreview();
  await link.hover({ position: { x: 10, y: 32 } });
  await page.locator('#link-peek:not(.hidden)').waitFor();
  assert.ok(await page.evaluate(() => window.peekRenders > 0));
  assert.ok(await page.locator('#link-peek-canvas').evaluate(c => c.width * c.height > 0));
  await open();
  await settings.locator('#settings-previews').uncheck();
  assert.equal(await page.locator('#link-peek-canvas').evaluate(c => c.width * c.height), 0);
  await close();

  // While an explicit open is loading, Settings must not be hidden by a
  // delayed graph dialog. Reopening uses the same authenticated module pack.
  let gotModule, releaseModule;
  const loading = new Promise(resolve => { gotModule = resolve; });
  const released = new Promise(resolve => { releaseModule = resolve; });
  const intercept = async route => {
    assert.ok(route.request().headers()['x-pdf-reader-token']);
    gotModule();
    await released;
    await route.continue();
  };
  await page.route('**/modules/knowledge.js?*', intercept);
  try {
    await page.click('#btn-knowledge');
    await loading;
    await open();
    const loaded = page.waitForResponse(r => getPath(r) === '/modules/knowledge.js' && r.ok());
    releaseModule();
    await loaded;
    await settings.locator('#settings-map').uncheck();
    await close();
    assert.equal(await page.locator('#knowledge-map[open]').count(), 0);
    assert.deepEqual(assets.slice().sort(), optionalAssets.slice().sort());
  } finally {
    releaseModule();
    await page.unroute('**/modules/knowledge.js?*', intercept);
  }
  await open();
  await settings.locator('#settings-map').check();
  await close();
  await page.click('#btn-knowledge');
  await page.locator('#knowledge-map[open] .kg-add').waitFor();
  assert.equal(assets.length, optionalAssets.length);
  await open();
  assert.equal(await settings.locator('#settings-map').isDisabled(), true, 'do not close the active map on toggle');
  await close();
  assert.equal(await page.locator('#knowledge-map[open]').count(), 1);
  await page.locator('#knowledge-map .kg-close').click();

  // A native PDF note is separate from writer notes. Stop an overlapping
  // request, then deliberately re-enable and extract the actual fixture.
  let nativeArrived, releaseNative;
  const gotNative = new Promise(resolve => { nativeArrived = resolve; });
  const nativeHeld = new Promise(resolve => { releaseNative = resolve; });
  const holdNative = async route => {
    nativeArrived();
    await nativeHeld;
    try { await route.continue(); } catch { /* canceled while disabled */ }
  };
  await page.evaluate(() => {
    const localFetch = window.sidecar.fetch.bind(window.sidecar);
    window.sidecar.fetch = (path, init) => {
      if (path === '/api/doc/native-annots') {
        window.heldNativeSignal = init.signal;
        window.sidecar.fetch = localFetch;
      }
      return localFetch(path, init);
    };
  });
  await page.route('**/api/doc/native-annots', holdNative);
  try {
    await open();
    await settings.locator('#settings-native').check();
    await gotNative;
    await settings.locator('#settings-native').uncheck();
    assert.ok(await page.evaluate(() => window.heldNativeSignal instanceof AbortSignal && window.heldNativeSignal.aborted),
      'disabling native extraction aborts the standalone fetch');
    await close();
  } finally {
    releaseNative();
    await page.unroute('**/api/doc/native-annots', holdNative);
  }
  assert.equal(await page.locator('#fchip-native').isVisible(), false);
  await open();
  const extracted = page.waitForResponse(r => getPath(r) === '/api/doc/native-annots' && r.ok());
  await settings.locator('#settings-native').check();
  const result = await (await extracted).json();
  assert.ok(result.items.some(it => it.comment.includes('Existing annotation')));
  await close();
  await page.click('#btn-drawer');
  await page.click('#drawer [data-tab=notes]');
  await page.locator('#fchip-native').waitFor();
  await page.locator('#fchip-native').click();
  assert.match(await page.locator('#drawer-body').innerText(), /Existing annotation/);
  await open();
  await settings.locator('#settings-native').uncheck();
  await close();
  assert.equal(await page.locator('#fchip-native').isVisible(), false);
  assert.doesNotMatch(await page.locator('#drawer-body').innerText(), /Existing annotation/);
  assert.equal(native.length, 2);

  // Embedded hosts may JSON-serialize RequestInit. Such a bridge cannot
  // cancel the first request, so deliver its empty result after a newer one.
  await page.evaluate(() => {
    const localFetch = window.sidecar.fetch.bind(window.sidecar);
    window.__PDF_READER_STANDALONE__ = false;
    window.bridgeSignals = [];
    window.sidecar.fetch = async (path, init) => {
      if (path !== '/api/doc/native-annots') return localFetch(path, init);
      const wire = JSON.parse(JSON.stringify(init));
      const first = window.bridgeSignals.push('signal' in wire) === 1;
      const response = await localFetch(path, wire);
      if (!first) return response;
      await response.json();
      await new Promise(resolve => { window.releaseOldNative = resolve; });
      return { ok: true, json: async () => ({ items: [] }) };
    };
  });
  await open();
  await settings.locator('#settings-native').check();
  assert.deepEqual(await page.evaluate(() => window.bridgeSignals), [false], 'no AbortSignal on a serialized bridge');
  await page.waitForFunction(() => !!window.releaseOldNative);
  await settings.locator('#settings-native').uncheck();
  await settings.locator('#settings-native').check();
  await close();
  await page.locator('#fchip-native').waitFor();
  await page.locator('#fchip-native').click();
  await page.evaluate(async () => {
    window.releaseOldNative();
    await new Promise(resolve => requestAnimationFrame(resolve));
  });
  assert.deepEqual(await page.evaluate(() => window.bridgeSignals), [false, false]);
  assert.match(await page.locator('#drawer-body').innerText(), /Existing annotation/,
    'late results from a disabled request do not replace the current extraction');

  const phone = await browser.newPage({
    viewport: { width: 390, height: 720 }, isMobile: true, hasTouch: true, locale: 'zh-CN', colorScheme: 'dark',
  });
  phone.setDefaultTimeout(7_000);
  const mobile = monitor(phone);
  await phone.goto(url + '&page=1');
  await phone.waitForFunction(() => window.__pdfReaderBridge?.itemsReady);

  await phone.locator('.page[data-page-number="1"] canvas').first().waitFor();

  // A long printed page label and both history directions used to push
  // Settings and More outside the clipped toolbar just above 390px.
  for (const n of [2, 3]) {
    await phone.fill('#page-input', String(n));
    await phone.press('#page-input', 'Enter');
    await phone.waitForFunction(n => window.__pdfReaderBridge.page === n, n);
  }
  await phone.locator('#btn-more').tap();
  await phone.locator('#mi-jump-back').tap();
  await phone.waitForFunction(() => window.__pdfReaderBridge.page === 2
    && document.querySelector('#book-page-pill').textContent.includes('Appendix-B'));
  for (const width of [400, 420, 480, 620, 1280]) {
    await phone.setViewportSize({ width, height: 720 });
    await phone.locator('#book-page-pill').waitFor();
    assert.ok(await phone.locator('#topbar').evaluate(bar => bar.scrollWidth <= bar.clientWidth),
      `Toolbar overflow at ${width}px`);
    await phone.locator('#btn-more').tap();
    for (const direction of ['back', 'forward']) {
      assert.ok(await phone.locator('#btn-' + direction).isVisible()
        || await phone.locator('#mi-jump-' + direction).isVisible(), `Missing ${direction} at ${width}px`);
    }
    await phone.locator('#btn-more').tap();
    await phone.locator('#btn-settings').tap();
    await phone.locator('#settings-done').tap();
  }
  await phone.setViewportSize({ width: 390, height: 720 });
  // The library's explicit language takes precedence over a fresh profile's locale.
  await phone.locator('#btn-settings').tap();
  assert.equal(await phone.locator('#settings-lang').inputValue(), 'en');
  await phone.locator('#settings-lang').selectOption('zh');
  await phone.locator('#settings-done').tap();

  await phone.getByRole('button', { name: '设置', exact: true }).tap();
  const narrow = phone.getByRole('dialog', { name: '阅读器设置', exact: true });
  await narrow.waitFor();
  assert.ok(await narrow.evaluate(dialog => {
    const rect = dialog.getBoundingClientRect();
    return dialog.matches(':modal') && rect.left >= 0 && rect.right <= innerWidth && rect.height <= innerHeight
      && dialog.scrollWidth <= dialog.clientWidth && Math.abs(rect.left + rect.width / 2 - innerWidth / 2) <= 1;
  }));
  await narrow.getByRole('switch', { name: '知识导图与 PDF 初始化' }).tap();
  await narrow.getByRole('button', { name: '完成' }).tap();
  await narrow.waitFor({ state: 'hidden' });
  assert.equal(await phone.locator('#btn-knowledge').isVisible(), false);
  assert.equal(await phone.locator('#btn-find').isVisible(), true);
  assert.equal(await phone.locator('#btn-drawer').isVisible(), true);
  assert.deepEqual(mobile.assets, []);
  assert.deepEqual(mobile.privateWrites, []);
  assert.deepEqual(errors, []);
  assert.deepEqual(privateWrites, []);
  console.log('Reader settings, lazy graph module and optional PDF features passed in standalone Chromium');
} finally {
  await browser?.close();
  if (gateway && gateway.exitCode === null && gateway.signalCode === null) {
    const stopped = once(gateway, 'exit');
    gateway.kill();
    await stopped;
  }
  rmSync(root, { recursive: true, force: true });
}
