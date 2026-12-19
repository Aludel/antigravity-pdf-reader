// Standalone UI regression: real same-origin reader tabs and localStorage.
// Set PDF_READER_LEGACY_DIR to a pre-Settings sidecars/reader directory to
// exercise the historical frontend. CI uses that version's whole-object
// write contract without needing a second checkout.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const { chromium } = createRequire(import.meta.url)('playwright');
const root = mkdtempSync(join(tmpdir(), 'reader-preferences-'));
const paths = ['Introduction.pdf', 'Exercises.pdf'].map(name => join(root, name));
const python = process.env.PDF_READER_PYTHON || 'python3';
const legacyKey = 'pdf-reader-prefs';
const legacyDir = process.env.PDF_READER_LEGACY_DIR;
let gateway, browser;

try {
  execFileSync(python, ['-c', [
    'import pymupdf, sys',
    'for filename in sys.argv[1:]:',
    '    book = pymupdf.open()',
    '    book.new_page().insert_text((72, 72), "First sample page")',
    '    book.new_page().insert_text((72, 72), "Second sample page")',
    '    book[0].insert_text((72, 110), "Jump to page two")',
    '    book[0].insert_link({"kind": pymupdf.LINK_GOTO, "from": pymupdf.Rect(72, 90, 240, 130), "page": 1, "to": pymupdf.Point(0, 0)})',
    '    book.save(filename)',
  ].join('\n'), ...paths]);
  async function launch(port) {
    gateway = spawn(process.execPath, ['sidecars/reader/main.mjs', '--standalone'], {
      env: { ...process.env, PDF_READER_PORT: String(port), PDF_READER_PYTHON: python, PDF_READER_NOTES_DIR: join(root, 'notes'),
        PDF_READER_RUN_DIR: join(root, 'run'), PDF_READER_HOST: 'standalone', PDF_READER_AI_PROVIDER: 'disabled',
        OPENAI_API_KEY: '', ANTHROPIC_API_KEY: '', GEMINI_API_KEY: '', DEEPSEEK_API_KEY: '' },
      stdio: ['ignore', 'pipe', 'inherit'],
    });
    const [chunk] = await once(gateway.stdout, 'data', { signal: AbortSignal.timeout(10_000) });
    return String(chunk).match(/http:\/\/127\.0\.0\.1:\d+/)[0];
  }
  const origin = await launch(18765);
  const url = path => origin + '/?file=' + encodeURIComponent(path);
  browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 1240, height: 820 }, locale: 'en-US' });
  const errors = [], graphRequests = [];
  async function makePage() {
    const page = await context.newPage();
    page.setDefaultTimeout(8_000);
    page.on('pageerror', err => errors.push(err.message));
    return page;
  }
  const ready = page => page.waitForFunction(() => window.__pdfReaderBridge?.itemsReady);
  async function book(path) {
    const page = await makePage();
    page.on('request', req => {
      const { pathname } = new URL(req.url());
      if (pathname === '/knowledge.css' || pathname === '/modules/knowledge.js'
          || pathname === '/api/book-index' || pathname === '/api/graph/run') graphRequests.push(pathname);
    });
    await page.goto(url(path));
    await ready(page);
    return page;
  }

  const older = await makePage();
  if (legacyDir) {
    const oldLoader = readFileSync(join(legacyDir, 'loader.js'), 'utf-8');
    const protocol = Number(oldLoader.match(/READER_PROTOCOL\s*=\s*(\d+)/)?.[1]);
    assert.ok(protocol > 0, 'a genuine old frontend should identify its gateway protocol');
    await older.route(origin + '/**', async route => {
      const { pathname } = new URL(route.request().url());
      if (pathname === '/api/health') {
        // Test only: the UI assets really are old, while both tabs share the
        // real standalone API and same storage origin.
        const response = await route.fetch();
        return route.fulfill({ response, json: { ...await response.json(), gateway_protocol: protocol } });
      }
      const filename = pathname === '/' ? 'index.html'
        : /^\/(?:app\.js|loader\.js|styles\.css|knowledge\.css|modules\/[\w.-]+\.js)$/.test(pathname) ? pathname.slice(1) : null;
      if (!filename) return route.continue();
      const contentType = filename.endsWith('.html') ? 'text/html' : filename.endsWith('.css') ? 'text/css' : 'text/javascript';
      return route.fulfill({ contentType, body: readFileSync(join(legacyDir, filename), 'utf-8') });
    });
    await older.goto(url(paths[0]));
    await ready(older);
  } else {
    await older.route(origin + '/legacy-reader-test', route => route.fulfill({
      contentType: 'text/html',
      // Legacy pane writes every preference it knows, and omits any future
      // fields. Keep this old page open while the real newer readers change.
      body: '<button id="write">Save zoom</button><script>document.querySelector("#write").onclick = () => localStorage.setItem(' +
        '"pdf-reader-prefs", JSON.stringify({color:"yellow",defaultZoom:"page-width",docZoom:{},night:false,autoHideBar:false,' +
        'showNativeAnnots:false,lang:"en"}));</script>',
    }));
    await older.goto(origin + '/legacy-reader-test');
  }

  // Upgrade an origin that already saved both opt-outs in the initial
  // Settings version, plus unrelated preferences and older zoom syntax.
  await older.evaluate(key => localStorage.setItem(key, JSON.stringify({
    linkPreviews: false, knowledgeEnabled: false, night: false, autoHideBar: false,
    color: 'red', zoomMode: 'page-fit', showNativeAnnots: false, lang: 'en',
  })), legacyKey);
  const a = await book(paths[0]);
  const b = await book(paths[1]);
  const openSettings = async page => {
    await page.locator('#btn-settings').click();
    await page.locator('#reader-settings[open]').waitFor();
  };
  const closeSettings = page => page.locator('#settings-done').click();
  const zoom = page => page.locator('#btn-zoom-mode').innerText();
  const opt = (page, id) => page.locator('#settings-' + id);

  const seeded = await a.evaluate(async () => (await window.sidecar.fetch('/api/preferences',
    { method: 'POST', body: '{}' })).json());
  assert.equal(seeded.preferences.color, 'red');
  assert.equal(seeded.preferences.knowledgeEnabled, false);
  assert.equal(await zoom(a), 'Page');
  assert.equal(await zoom(b), 'Page');
  await openSettings(a);
  await openSettings(b);
  assert.equal(await opt(a, 'map').isChecked(), false);
  assert.equal(await opt(b, 'previews').isChecked(), false);
  assert.equal(await opt(a, 'native').isChecked(), false);

  // Pause one tab after it prepared a write but before it commits, then let
  // the other update a different checkbox. This forces the lost-update
  // ordering even on browsers that happen to schedule both tabs serially.
  async function deferWrite(page) {
    await page.evaluate(key => {
      const setItem = Storage.prototype.setItem;
      Storage.prototype.setItem = function (name, value) {
        if (name === key || name.startsWith(key + ':')) {
          window.commitReaderPrefs = () => {
            Storage.prototype.setItem = setItem;
            setItem.call(this, name, value);
          };
          return;
        }
        return setItem.call(this, name, value);
      };
    }, legacyKey);
  }
  const commit = page => page.evaluate(() => window.commitReaderPrefs());
  await deferWrite(a);
  await opt(a, 'night').check();
  await opt(b, 'autohide').check();
  await commit(a);
  await b.waitForFunction(() => document.querySelector('#settings-night').checked);
  await a.waitForFunction(() => document.querySelector('#settings-autohide').checked);
  await closeSettings(a);
  await closeSettings(b);

  // Neither old aggregate overwrites nor a distant tab's ordinary zoom
  // write may change unrelated settings. Separate books retain both zooms.
  await a.locator('#btn-pen').click();
  await a.locator('#pen-palette [data-color=blue]').click();
  await b.locator('#btn-zoom-in').click();
  const bScale = await zoom(b);
  assert.match(bScale, /^\d+%$/);
  await deferWrite(a);
  await a.locator('#btn-zoom-out').click();
  const aScale = await zoom(a);
  await b.locator('#btn-zoom-in').click();
  const latestB = await zoom(b);
  assert.notEqual(latestB, bScale);
  await commit(a);
  await older.locator(legacyDir ? '#btn-zoom-in' : '#write').click();
  await older.waitForFunction(key => !Object.prototype.hasOwnProperty.call(JSON.parse(localStorage.getItem(key)), 'knowledgeEnabled'), legacyKey);

  await a.reload();
  await b.reload();
  await ready(a);
  await ready(b);
  assert.equal(await zoom(a), aScale, 'first document zoom survives second document and legacy writes');
  assert.equal(await zoom(b), latestB, 'second document zoom survives first document and legacy writes');
  await a.locator('#btn-pen').click();
  assert.equal(await a.locator('#pen-palette [data-color=blue]').evaluate(el => el.classList.contains('active')), true);
  await a.locator('#btn-pen').click();

  await openSettings(a);
  for (const [id, expected] of [['map', false], ['previews', false], ['native', false], ['night', true], ['autohide', true]]) {
    assert.equal(await opt(a, id).isChecked(), expected, 'persisted ' + id);
  }
  await closeSettings(a);
  assert.equal(await a.locator('#btn-knowledge').isVisible(), false);
  await a.evaluate(() => window.__pdfReaderM1.openKnowledge(true));
  await a.keyboard.press('k');
  const link = a.locator('.annotationLayer a[href^="#"]').first();
  await link.waitFor();
  // PDF.js deliberately disables annotation links during text selection.
  // Start this independent hover check with no selection or selection overlay.
  await a.evaluate(() => document.getSelection()?.removeAllRanges());
  await a.locator('.pdfViewer .textLayer.selecting').first().waitFor({ state: 'detached' });
  await link.hover();
  await a.waitForTimeout(420); // Exceeds the normal 350 ms preview delay.
  assert.equal(await a.locator('#link-peek-canvas').evaluate(el => el.width * el.height), 0);
  await link.click();
  await a.waitForFunction(() => window.__pdfReaderBridge?.page === 2);
  assert.deepEqual(graphRequests, [], 'migrated opt-outs do not start optional work');

  // Explicit choices supersede migrated opt-outs and update the other
  // already open reader without requiring it to write any prefs.
  await openSettings(a);
  await openSettings(b);
  await opt(a, 'map').check();
  await opt(a, 'previews').check();
  await b.waitForFunction(() => document.querySelector('#settings-map').checked
    && document.querySelector('#settings-previews').checked);
  await opt(b, 'map').uncheck();
  await opt(b, 'previews').uncheck();
  await a.waitForFunction(() => !document.querySelector('#settings-map').checked
    && !document.querySelector('#settings-previews').checked);
  await closeSettings(a);
  await closeSettings(b);
  assert.equal(await a.locator('#btn-knowledge').isVisible(), false);
  // A delayed importer cannot replace an explicit change made by a peer
  // after it took its snapshot of the legacy preferences.
  const optKey = legacyKey + ':v2:knowledgeEnabled';
  const importKey = legacyKey + ':v2:import:knowledgeEnabled';
  await older.evaluate(({ key, optKey, importKey }) => {
    localStorage.removeItem(optKey);
    localStorage.removeItem(importKey);
    localStorage.setItem(key, JSON.stringify({}));
  }, { key: legacyKey, optKey, importKey });
  await b.waitForFunction(() => document.querySelector('#settings-map').checked);
  const migrating = await makePage();
  await migrating.addInitScript(({ key, legacyKey }) => {
    localStorage.setItem(legacyKey, JSON.stringify({ knowledgeEnabled: true }));
    const setItem = Storage.prototype.setItem;
    Storage.prototype.setItem = function (name, value) {
      if (name === key) {
        window.commitReaderPrefs = () => {
          Storage.prototype.setItem = setItem;
          setItem.call(this, name, value);
        };
        return;
      }
      return setItem.call(this, name, value);
    };
  }, { key: importKey, legacyKey });
  // Simulate migration on an older gateway with no library preferences endpoint.
  await migrating.route('**/api/preferences', route => route.fulfill({ status: 404 }));
  await migrating.goto(url(paths[0]));
  await ready(migrating);
  assert.equal(await migrating.locator('#btn-knowledge').isVisible(), true);
  await openSettings(b);
  await opt(b, 'map').uncheck();
  await closeSettings(b);
  await commit(migrating);
  await migrating.reload();
  await ready(migrating);
  assert.equal(await migrating.locator('#btn-knowledge').isVisible(), false);
  await migrating.close();

  // A busy profile still keeps only the 60 newest PDF zoom records.
  const zoomKey = legacyKey + ':v2:zoom:';
  await a.evaluate(prefix => {
    for (let n = 1; n <= 64; n += 1) {
      localStorage.setItem(prefix + 'test-' + n + ':1:test', JSON.stringify({ mode: 'page-fit' }));
    }
  }, zoomKey);
  await a.locator('#btn-zoom-in').click();
  await a.waitForFunction(prefix => Object.keys(localStorage).filter(key => key.startsWith(prefix)).length === 60, zoomKey);
  // No shared storage or process memory after switching ports and browser profiles.
  // Hold the first update until the next one has committed, then deliver
  // the stale request. The later intent must win even across gateways.
  await openSettings(a);
  let releaseWrite, held;
  const gate = new Promise(resolve => { releaseWrite = resolve; });
  const intercepted = new Promise(resolve => { held = resolve; });
  await a.route('**/api/preferences', async route => {
    held();
    await gate;
    await route.continue();
  }, { times: 1 });
  const stale = a.waitForResponse(r => r.url().endsWith('/api/preferences')
    && r.request().postDataJSON().value === false);
  await opt(a, 'night').uncheck();
  await intercepted;
  const saved = a.waitForResponse(r => r.url().endsWith('/api/preferences')
    && r.request().postDataJSON().value === true);
  await opt(a, 'night').check();
  assert.equal((await (await saved).json()).preferences.night, true);
  releaseWrite();
  assert.equal((await (await stale).json()).preferences.night, true);
  await opt(a, 'lang').selectOption('zh');
  await closeSettings(a);
  await a.locator('#reader-settings').waitFor({ state: 'hidden' });
  await context.close();
  const stopped = once(gateway, 'exit');
  gateway.kill();
  await stopped;
  const next = await launch(Number(new URL(origin).port) + 1);
  const fresh = await browser.newPage({ locale: 'en-US' });
  let releaseRead;
  const slowRead = new Promise(resolve => { releaseRead = resolve; });
  await fresh.route('**/api/preferences', async route => {
    await slowRead;
    await route.continue();
  }, { times: 1 });
  await fresh.goto(next + '/?file=' + encodeURIComponent(paths[0]));
  await ready(fresh);
  await openSettings(fresh);
  assert.equal(await opt(fresh, 'lang').inputValue(), 'en');
  releaseRead();
  await fresh.waitForFunction(() => document.querySelector('#settings-lang').value === 'zh');
  assert.equal(await opt(fresh, 'lang').inputValue(), 'zh');
  assert.equal(await opt(fresh, 'night').isChecked(), true);
  assert.equal(await opt(fresh, 'autohide').isChecked(), true);
  assert.equal(await opt(fresh, 'map').isChecked(), false);
  assert.deepEqual(errors, []);
  console.log('Independent reader preferences, legacy overwrite, migration, and per-book zoom passed.');
} finally {
  await browser?.close();
  if (gateway?.exitCode === null) {
    const stopped = once(gateway, 'exit');
    gateway.kill();
    await stopped;
  }
  rmSync(root, { recursive: true, force: true });
}
