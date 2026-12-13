// Exercise lazy graph recovery through the real reader and local HTTP gateway.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const { chromium } = createRequire(import.meta.url)('playwright');
const root = mkdtempSync(join(tmpdir(), 'reader-graph-loader-'));
const pdf = join(root, 'Graph retry.pdf');
const python = process.env.PDF_READER_PYTHON || 'python3';
const styles = 'link[rel=stylesheet][href^="/knowledge.css"]';
let gateway, browser;

try {
  execFileSync(python, ['-c', `
import pymupdf, sys
book = pymupdf.open()
book.new_page().insert_text((72, 72), 'Knowledge graph retry fixture.')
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
  async function start() {
    const page = await browser.newPage({ viewport: { width: 1220, height: 780 }, locale: 'en-US' });
    page.setDefaultTimeout(8_000);
    page.on('pageerror', err => errors.push(err.message));
    await page.clock.install();
    await page.goto(url);
    await page.waitForFunction(() => window.__pdfReaderBridge?.itemsReady);
    return page;
  }

  async function timeOut(page) {
    await page.clock.fastForward(12_100);
    await page.locator('#toast').filter({ hasText: 'Could not load the knowledge map' }).waitFor();
    assert.equal(await page.locator(styles).count(), 0, 'the failed attempt removes its stylesheet');
    assert.equal(await page.locator('#knowledge-map[open]').count(), 0);
    assert.equal(await page.locator('#doc-title').innerText(), 'Graph retry', 'the PDF reader remains open');
  }

  async function retry(page) {
    await page.click('#btn-knowledge');
    const map = page.locator('#knowledge-map[open]');
    await map.locator('.kg-add').waitFor();
    assert.deepEqual(await page.locator(styles).evaluateAll(links => links.map(link => [link.media, !!link.sheet])),
      [['all', true]], 'only the current successful attempt applies a stylesheet');
    assert.equal(await map.evaluate(dialog => getComputedStyle(dialog).display), 'flex');
    return map;
  }

  for (const stall of ['headers', 'body']) {
    const page = await start();
    await page.evaluate(stall => {
      const transport = window.sidecar.fetch.bind(window.sidecar);
      const probe = window.graphProbe = { calls: 0, aborts: 0, reached: false, lateBodyReads: 0 };
      if (stall === 'headers') window.__PDF_READER_STANDALONE__ = false; // serialized host bridge
      window.sidecar.fetch = async (path, opts) => {
        if (stall === 'headers' && opts?.signal) throw new Error('Cannot serialize AbortSignal');
        if (!path.startsWith('/modules/knowledge.js?') || ++probe.calls > 1) return transport(path, opts);
        // Simulate a host bridge that observes the signal but doesn't honor it.
        opts.signal?.addEventListener('abort', () => { probe.aborts++; });
        const response = await transport(path, { ...opts, signal: undefined });
        const source = await response.text() + '\nwindow.staleGraphModuleRan = true;';
        if (stall === 'headers') {
          return new Promise(resolve => {
            probe.release = () => resolve({ ok: true, status: 200, text() {
              probe.lateBodyReads++;
              return Promise.resolve(source);
            } });
            probe.reached = true;
          });
        }
        return { ok: true, status: 200, text() {
          return new Promise(resolve => {
            probe.release = () => resolve(source);
            probe.reached = true;
          });
        } };
      };
    }, stall);
    await page.click('#btn-knowledge');
    await page.waitForFunction(() => window.graphProbe.reached);
    await page.click('#btn-knowledge');
    assert.equal(await page.evaluate(() => window.graphProbe.calls), 1, 'duplicates share a single in-flight attempt');
    assert.equal(await page.locator(styles).getAttribute('media'), 'not all');
    await timeOut(page);
    assert.equal(await page.evaluate(() => window.graphProbe.aborts), stall === 'body' ? 1 : 0,
      'signal only known transports, even if a wrapper ignores it');

    const map = await retry(page); // The first response is still stalled.
    await page.evaluate(async () => {
      window.graphProbe.release();
      // Let stale fetch/body continuations and any queued module import run.
      await Promise.resolve();
      await Promise.resolve();
    });
    await page.clock.runFor(50);
    assert.equal(await page.evaluate(() => window.staleGraphModuleRan), undefined, 'late modules never evaluate');
    if (stall === 'headers') {
      assert.equal(await page.evaluate(() => window.graphProbe.lateBodyReads), 0, 'do not read a late response body');
    }
    assert.equal(await page.locator(styles).count(), 1);
    await map.locator('.kg-close').click();
    await retry(page);
    assert.equal(await page.evaluate(() => window.graphProbe.calls), 2, 'success is cached');
    await page.close();
  }

  const page = await start();
  let pendingStyle, releaseStyle, styleRequests = 0;
  const stylesheetRequested = new Promise(resolve => { pendingStyle = resolve; });
  const stylesheetHeld = new Promise(resolve => { releaseStyle = resolve; });
  let oldRouteDone;
  const oldRouteReleased = new Promise(resolve => { oldRouteDone = resolve; });
  await page.route(url => url.pathname === '/knowledge.css', async route => {
    if (++styleRequests > 1) return route.continue();
    pendingStyle();
    await stylesheetHeld;
    try {
      await route.fulfill({ contentType: 'text/css', body: ':root { --stale-graph-attempt: late; }' });
    } catch { /* Some engines cancel the HTTP request when the link is removed. */ }
    finally { oldRouteDone(); }
  });
  try {
    await page.click('#btn-knowledge');
    await stylesheetRequested;
    await timeOut(page);
    await retry(page);
    releaseStyle();
    await oldRouteReleased;
    await page.clock.runFor(50);
    assert.equal(await page.locator(styles).count(), 1);
    assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement)
      .getPropertyValue('--stale-graph-attempt').trim()), '', 'late CSS never paints');
    assert.equal(styleRequests, 2);
  } finally {
    releaseStyle();
  }
  assert.deepEqual(errors, [], 'abandoned asset promises must not create unhandled rejections');
  console.log('Lazy knowledge loader: stalled headers, body and CSS time out, recover and ignore late assets');
} finally {
  await browser?.close();
  if (gateway && gateway.exitCode === null && gateway.signalCode === null) {
    const stopped = once(gateway, 'exit');
    gateway.kill();
    await stopped;
  }
  rmSync(root, { recursive: true, force: true });
}
