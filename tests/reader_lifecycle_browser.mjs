// Synthetic PDFs, live gateway, and standalone reader. Hold otherwise real
// responses to exercise overlapping reader actions without a slow network.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { copyFileSync, mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const { chromium } = createRequire(import.meta.url)('playwright');
const root = mkdtempSync(join(tmpdir(), 'reader-lifecycle-'));
const [alpha, beta, gamma, large] = ['Alpha', 'Beta', 'Gamma', 'Large'].map(title => join(root, title + '.pdf'));
const python = process.env.PDF_READER_PYTHON || 'python3';
let gateway, browser;

try {
  execFileSync(python, ['-c', `
import os, pymupdf, sys
for index, path in enumerate(sys.argv[1:]):
    with pymupdf.open() as doc:
        for number in range(24 if index == 3 else 4):
            p = doc.new_page(width=600, height=800)
            p.insert_text((84, 100), f'Fixture {index} page {number + 1}')
        if index == 3:
            # Keep page dictionaries together; distinct image streams far
            # apart in the file make distant pages require another range.
            for p in doc:
                pix = pymupdf.Pixmap(pymupdf.csRGB, 600, 480, os.urandom(600 * 480 * 3), False)
                p.insert_image(pymupdf.Rect(0, 208, 600, 688), pixmap=pix)
        doc.save(path)
`, alpha, beta, gamma, large]);
  gateway = spawn(process.execPath, ['sidecars/reader/main.mjs', '--standalone'], {
    env: { ...process.env, PDF_READER_PYTHON: python, PDF_READER_NOTES_DIR: join(root, 'notes'),
      PDF_READER_RUN_DIR: join(root, 'run'), PDF_READER_HOST: 'standalone',
      PDF_READER_AI_PROVIDER: 'disabled', OPENAI_API_KEY: '', ANTHROPIC_API_KEY: '',
      GEMINI_API_KEY: '', DEEPSEEK_API_KEY: '' },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  const [output] = await once(gateway.stdout, 'data', { signal: AbortSignal.timeout(10_000) });
  const origin = String(output).match(/http:\/\/127\.0\.0\.1:\d+/)[0];
  browser = await chromium.launch();
  const errors = [];
  async function open(file, options = {}) {
    const page = options.context ? await options.context.newPage()
      : await browser.newPage({ viewport: { width: 1180, height: 800 }, locale: 'en-US' });
    page.setDefaultTimeout(8_000);
    page.on('pageerror', error => errors.push(error.message));
    if (options.deferPositionTimer) {
      await page.addInitScript(() => {
        const schedule = window.setTimeout;
        window.setTimeout = (fn, delay, ...args) => schedule(fn, delay === 1500 ? 30_000 : delay, ...args);
      });
    }
    await options.prepare?.(page);
    await page.goto(origin + '/?file=' + encodeURIComponent(file) + (options.resume ? '' : '&page=1'));
    await page.waitForFunction(() => window.__pdfReaderBridge?.itemsReady);
    return page;
  }
  const api = (page, path, body) => page.evaluate(async ([p, payload]) => (
    await window.sidecar.fetch(p, { method: 'POST', body: JSON.stringify(payload) })
  ).json(), [path, body]);
  const register = async (page, path) => (await api(page, '/api/open', { path })).doc;
  const current = (page, name) => page.waitForFunction(expected =>
    window.__pdfReaderBridge?.doc?.name === expected
      && window.__pdfReaderM1?.state.doc?.name === expected, name + '.pdf');
  const visiblePage = (page, n) => page.locator(`.page[data-page-number="${n}"] .textLayer span`).first().innerText();
  async function choose(page, title) {
    await page.click('#btn-library');
    // Match the title, not relative time/page counts in the metadata.
    await page.locator('#library-list button').filter({ has: page.getByText(title, { exact: true }) }).click();
  }
  async function jump(page, n) {
    await page.fill('#page-input', String(n));
    await page.press('#page-input', 'Enter');
    await page.waitForFunction(number => window.__pdfReaderBridge.page === number, n);
  }
  async function holdResponse(page, path, predicate) {
    let arrive;
    const held = new Promise(resolve => { arrive = resolve; });
    const match = '**' + path;
    const handler = async route => {
      if (!predicate(route.request().postDataJSON())) return route.continue();
      const response = await route.fetch();
      assert.ok(response.ok(), path);
      arrive(() => route.fulfill({ response }));
    };
    await page.route(match, handler);
    return {
      wait: () => Promise.race([held, new Promise((_, reject) =>
        setTimeout(() => reject(new Error('Missing held response: ' + path)), 8_000).unref())]),
      unroute: () => page.unroute(match, handler),
    };
  }

  const cases = {
    async library() {
      // Let boot finish, but keep the post-open snapshot from before Beta was registered.
      let opening;
      const page = await open(alpha, { prepare: async p => {
        let reads = 0;
        opening = await holdResponse(p, '/api/library', () => ++reads === 2);
      } });
      const finishOpen = await opening.wait();
      async function deliver(finish) {
        const response = page.waitForResponse('**/api/library');
        await finish();
        await (await response).finished();
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      }
      const trigger = page.locator('#btn-library');
      const menu = page.locator('#library-menu');
      const book = title => menu.getByRole('menuitem').filter({ has: page.getByText(title, { exact: true }) });
      await trigger.press('Enter');
      await book('Alpha').waitFor();
      await page.keyboard.press('Escape');

      // A new book changes the ordering while the reader navigates the cached list.
      await register(page, beta);
      const refresh = await holdResponse(page, '/api/library', () => true);
      await trigger.press('ArrowDown');
      const release = await refresh.wait();
      await page.keyboard.press('Home');
      const selected = await menu.locator('button:focus .mi-title').innerText();
      await release();
      await book('Beta').waitFor();
      assert.equal(await menu.locator('button:focus .mi-title').innerText(), selected);
      await refresh.unroute();
      await deliver(finishOpen);
      await opening.unroute();
      await page.keyboard.press('Escape');

      // Dismissing the popup must invalidate a pending refresh, even if
      // another popup now owns focus.
      const late = await holdResponse(page, '/api/library', () => true);
      await trigger.press('Space');
      const finish = await late.wait();
      assert.ok(await menu.isVisible(), 'Show recent books while the library request is pending');
      assert.equal(await book('Beta').count(), 1, 'A late post-open response must not roll back the cached menu');
      await page.keyboard.press('Escape');
      await page.locator('#btn-more').press('Enter');
      await deliver(finish);
      assert.equal(await menu.isVisible(), false);
      assert.equal(await page.locator('#more-menu button:focus').count(), 1);
      await page.close();
    },
    async order() {
      const page = await open(alpha);
      const b = await register(page, beta);
      await register(page, gamma);
      const hold = await holdResponse(page, '/api/open', body => body.doc === b.id);
      const startedOldLoad = [];
      page.on('request', request => {
        if (request.url().endsWith('/api/pdf/info') && request.postDataJSON().doc === b.id) startedOldLoad.push(request);
      });
      await choose(page, 'Beta');
      const release = await hold.wait();
      await choose(page, 'Gamma');
      await current(page, 'Gamma');
      assert.equal(await visiblePage(page, 1), 'Fixture 2 page 1');
      const oldResponse = page.waitForResponse(response =>
        response.url().endsWith('/api/open') && response.request().postDataJSON().doc === b.id);
      await release();
      await (await oldResponse).finished();
      // Give JSON parsing and UI events a turn; a stale attempt must not even
      // start fetching PDF bytes or change the committed book.
      await page.waitForTimeout(250);
      assert.equal(startedOldLoad.length, 0);
      assert.equal(await page.locator('#doc-title').innerText(), 'Gamma');
      assert.equal(await page.getByRole('heading', { level: 1, name: 'Gamma', exact: true }).count(), 1);
      await page.click('#btn-more');
      await page.click('#mi-rotate');
      assert.deepEqual(await page.locator('#viewer > .page[role="region"]').evaluateAll(nodes =>
        nodes.map(el => el.getAttribute('aria-label'))), ['Page 1', 'Page 2', 'Page 3', 'Page 4']);
      await hold.unroute();
      await page.close();
    },
    async offset() {
      const page = await open(alpha);
      const a = await register(page, alpha);
      const b = await register(page, beta);
      const requests = [];
      page.on('request', request => {
        if (request.url().endsWith('/api/state')) requests.push(request.postDataJSON().doc);
      });
      const hold = await holdResponse(page, '/api/doc/meta', body => body.doc === a.id && body.pdf_offset !== undefined);
      await page.click('#btn-page-offset');
      await page.fill('#offset-input', '41');
      await page.click('#offset-save');
      const release = await hold.wait();
      const newState = page.waitForResponse(response =>
        response.url().endsWith('/api/state') && response.request().postDataJSON().doc === b.id);
      await choose(page, 'Beta');
      await current(page, 'Beta');
      assert.equal(await visiblePage(page, 1), 'Fixture 1 page 1');
      await newState;
      const writesBeforeRelease = requests.length;
      // An older successful write still belongs to Alpha. In Beta neither
      // the selected document nor an open offset editor should be changed.
      await page.click('#btn-page-offset');
      await page.fill('#offset-input', '19');
      const oldResponse = page.waitForResponse(response =>
        response.url().endsWith('/api/doc/meta') && response.request().postDataJSON().pdf_offset === -40);
      await release();
      await (await oldResponse).finished();
      await page.waitForTimeout(300);
      assert.deepEqual(await page.evaluate(() => ({
        reader: window.__pdfReaderBridge.doc.name,
        state: window.__pdfReaderM1.state.doc.name,
      })), { reader: 'Beta.pdf', state: 'Beta.pdf' });
      assert.equal(await page.locator('#offset-popover').isVisible(), true);
      assert.equal(await page.locator('#offset-input').inputValue(), '19');
      assert.ok(requests.slice(writesBeforeRelease).every(doc => doc === b.id));
      assert.equal((await api(page, '/api/doc', { doc: a.id })).doc.pdf_offset, -40);
      await hold.unroute();
      await page.close();
    },
    async position() {
      const page = await open(alpha, { deferPositionTimer: true });
      await register(page, beta);
      await jump(page, 4);
      const a = await page.evaluate(() => window.__pdfReaderBridge.doc.id);
      const saved = page.waitForResponse(response => {
        if (!response.url().endsWith('/api/doc/meta')) return false;
        const body = response.request().postDataJSON();
        return response.ok() && body.doc === a && body.last_page === 4;
      }, { timeout: 5_000 });
      const switchedAndSaved = Promise.all([saved, choose(page, 'Beta')]);
      await current(page, 'Beta');
      await switchedAndSaved;
      assert.equal((await api(page, '/api/doc', { doc: a })).doc.last_page, 4);
      await choose(page, 'Alpha');
      await current(page, 'Alpha');
      assert.equal(await visiblePage(page, 4), 'Fixture 0 page 4');
      assert.equal(await page.evaluate(() => window.__pdfReaderBridge.page), 4);
      await page.close();
    },
    async closePosition() {
      // Close just the tab. Shutting down its browser context would also
      // terminate outstanding network requests, unlike a normal tab close.
      const context = await browser.newContext({ locale: 'en-US' });
      const page = await open(alpha, { context, deferPositionTimer: true });
      const doc = await page.evaluate(() => window.__pdfReaderBridge.doc);
      const target = doc.last_page === 2 ? 3 : 2;
      await jump(page, target);
      const closed = page.waitForEvent('close');
      await page.close({ runBeforeUnload: true });
      await closed;
      const reopened = await open(alpha, { resume: true });
      assert.equal((await api(reopened, '/api/doc', { doc: doc.id })).doc.last_page, target,
        'closing a tab before debounce must save its latest turn to the live gateway');
      await reopened.waitForFunction(n => window.__pdfReaderBridge.page === n, target);
      assert.equal(await visiblePage(reopened, target), 'Fixture 0 page ' + target);
      await reopened.close();
      await context.close();
    },
    async hiddenPosition() {
      const page = await open(alpha);
      const writes = [];
      page.on('request', request => {
        if (!request.url().endsWith('/api/doc/meta')) return;
        const n = request.postDataJSON()?.last_page;
        if (n) writes.push(n);
      });
      const held = await holdResponse(page, '/api/doc/meta', body => body.last_page === 2);
      await jump(page, 2);
      const release = await held.wait();
      try {
        await jump(page, 3);
        await jump(page, 4);
        assert.deepEqual(writes, [2], 'ordinary rapid turns are debounced');
        const saved = page.waitForResponse(response => response.url().endsWith('/api/doc/meta')
          && response.request().postDataJSON()?.last_page === 4);
        await page.evaluate(() => {
          Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
          document.dispatchEvent(new Event('visibilitychange'));
        });
        assert.ok((await saved).ok(), 'a hidden tab must send the latest turn before the older response arrives');
        await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pagehide')));
      } finally {
        const earlier = page.waitForResponse(response => response.url().endsWith('/api/doc/meta')
          && response.request().postDataJSON()?.last_page === 2);
        await release();
        await (await earlier).finished();
      }
      const id = await page.evaluate(() => window.__pdfReaderBridge.doc.id);
      assert.equal((await api(page, '/api/doc', { doc: id })).doc.last_page, 4);
      assert.deepEqual(writes, [2, 4], 'hide and pagehide must not replay a turn');
      await held.unroute();
      await page.close();
    },
    async failedPosition() {
      const page = await open(alpha, { deferPositionTimer: true });
      await register(page, beta);
      const doc = await page.evaluate(() => window.__pdfReaderBridge.doc);
      const [target, next] = [2, 3, 4].filter(n => n !== doc.last_page);
      await page.evaluate(() => {
        const fetch = window.sidecar.fetch;
        window.positionAttempts = [];
        window.sidecar.fetch = (path, init) => {
          const n = path === '/api/doc/meta' && JSON.parse(init.body).last_page;
          if (n) {
            const attempt = window.positionAttempts.push([n, init.keepalive]);
            if (attempt === 1) return new Promise((_, reject) => {
              window.rejectEarlier = () => reject(new Error('private transport detail'));
            });
            if (attempt === 2) return Response.json({ ok: false, error: 'private gateway detail' });
          }
          return fetch(path, init);
        };
      });
      const flush = () => page.evaluate(() => {
        // Exercise the embedded RequestInit path with the authenticated test preload.
        window.__PDF_READER_STANDALONE__ = false;
        try { window.dispatchEvent(new PageTransitionEvent('pagehide')); }
        finally { window.__PDF_READER_STANDALONE__ = true; }
      });
      await jump(page, 4);
      await flush();
      await jump(page, target);
      const warning = page.waitForEvent('console', msg =>
        msg.type() === 'warning' && msg.text().includes('Reading position'));
      await flush();
      const message = (await warning).text();
      for (const detail of ['private', doc.id, doc.fp, doc.path]) assert.ok(!message.includes(detail));
      await page.evaluate(() => window.rejectEarlier());
      await flush();

      await choose(page, 'Beta');
      await current(page, 'Beta');
      await choose(page, 'Alpha');
      await current(page, 'Alpha');
      await page.waitForFunction(n => window.__pdfReaderBridge.page === n, target);
      assert.equal((await api(page, '/api/doc', { doc: doc.id })).doc.last_page, doc.last_page);
      assert.deepEqual(await page.evaluate(() => window.positionAttempts), [[4, true], [target, true]],
        'keep the latest failed turn locally without replaying either uncertain write');

      const saved = page.waitForResponse(response => response.url().endsWith('/api/doc/meta')
        && response.request().postDataJSON()?.last_page === next);
      await jump(page, next);
      await flush();
      assert.ok((await saved).ok());
      assert.equal((await api(page, '/api/doc', { doc: doc.id })).doc.last_page, next);
      await page.close();
    },
    async crossTabPosition() {
      const older = await open(alpha), newer = await open(alpha);
      const doc = await older.evaluate(() => window.__pdfReaderBridge.doc);
      const isPosition = n => response => response.url().endsWith('/api/doc/meta')
        && response.request().postDataJSON()?.last_page === n;
      const nextPosition = async (page, n) => {
        const write = page.waitForResponse(isPosition(n));
        await jump(page, n);
        return write;
      };

      // The earlier user action's request hasn't reached the gateway yet.
      let earlierArrived, releaseEarlier;
      const earlier = new Promise(resolve => { earlierArrived = resolve; });
      const delayedWrite = async route => {
        if (route.request().postDataJSON()?.last_page !== 4) return route.continue();
        await new Promise(resolve => { releaseEarlier = resolve; earlierArrived(); });
        await route.continue();
      };
      await older.route('**/api/doc/meta', delayedWrite);
      const earlierWrite = nextPosition(older, 4);
      try {
        await earlier;
        assert.ok((await nextPosition(newer, 3)).ok());
      } finally {
        releaseEarlier?.();
      }
      assert.ok((await earlierWrite).ok(), 'ignore a superseded request without a conflict');
      await older.unroute('**/api/doc/meta', delayedWrite);
      assert.equal((await api(newer, '/api/doc', { doc: doc.id })).doc.last_page, 3);
      const restoredWrites = [];
      const reopened = await open(alpha, { resume: true, prepare: page => page.on('request', request => {
        if (request.url().endsWith('/api/doc/meta') && request.postDataJSON()?.last_page !== undefined) {
          restoredWrites.push(request.postDataJSON());
        }
      }) });
      assert.equal(await visiblePage(reopened, 3), 'Fixture 0 page 3');
      await register(reopened, beta);
      await choose(reopened, 'Beta'); // Would flush a pending save from a passive restore.
      await current(reopened, 'Beta');
      assert.equal(restoredWrites.length, 0);
      await reopened.close();

      // The reverse delivery order must not create a lost-update conflict.
      // Both panes observed the same edition and may not have polled yet.
      const oldFirst = await holdResponse(older, '/api/doc/meta', body => body.last_page === 2);
      const oldAck = nextPosition(older, 2);
      const releaseOld = await oldFirst.wait();
      try {
        assert.ok((await nextPosition(newer, 1)).ok());
      } finally {
        await releaseOld();
      }
      const completed = await oldAck;
      assert.ok(completed.ok());
      await oldFirst.unroute();
      const retry = await api(older, '/api/doc/meta', completed.request().postDataJSON());
      assert.ok(retry.ok, 'replaying a known request remains successful');
      assert.equal((await api(newer, '/api/doc', { doc: doc.id })).doc.last_page, 1);
      assert.equal((await api(older, '/api/doc/meta', { doc: doc.id, fp: doc.fp, last_page: 4 })).doc.last_page, 1,
        'an unstamped legacy pane cannot overwrite an ordered position');
      await older.close();
      await newer.close();
    },
    async positionGuards() {
      const page = await open(alpha);
      const changing = join(root, 'Edition.pdf');
      // Keep a unique path and fingerprint, independent of the other tests.
      execFileSync(python, ['-c', `
import pymupdf, sys
with pymupdf.open() as pdf:
    for n in range(4):
        pdf.new_page().insert_text((84, 100), f'Old edition page {n + 1}')
    pdf.save(sys.argv[1])
`, changing]);
      const first = await register(page, changing);
      const original = { doc: first.id, fp: first.fp, last_page: 2 };
      const time = await page.evaluate(() => Math.round((performance.timeOrigin + performance.now()) * 1000));
      const lowID = '0'.repeat(32), highID = 'f'.repeat(32);
      const save = args => api(page, '/api/doc/meta', { ...original, ...args });
      assert.equal((await save({ last_page_intent: [time - 301_000_000, lowID] })).doc.last_page, 1);
      assert.equal((await save({ last_page_intent: [time + 30_000_000, highID] })).doc.last_page, 1);
      // Arrival-order independence also holds for exact timestamp ties.
      assert.equal((await save({ last_page_intent: [time, lowID] })).doc.last_page, 2);
      const latest = await save({ last_page: 3, last_page_intent: [time, highID] });
      assert.equal(latest.doc.last_page, 3);
      assert.equal((await save({ last_page_intent: [time, lowID] })).doc.last_page, 3);
      assert.equal((await save({ last_page: 3, last_page_intent: [time, highID] })).doc.last_page, 3);
      const offset = await api(page, '/api/doc/meta', { doc: first.id, fp: first.fp, pdf_offset: 3 });
      assert.deepEqual(offset.doc.last_page_intent, latest.doc.last_page_intent);

      copyFileSync(beta, changing);
      const next = await register(page, changing);
      assert.equal(next.id, first.id);
      assert.notEqual(next.fp, first.fp);
      assert.equal(next.last_page, 1);
      assert.equal(next.last_page_intent, undefined);
      assert.equal((await save({ last_page_intent: [time + 1, highID] })).ok, false);
      assert.equal((await save({ fp: next.fp, last_page_intent: [time, lowID] })).doc.last_page, 2);
      await page.close();
    },
    async drawer() {
      const page = await open(alpha);
      const b = await register(page, beta);
      await page.evaluate(async () => {
        const bridge = window.__pdfReaderBridge;
        await bridge.saveItem({ kind: 'highlight', page: 1, quote: 'Fixture 0',
          rects: [[0.14, 0.111, 0.12, 0.02]], color: 'yellow', comment: 'The Alpha-only card' });
        bridge.afterItemsChanged();
      });
      await page.click('#btn-drawer');
      await page.getByText('The Alpha-only card', { exact: true }).waitFor();
      const hold = await holdResponse(page, '/api/doc', body => body.doc === b.id);
      await choose(page, 'Beta');
      const release = await hold.wait();
      try {
        await current(page, 'Beta');
        assert.equal(await visiblePage(page, 1), 'Fixture 1 page 1');
        assert.equal(await page.getByText('The Alpha-only card', { exact: true }).count(), 0);
      } finally {
        await release();
      }
      await page.waitForFunction(() => window.__pdfReaderBridge?.itemsReady);
      await hold.unroute();
      await page.close();
    },
    async rangeOpenFailure() {
      const page = await open(alpha);
      await register(page, large);
      let failures = 0;
      await page.route('**/api/pdf/range', route => {
        if (route.request().postDataJSON().begin < 19_000_000) return route.continue();
        failures++;
        return route.fulfill({ status: 503, json: { error: 'Fixture: tail unavailable' } });
      });
      await choose(page, 'Large');
      await page.getByText(/Fixture: tail unavailable/).waitFor();
      assert.equal(failures, 2, 'a range read still gets one retry');
      assert.equal(await page.locator('#loading').isVisible(), false);
      await current(page, 'Alpha');
      assert.equal(await visiblePage(page, 1), 'Fixture 0 page 1');
      await page.unroute('**/api/pdf/range');
      await choose(page, 'Large');
      await current(page, 'Large');
      assert.equal(await visiblePage(page, 1), 'Fixture 3 page 1');
      await page.close();
    },
    async rangePageFailure() {
      const page = await open(large);
      assert.equal(await visiblePage(page, 1), 'Fixture 3 page 1');
      let failures = 0;
      await page.route('**/api/pdf/range', route => {
        const begin = route.request().postDataJSON().begin;
        if (begin < 8_000_000 || begin > 14_000_000) return route.continue();
        failures++;
        return route.fulfill({ status: 503, json: { error: 'Fixture: page unavailable' } });
      });
      await jump(page, 13);
      await page.getByRole('alert').filter({ hasText: 'Part of this PDF could not be read.' }).waitFor();
      assert.ok(failures >= 2);
      assert.equal(await page.locator('#viewer canvas').count(), 0, 'the broken PDF is torn down, not left loading');
      await page.unroute('**/api/pdf/range');
      await page.getByRole('button', { name: 'Reopen PDF' }).click();
      assert.equal(await visiblePage(page, 13), 'Fixture 3 page 13');
      assert.equal(await page.locator('#loading').isVisible(), false);
      await page.close();
    },
    async range() {
      const page = await open(large);
      assert.equal(await visiblePage(page, 1), 'Fixture 3 page 1');
      const b = await register(page, beta);
      const requests = [];
      page.on('request', request => {
        if (request.url().endsWith('/api/pdf/range')) requests.push(request.postDataJSON());
      });
      await page.route('**/api/pdf', route => route.request().postDataJSON().doc === b.id
        ? route.fulfill({ status: 503, json: { error: 'Fixture: could not open Beta PDF' } }) : route.continue());
      await choose(page, 'Beta');
      await page.getByText('Fixture: could not open Beta PDF', { exact: true }).waitFor();
      await jump(page, 13);
      assert.equal(await visiblePage(page, 13), 'Fixture 3 page 13');
      assert.ok(requests.length, 'distant page must use the old range transport after the failed switch');
      await page.close();
    },
  };
  const names = process.argv.slice(2);
  for (const name of names.length ? names : Object.keys(cases)) {
    await cases[name]();
    console.log('Reader lifecycle:', name, 'passed');
  }
  assert.deepEqual(errors, []);
} finally {
  await browser?.close();
  if (gateway && gateway.exitCode === null && gateway.signalCode === null) {
    const stopped = once(gateway, 'exit');
    gateway.kill();
    await stopped;
  }
  rmSync(root, { recursive: true, force: true });
}
