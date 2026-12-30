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

  const pages = page.locator('#viewer > .page[role="region"]');
  const pageNames = () => pages.evaluateAll(nodes => nodes.map(el => el.getAttribute('aria-label')));
  await pages.nth(2).waitFor({ state: 'attached' });
  assert.deepEqual(await pageNames(), ['Page 1', 'Page 2', 'Page 3']);
  assert.equal(await page.getByRole('heading', { level: 1, name: 'Link and notes', exact: true }).count(), 1);
  const navigation = page.getByRole('navigation', { name: 'Reader controls' });
  await navigation.locator('#btn-library').press('Enter');
  assert.ok(await navigation.getByRole('menu').isVisible());
  await page.keyboard.press('Escape');
  await navigation.locator('#btn-more').press('Enter');
  assert.ok(await navigation.getByRole('menu').isVisible());
  await page.keyboard.press('Escape');

  for (const shortcut of ['Meta+f', 'Control+f']) {
    await page.keyboard.press(shortcut);
    assert.equal(await page.locator('#find-input:focus').count(), 1);
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('#viewer-container:focus').count(), 1, shortcut);
  }
  await page.locator('#btn-find').press('Enter');
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('#btn-find:focus').count(), 1);
  await page.click('#btn-find');
  await page.click('#find-close');
  assert.equal(await page.locator('#viewer-container:focus').count(), 1);

  // Hosts can supply colors in any space the browser supports.
  for (const [background, theme] of [
    ['color(display-p3 .12 .14 .15)', 'dark'], ['oklch(96% .01 80)', 'light'],
    ['rgb(16 16 16)', 'dark'], ['#fbf1eb', 'light'],
  ]) {
    const result = await page.evaluate(async color => {
      const root = document.documentElement;
      root.style.setProperty('--background', color);
      await new Promise(requestAnimationFrame);
      return [root.style.getPropertyValue('--background'), root.dataset.theme];
    }, background);
    assert.deepEqual(result, [background, theme]);
  }
  for (const colorScheme of ['dark', 'light']) {
    await page.emulateMedia({ colorScheme });
    await page.waitForFunction(scheme => document.documentElement.dataset.theme === scheme, colorScheme);
  }

  // Run the next command between native focus restoration and the queued
  // close event. A delayed handler must not steal focus back from More.
  await gear.press('Enter');
  const focus = await settings.evaluate(async dialog => {
    const closed = new Promise(resolve => dialog.addEventListener('close', resolve, { once: true }));
    await new Promise(resolve => {
      const observer = new MutationObserver(() => {
        observer.disconnect();
        resolve();
      });
      observer.observe(dialog, { attributeFilter: ['open'] });
      dialog.querySelector('#settings-done').click();
    });
    const more = document.getElementById('btn-more');
    more.focus();
    more.click();
    const role = document.activeElement.getAttribute('role');
    document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    const beforeCloseEvent = document.activeElement.id;
    await closed;
    return [role, beforeCloseEvent, document.activeElement.id];
  });
  assert.deepEqual(focus, ['menuitem', 'btn-more', 'btn-more']);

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
  // A name supplied later by the host takes precedence over our fallback.
  await pages.nth(1).evaluate(el => el.setAttribute('aria-label', 'Appendix'));
  await settings.locator('#settings-lang').selectOption('zh');
  assert.equal(await settings.locator('#settings-title').innerText(), '阅读器设置');
  await close();
  assert.deepEqual(await pageNames(), ['第 1 页', 'Appendix', '第 3 页']);
  // A stale tab's unrelated zoom update must not restore old feature flags.
  await olderTab.click('#btn-zoom-in');
  await olderTab.close();
  await page.reload();
  await page.waitForFunction(() => window.__pdfReaderBridge?.itemsReady);
  assert.equal(await page.locator('html').getAttribute('lang'), 'zh-CN');
  await pages.nth(2).waitFor({ state: 'attached' });
  assert.deepEqual(await pageNames(), ['第 1 页', '第 2 页', '第 3 页']);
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
  for (const width of [320, 360, 390, 400, 420, 480, 620, 1280]) {
    await phone.setViewportSize({ width, height: width === 320 ? 310 : 720 });
    const pill = phone.locator('#book-page-pill');
    await pill.waitFor({ state: width < 400 ? 'hidden' : 'visible' });
    // The page label can stay hidden across a breakpoint. Let ResizeObserver
    // finish, then measure both edges in one frame to avoid mixing two layouts.
    const ids = ['btn-page-offset', 'page-count', ...(width >= 400 ? ['book-page-pill'] : [])];
    const toolbar = await phone.locator('#topbar').evaluate(async (bar, ids) => {
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const pen = bar.querySelector('#btn-pen').getBoundingClientRect();
      return {
        overflow: bar.scrollWidth > bar.clientWidth,
        overlaps: ids.filter(id => bar.querySelector('#' + id).getBoundingClientRect().right > pen.left),
      };
    }, ids);
    assert.ok(!toolbar.overflow, `Toolbar overflow at ${width}px`);
    assert.deepEqual(toolbar.overlaps, [], `Page controls overlap the highlighter at ${width}px`);
    if (width === 400 || width === 420) {
      assert.ok(await pill.evaluate(el => el.scrollWidth > el.clientWidth && getComputedStyle(el).textOverflow === 'ellipsis'));
    }
    if (width <= 390) {
      for (const id of ['library', 'pen', 'area', 'page-note', 'knowledge', 'find', 'drawer', 'settings', 'more']) {
        assert.ok(await phone.locator('#btn-' + id).evaluate(button => {
          const rect = button.getBoundingClientRect();
          return rect.width >= 24 && rect.height >= 24 && rect.left >= 0 && rect.right <= innerWidth
            && button.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2));
        }), `${id} is not directly tappable at ${width}px`);
      }
    }
    if (width <= 480) {
      const chat = await phone.getByRole('button', { name: 'Chat', exact: true }).boundingBox();
      assert.deepEqual([chat.width, chat.height], [36, 36]);
    }
    if (width === 1280) assert.ok((await phone.locator('#btn-library').boundingBox()).width <= 360);
    await phone.locator('#btn-page-offset').tap();
    assert.ok(await phone.locator('#offset-popover').evaluate(el => {
      const box = el.getBoundingClientRect();
      return box.left >= 0 && box.right <= innerWidth && box.bottom <= innerHeight;
    }), `Page offset dialog outside the viewport at ${width}px`);
    await phone.keyboard.press('Escape');
    await phone.locator('#btn-more').tap();
    assert.ok(await phone.locator('#more-menu').evaluate(el => el.getBoundingClientRect().bottom <= innerHeight));
    if (width === 320) {
      for (const key of ['End', 'ArrowDown', 'ArrowUp', 'Home']) {
        await phone.keyboard.press(key);
        assert.ok(await phone.locator('#more-menu').evaluate((menu, key) => {
          const items = [...menu.querySelectorAll('[role="menuitem"]:enabled')].filter(el => el.getClientRects().length);
          const target = items.at(key === 'End' || key === 'ArrowUp' ? -1 : 0);
          const rect = target.getBoundingClientRect();
          const bounds = menu.getBoundingClientRect();
          return target === document.activeElement && rect.top >= bounds.top && rect.bottom <= bounds.bottom;
        }, key), key + ' should reveal the focused action on a short screen');
      }
    }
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
