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
      // Exercise the destination control without ever pointing at a real CLI.
      PDF_READER_ORCA_WORKTREE: root, PDF_READER_ORCA_BIN: process.execPath, ORCA_CLI_COMMAND: '',
      PDF_READER_ORCA_ISOLATED_AGENTS: 'codex',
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

  const empty = await browser.newPage({ viewport: { width: 320, height: 300 }, locale: 'en-US' });
  await empty.goto(new URL('/', url).href);
  await empty.locator('#btn-empty-open').waitFor();
  assert.deepEqual(await empty.locator('#topbar :is(button,input):visible').evaluateAll(els => els.map(el => el.id)),
    ['btn-library', 'btn-settings', 'btn-more']);
  await empty.locator('#btn-library').press('Space');
  assert.equal(await empty.locator('#btn-pick:focus').count(), 1);
  await empty.keyboard.press('Escape');

  // A host may paint the reader via an inherited token on a transparent root.
  for (const [surface, background, theme] of [
    ['color(display-p3 .12 .14 .15)', 'transparent', 'dark'],
    ['oklch(96% .01 80)', 'transparent', 'light'],
    ['unsupported-color', 'transparent', 'light'],
    ['unsupported-color', '#181818', 'dark'],
    ['currentColor', '#181818', 'light'],
    ['transparent', '#181818', 'dark'],
    ['', '#fafafa', 'light'],
  ]) {
    const actual = await empty.evaluate(async ([surface, background]) => {
      const root = document.documentElement;
      root.style.color = '#fafafa';
      root.style.backgroundColor = background;
      root.style.setProperty('--host-surface', surface);
      root.style.setProperty('--background', surface ? 'var(--host-surface)' : '');
      await new Promise(requestAnimationFrame);
      return root.dataset.theme;
    }, [surface, background]);
    assert.equal(actual, theme, `Host surface ${surface} over ${background}`);
  }
  await empty.close();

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
  for (const [action, number] of [['back', 1], ['forward', 2]]) {
    await mobile.locator('#btn-more').press('Enter');
    await mobile.locator('#mi-jump-' + action).press('Enter');
    await at(mobile, number);
    assert.equal(await mobile.locator('#btn-more:focus').count(), 1);
    await mobile.keyboard.press('Shift+Tab');
    assert.equal(await mobile.locator('#btn-settings:focus').count(), 1);
  }
  await mobile.close();

  const page = await open({ viewport: { width: 1280, height: 820 } });
  const viewer = page.locator('#viewer-container');
  const scroll = await viewer.evaluate(el => {
    el.scrollTop = 160;
    return el.scrollTop;
  });
  assert.ok(scroll > 0);
  for (const [trigger, popup] of [['#btn-library', '#library-menu'], ['#btn-more', '#more-menu']]) {
    const button = page.locator(trigger);
    await button.press('Enter');
    const menu = page.locator(popup);
    const actions = menu.getByRole('menuitem');
    assert.ok(await actions.first().evaluate(el => el === document.activeElement), 'Open on the first action');
    for (const key of ['ArrowRight', 'ArrowLeft', 'n', 'h', 'a', 'k']) {
      await page.keyboard.press(key);
      assert.equal(await page.locator('#page-input').inputValue(), '1', key);
      assert.equal(await page.locator('#notes-split:visible, body.pen-on, body.area-on, #knowledge-map[open]').count(), 0, key);
      assert.ok(await actions.first().evaluate(el => el === document.activeElement), key);
    }
    for (const [key, index] of [['ArrowDown', 1], ['Home', 0], ['ArrowUp', -1], ['ArrowDown', 0], ['End', -1]]) {
      await page.keyboard.press(key);
      assert.ok(await actions.nth(index).evaluate(el => el === document.activeElement), key);
    }
    await page.keyboard.press('Escape');
    assert.equal(await menu.isVisible(), false);
    assert.ok(await button.evaluate(el => el === document.activeElement));
    assert.equal(await button.getAttribute('aria-expanded'), 'false');
    assert.equal(await viewer.evaluate(el => el.scrollTop), scroll);
  }
  await page.locator('#btn-library').press('ArrowDown');
  await page.keyboard.press('Tab');
  assert.equal(await page.locator('#library-menu').isVisible(), false);
  assert.equal(await page.locator('#page-input:focus').count(), 1, 'Tab resumes after the library trigger');
  await page.locator('#btn-page-offset').press('Enter');
  assert.equal(await page.locator('#offset-input:focus').count(), 1);
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('#btn-page-offset:focus').count(), 1);
  assert.equal(await viewer.evaluate(el => el.scrollTop), scroll);
  await viewer.evaluate(el => { el.scrollTop = 0; });
  await page.locator('#btn-drawer').press('Enter');
  assert.equal(await page.locator('#drawer button:focus').count(), 1);
  await page.locator('#btn-find').press('Enter');
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('#btn-find:focus').count(), 1);
  assert.ok(await page.locator('#drawer').isVisible(), 'Escape closes only the topmost panel');
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('#btn-drawer:focus').count(), 1);
  await page.locator('#btn-more').click();
  assert.equal(await page.locator('#mi-jump-back').isVisible(), false);
  await page.locator('#btn-more').click();

  // Drive the real window capture listener as well as the local controls.
  const pageNumber = () => page.locator('#page-input').inputValue();
  const focused = locator => locator.evaluate(el => el === document.activeElement);
  async function checkPanel(scope, selected) {
    const panel = scope.getByRole('tabpanel');
    assert.equal(await selected.getAttribute('aria-selected'), 'true');
    assert.equal(await selected.getAttribute('aria-controls'), await panel.getAttribute('id'));
    assert.equal(await panel.getAttribute('aria-labelledby'), await selected.getAttribute('id'));
    assert.equal(await scope.getByRole('tab', { selected: true }).count(), 1);
    assert.equal(await scope.locator('[role=tab][tabindex="0"]').count(), 1);
  }
  await viewer.press('ArrowRight');
  await at(page, 2);
  const drawer = page.locator('#drawer');
  const contents = drawer.getByRole('tab', { name: 'Contents' });
  const notes = drawer.getByRole('tab', { name: /^Notes/ });
  await page.locator('#btn-drawer').press('Enter');
  assert.ok(await focused(notes));
  for (const [key, tab] of [['ArrowLeft', contents], ['ArrowRight', notes], ['ArrowRight', contents], ['End', notes]]) {
    await page.keyboard.press(key);
    assert.equal(await pageNumber(), '2', key);
    assert.ok(await focused(tab), key);
    await checkPanel(drawer, tab);
  }
  await page.locator('#drawer-close').click();
  assert.ok(await focused(viewer), 'Pointer dismissal returns to reading');
  await page.locator('#btn-drawer').click();
  await page.keyboard.press('Escape');
  assert.ok(await focused(viewer), 'A pointer-opened drawer does not pin focus to the toolbar');

  await page.locator('#btn-page-note').click();
  await page.waitForFunction(() => !document.querySelector('#ns-textarea').disabled && !!window.katex);
  const split = page.locator('#notes-split');
  const separator = page.getByRole('separator', { name: /notes/i });
  const editor = page.locator('#ns-textarea');
  await page.locator('#ns-textarea:focus').waitFor();
  assert.equal(await separator.getAttribute('aria-controls'), 'notes-split');
  assert.equal(await separator.getAttribute('aria-orientation'), 'vertical');
  assert.equal(await separator.getAttribute('aria-valuemin'), '30');
  assert.equal(await separator.getAttribute('aria-valuemax'), '65');

  // Issue a reader command between the layout change and the next fit-width
  // frame. A page-number check alone can pass before the old page reappears.
  const waitForFit = () => page.waitForFunction(() => {
    const width = document.querySelector('#viewer-container').clientWidth;
    return Math.abs(document.querySelector('.page').offsetWidth - width) < 2;
  });
  async function duringResize(resizeKey, command) {
    await viewer.evaluate((el, command) => {
      const width = el.clientWidth;
      window.resizeResult = null;
      const observer = new ResizeObserver(() => {
        if (el.clientWidth === width) return;
        observer.disconnect();
        el.focus({ preventScroll: true });
        el.dispatchEvent(new KeyboardEvent('keydown', { ...command, bubbles: true, cancelable: true }));
        const page = window.__pdfReaderBridge.page;
        const zoom = document.querySelector('#btn-zoom-mode').textContent;
        requestAnimationFrame(() => { window.resizeResult = { page, zoom }; });
      });
      observer.observe(el);
    }, command);
    await separator.press(resizeKey);
    return (await page.waitForFunction(() => window.resizeResult)).jsonValue();
  }
  await waitForFit();
  assert.equal((await duringResize('ArrowRight', { key: 'ArrowLeft' })).page, 1);
  await waitForFit();
  assert.equal(await pageNumber(), '1', 'Refitting must keep the new page');
  assert.ok(await viewer.evaluate(el => Math.abs(el.scrollTop - el.querySelector('.page').offsetTop) < 2));
  const zoomErrors = [];
  page.on('console', msg => {
    if (msg.type() === 'error' && /unknown zoom/i.test(msg.text())) zoomErrors.push(msg.text());
  });
  const { zoom } = await duringResize('Home', { key: '=', ctrlKey: true });
  assert.match(zoom, /%$/);
  assert.equal(await page.locator('#btn-zoom-mode').textContent(), zoom);
  assert.deepEqual(zoomErrors, []);
  await viewer.press('Control+0');
  await viewer.press('ArrowRight');
  await at(page, 2);

  await separator.focus();
  for (const [key, pct] of [['ArrowLeft', 46], ['ArrowRight', 44], ['ArrowRight', 42], ['Home', 44]]) {
    await page.keyboard.press(key);
    assert.equal(await pageNumber(), '2', key);
    assert.ok(await focused(separator));
    assert.equal(await separator.getAttribute('aria-valuenow'), String(pct));
    const width = (await split.boundingBox()).width;
    assert.ok(Math.abs(width - (await page.locator('#stage').boundingBox()).width * pct / 100) < 1);
  }
  await viewer.press('ArrowLeft');
  await at(page, 1);
  const pageTab = split.getByRole('tab', { name: /^Page 1/ });
  const bookTab = split.getByRole('tab', { name: 'Book Notes' });
  await editor.fill('Page draft');
  await editor.press('ArrowLeft');
  assert.equal(await editor.evaluate(el => el.selectionStart), 'Page draf'.length);
  await pageTab.press('ArrowRight');
  assert.ok(await focused(bookTab));
  await checkPanel(split, pageTab);
  assert.equal(await pageNumber(), '1');
  assert.equal(await editor.inputValue(), 'Page draft');
  await page.keyboard.press('Enter');
  await split.getByRole('tabpanel', { name: 'Book Notes' }).waitFor();
  await page.locator('#ns-textarea:enabled').waitFor();
  await checkPanel(split, bookTab);
  assert.ok(await focused(bookTab));
  await page.keyboard.press('Home');
  assert.ok(await focused(pageTab));
  await checkPanel(split, bookTab);
  await page.keyboard.press('Space');
  await split.getByRole('tabpanel', { name: /^Page 1/ }).waitFor();
  assert.equal(await editor.inputValue(), 'Page draft');
  await page.setViewportSize({ width: 630, height: 820 });
  await page.locator('#split-resizer').waitFor({ state: 'hidden' });
  await page.setViewportSize({ width: 320, height: 620 });
  const header = await split.locator('.ns-head').boundingBox();
  const close = await split.locator('#ns-close').boundingBox();
  assert.ok(close.y + close.height <= header.y + header.height, 'Wrapped controls stay in the header');
  const preview = page.locator('#ns-preview');
  for (const [width, height] of [[320, 620], [410, 310], [320, 310], [320, 620]]) {
    await page.setViewportSize({ width, height });
    for (const field of [editor, preview]) {
      const lines = await field.evaluate(el => {
        const style = getComputedStyle(el);
        const box = el.getBoundingClientRect();
        const pane = el.parentElement.getBoundingClientRect();
        const visible = Math.min(box.bottom, pane.bottom, innerHeight) - Math.max(box.top, pane.top);
        return (visible - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom)) / parseFloat(style.lineHeight);
      });
      assert.ok(lines >= 2, `${width}×${height} needs at least two visible lines`);
    }
    const input = await editor.boundingBox(), output = await preview.boundingBox();
    assert.ok(height === 310 ? output.x >= input.x + input.width : output.y >= input.y + input.height);
    assert.equal(await editor.inputValue(), 'Page draft');
    assert.match(await preview.innerText(), /Page draft/);
  }
  await editor.press('Escape');
  assert.ok(await focused(viewer));

  // The two panels must keep independent drafts even when only one fits.
  const launcher = page.locator('#reader-chat-open');
  const question = page.locator('#reader-chat-question');
  const drawerButton = page.locator('#btn-drawer');
  const chatRequests = [];
  page.on('request', request => {
    const path = new URL(request.url()).pathname;
    if (path === '/api/reader-orca' && request.method() === 'POST') {
      const body = request.postDataJSON();
      // Opening the pane may read the local preference without discovering agents.
      if (body?.op === 'default_get' && Object.keys(body).length === 1) return;
    }
    if (path === '/api/reader-orca' || path === '/api/reader-chat') chatRequests.push(path);
  });
  async function hit(locator, checkGutter = false) {
    await page.waitForFunction(({ id, checkGutter }) => {
      const el = document.getElementById(id);
      const r = el.getBoundingClientRect();
      if (checkGutter && (r.top < document.querySelector('#viewer-container').getBoundingClientRect().bottom
          || r.right > document.querySelector('#drawer').getBoundingClientRect().left)) return false;
      return el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
    }, { id: await locator.getAttribute('id'), checkGutter });
  }
  await launcher.click();
  await question.fill('Keep my question');
  await drawerButton.press('Enter');
  await hit(launcher);
  assert.ok(await focused(notes));
  await page.locator('#fchip-note').click();
  await drawer.locator('.m1-edit').first().click();
  const comment = drawer.locator('.m1-dual-textarea');
  await comment.fill('Keep my annotation');
  for (const width of [320, 390, 400]) {
    await page.setViewportSize({ width, height: 660 });
    await hit(launcher, true);
    // Leave and return to the same drawer width before a resize can be observed.
    const reopened = await launcher.evaluate(button => {
      const drawer = document.getElementById('drawer');
      const trigger = document.getElementById('btn-drawer');
      button.click();
      const focusedQuestion = document.activeElement.id === 'reader-chat-question' && !drawer.getClientRects().length;
      trigger.focus();
      trigger.click();
      const r = button.getBoundingClientRect();
      return {
        focusedQuestion, focus: document.activeElement.id,
        question: document.getElementById('reader-chat-question').value,
        annotation: drawer.querySelector('.m1-dual-textarea')?.value,
        collapsed: document.getElementById('reader-chat').hidden,
        hit: button.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)),
        inGutter: r.top >= document.getElementById('viewer-container').getBoundingClientRect().bottom
          && r.right <= drawer.getBoundingClientRect().left,
      };
    });
    assert.deepEqual(reopened, {
      focusedQuestion: true, focus: 'tab-notes', question: 'Keep my question', annotation: 'Keep my annotation',
      collapsed: true, hit: true, inGutter: true,
    }, `Same-frame drawer reopen at ${width}px`);
    // The next layout frame can hide an overflow that was present on focus.
    await question.evaluate(input => {
      window.chatAtFocus = null;
      input.addEventListener('focus', () => {
        const chat = document.getElementById('reader-chat');
        const pane = chat.getBoundingClientRect(), field = input.getBoundingClientRect();
        window.chatAtFocus = {
          visible: field.width > 0 && field.height > 0
            && field.left >= Math.max(0, pane.left) && field.right <= Math.min(innerWidth, pane.right)
            && field.top >= Math.max(0, pane.top) && field.bottom <= Math.min(innerHeight, pane.bottom),
          overflow: chat.scrollWidth - chat.clientWidth,
        };
      }, { once: true });
    });
    await launcher.click();
    await drawer.waitFor({ state: 'hidden' });
    assert.ok(await focused(question));
    assert.deepEqual(await page.evaluate(() => window.chatAtFocus), { visible: true, overflow: 0 },
      `Chat must fit when its input receives focus at ${width}px`);
    assert.equal(await question.inputValue(), 'Keep my question');
    for (const id of ['question', 'channel', 'send', 'collapse']) await hit(page.locator('#reader-chat-' + id));
    assert.ok(await page.locator('#reader-chat').evaluate(el => el.scrollWidth <= el.clientWidth));
    await drawerButton.press('Enter');
    await hit(launcher);
    assert.equal(await page.locator('#fchip-note.active').count(), 1);
    assert.equal(await comment.inputValue(), 'Keep my annotation');
  }
  await page.setViewportSize({ width: 1050, height: 780 });
  await launcher.click();
  await hit(question);
  assert.ok(await drawer.isVisible());
  await comment.focus();
  await page.setViewportSize({ width: 320, height: 660 });
  await hit(launcher);
  assert.ok(await focused(comment));
  await comment.press('Escape');
  await contents.click();
  await drawer.locator('.toc-item').first().press('Enter');
  assert.ok(await focused(drawerButton));
  assert.ok(!await drawer.isVisible());
  await page.locator('#btn-page-note').press('Enter');
  await page.locator('#ns-textarea:focus').waitFor();

  // When the stacked split stops fitting, keep the active editor reachable.
  const resizePane = async (width, height) => {
    await page.setViewportSize({ width, height });
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  };
  const shell = page.locator('#viewer-shell');
  await resizePane(410, 310);
  assert.ok((await shell.boundingBox()).height < 220);
  await launcher.click();
  await question.fill('Short pane draft');
  for (const [width, height, showNotes] of [
    [395, 311, false], [600, 490, true], [540, 410, false], [600, 490, true],
  ]) {
    await resizePane(width, height);
    assert.equal(await split.isVisible(), showNotes, `Notes at ${width}×${height}`);
    assert.ok((await shell.boundingBox()).height >= 220);
    assert.ok(await focused(question));
    assert.equal(await question.inputValue(), 'Short pane draft');
    await hit(question);
  }
  await editor.focus();
  await resizePane(540, 410);
  await hit(launcher);
  assert.ok(await focused(editor));
  assert.equal(await editor.inputValue(), 'Page draft');

  await page.setViewportSize({ width: 640, height: 660 });
  await separator.waitFor();
  await launcher.click();
  await hit(question);
  for (let i = 0; i < 3; i++) await separator.press('ArrowLeft');
  await hit(launcher);
  assert.ok(await focused(separator));
  await launcher.click();
  await hit(question);
  assert.ok(!await split.isVisible());
  await question.press('Escape');
  await separator.waitFor();
  await separator.press('Home');
  assert.equal(await editor.inputValue(), 'Page draft');
  await editor.focus();
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('#btn-page-note:focus').count(), 1);
  assert.deepEqual(chatRequests, []);
  await page.setViewportSize({ width: 1280, height: 820 });
  await page.locator('#btn-page-note').click();
  await separator.waitFor();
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
