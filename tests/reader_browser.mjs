// Optional standalone browser acceptance test. Run with Playwright and
// PyMuPDF installed: node tests/reader_browser.mjs
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdtempSync, writeFileSync, readFileSync, readdirSync, renameSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { once } from 'node:events';

const { chromium } = createRequire(import.meta.url)('playwright');
const root = mkdtempSync(join(tmpdir(), 'reader-browser-'));
const pdf = join(root, 'sample.pdf');
const dropped = join(root, 'drop.pdf');
const switchPdf = join(root, 'other-book.pdf');
const notes = join(root, 'notes');
const python = process.env.PDF_READER_PYTHON || 'python3';
let browser, server;
// Set a real loopback endpoint and key-shaped fixture. An agent-only reader
// must not contact it for annotations, chat or graph workflows.
const requests = [];
const provider = createServer((req, res) => {
  requests.push(req.url);
  res.writeHead(500).end('Unexpected provider request');
});
try {
  execFileSync(python, ['-c', `
import pymupdf, sys
doc = pymupdf.open()
page = doc.new_page()
page.insert_text((72, 72), "Gradient descent is defined as an optimization method.")
for x0, y0, x1, y1 in [(142, 285, 169, 305), (175, 270, 202, 305), (208, 250, 235, 305)]:
    page.draw_rect(pymupdf.Rect(x0, y0, x1, y1), color=(.16, .43, .78), fill=(.74, .85, .98))
for a, b in [((260, 298), (343, 298)), ((260, 298), (260, 230)), ((263, 239), (288, 273)), ((288, 273), (315, 288)), ((315, 288), (340, 291))]:
    page.draw_line(a, b, color=(.16, .43, .78), width=2)
doc.new_page()
doc.set_toc([[1, "Methods", 1], [1, "Exercises", 2]])
doc.save(sys.argv[1])
stream = doc[0].get_contents()[0]
doc.update_stream(stream, doc.xref_stream(stream) + b" " * (4 * 1024 * 1024), compress=False)
doc.save(sys.argv[2])
other = pymupdf.open()
other.new_page().insert_text((72, 72), "A different document.")
other.save(sys.argv[3])
`, pdf, dropped, switchPdf]);
  provider.listen(0, '127.0.0.1');
  await once(provider, 'listening');
  server = spawn(process.execPath, ['sidecars/reader/main.mjs', '--standalone'], {
    env: { ...process.env, PDF_READER_NOTES_DIR: notes, PDF_READER_RUN_DIR: join(root, 'run'),
      PDF_READER_HOST_AGENT: '', PDF_READER_HOST: 'claude-desktop',
      PDF_READER_AI_PROVIDER: 'openai', OPENAI_API_KEY: 'local-test',
      OPENAI_BASE_URL: 'http://127.0.0.1:' + provider.address().port, PDF_READER_PYTHON: python },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  const [output] = await once(server.stdout, 'data', { signal: AbortSignal.timeout(10000) });
  const url = String(output).match(/http:\/\/127\.0\.0\.1:\d+/)[0];
  const { gateway_protocol: protocol } = await (await fetch(url + '/healthz')).json();
  const statePath = join(root, 'run', `state-v${protocol}.json`);
  browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1180, height: 800 } });
  // An in-place update can serve new assets from a still-running old gateway.
  // Refuse to boot that mixed pair before requesting application modules/API state.
  const obsolete = await context.newPage();
  const obsoleteRequests = [];
  obsolete.on('request', r => obsoleteRequests.push(new URL(r.url()).pathname));
  await obsolete.route('**/api/health', r => r.fulfill({ json: { ok: true, mode: 'standalone' } }));
  await obsolete.goto(url + '/?file=' + encodeURIComponent(pdf));
  await obsolete.getByText(/older reader|旧版阅读器/).waitFor();
  assert.ok(obsoleteRequests.includes('/api/health'));
  assert.ok(obsoleteRequests.every(p => p !== '/app.js' && p !== '/api/ai/config' && p !== '/api/state'));
  await obsolete.close();
  const page = await context.newPage();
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
  await page.fill('#ns-textarea', 'Count \\(42\\)');
  await page.waitForSelector('#ns-preview .katex');
  await page.fill('#ns-textarea', 'Energy $E=mc^2$');
  await page.waitForSelector('#ns-preview .katex');
  await page.keyboard.press('Control+s');
  await page.waitForSelector('#ns-status-badge.is-synced');
  // A committed annotation can change the pending flag while the file
  // revision stays fixed. The next ordered poll must also clear it on ack.
  const pollUrl = '**/api/poll';
  let pendingMirror = true;
  const mockPending = async route => {
    const response = await route.fetch();
    const body = await response.json();
    assert.ok(body.markdown_revision);
    await route.fulfill({ response, json: { ...body, markdown_pending: pendingMirror } });
  };
  await page.route(pollUrl, mockPending);
  await page.waitForSelector('#ns-status-badge.is-draft');
  pendingMirror = false;
  await page.waitForSelector('#ns-status-badge.is-synced');
  await page.unroute(pollUrl, mockPending);

  // Hold a stale poll while local responses toggle the flag at one revision.
  await page.evaluate(() => {
    const fetch = window.sidecar.fetch.bind(window.sidecar);
    const onPoll = window.__pdfReaderM1.onPollUpdate;
    window.sidecar.fetch = async (path, options) => {
      if (path === '/api/annot/upsert') {
        return Response.json({ item: JSON.parse(options.body).item,
          markdown_revision: window.heldRevision, markdown_pending: window.localPending });
      }
      const response = await fetch(path, options);
      if (path !== '/api/poll') return response;
      const body = await response.json();
      window.heldRevision = body.markdown_revision;
      await new Promise(resolve => { window.releasePoll = resolve; });
      window.sidecar.fetch = fetch;
      window.__pdfReaderM1.onPollUpdate = (...args) => {
        window.__pdfReaderM1.onPollUpdate = onPoll;
        onPoll(...args);
        window.pollApplied = true;
      };
      return Response.json({ ...body, markdown_pending: true });
    };
  });
  await page.waitForFunction(() => window.heldRevision && window.releasePoll);
  for (const pending of [true, false]) {
    assert.equal(await page.evaluate(async value => {
      window.localPending = value;
      const bridge = window.__pdfReaderBridge;
      await bridge.saveItem(bridge.items[0]);
      bridge.afterItemsChanged();
      return bridge.markdownPending;
    }, pending), pending);
    await page.waitForSelector(pending ? '#ns-status-badge.is-draft' : '#ns-status-badge.is-synced');
  }
  await page.evaluate(() => window.releasePoll());
  await page.waitForFunction(() => window.pollApplied);
  assert.equal(await page.evaluate(() => window.__pdfReaderBridge.markdownPending), false);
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
  await page.click('#btn-export-pdf');
  await page.click('#pdf-export-confirm');
  await page.locator('#toast').filter({ hasText: /Save or cancel|保存或取消/ }).waitFor();
  assert.equal(readdirSync(notes).some(n => n.endsWith('.pdf')), false);
  await card.locator('textarea').focus();
  await page.keyboard.press('Control+Enter');
  await card.locator('.m1-md-preview .katex-display').waitFor();
  const md = join(notes, readdirSync(notes).find(name => name.endsWith('.md')));
  assert.doesNotMatch(readFileSync(md, 'utf8'), /Saved \$\$x\^2\$\$/);
  await page.reload();
  await page.waitForFunction(() => window.__pdfReaderBridge?.items[0]?.comment === 'Saved $$x^2$$');
  // Verify drawer always docks on the right side (never floats over PDF) even on narrow panes,
  // and notes-split docks on the right sidebar at typical 700px sidecar widths without clipping.
  await page.setViewportSize({ width: 630, height: 780 });
  await page.click('#btn-drawer');
  await page.waitForSelector('#drawer:not(.hidden)');
  const dockedDrawer = await page.evaluate(() => {
    const dr = document.getElementById('drawer');
    const vs = document.getElementById('viewer-shell');
    const drRect = dr.getBoundingClientRect();
    const vsRect = vs.getBoundingClientRect();
    return {
      position: getComputedStyle(dr).position,
      overlap: vsRect.right - drRect.left,
      drWidth: drRect.width,
    };
  });
  assert.equal(dockedDrawer.position, 'relative', 'Notes drawer must dock in right sidebar instead of floating');
  assert.ok(dockedDrawer.overlap <= 1, `Docked drawer should not overlap PDF viewer, got overlap=${dockedDrawer.overlap}`);
  await page.click('#drawer-close');
  await page.setViewportSize({ width: 700, height: 780 });
  await page.click('#btn-page-note');
  await page.waitForSelector('#stage.notes-split-open:not(.split-vertical)');
  const nsFit = await page.evaluate(() => {
    const ns = document.getElementById('notes-split');
    const vs = document.getElementById('viewer-shell');
    const nsRect = ns.getBoundingClientRect();
    const vsRect = vs.getBoundingClientRect();
    const closeRect = document.getElementById('ns-close').getBoundingClientRect();
    return {
      sideBySide: nsRect.left >= vsRect.right - 1,
      closeInside: closeRect.right <= nsRect.right + 1,
    };
  });
  assert.ok(nsFit.sideBySide, 'Notes split should dock in the right sidebar at 700px width');
  assert.ok(nsFit.closeInside, 'Notes split header controls must stay inside panel right edge');
  await page.click('#ns-close');
  await page.setViewportSize({ width: 630, height: 780 });
  await page.click('#btn-page-note');
  await page.waitForSelector('#stage.split-vertical.notes-split-open');
  // Topbar must remain visible, untucked, interactive, and pinned full-width above stage when Notes split is open.
  await page.waitForFunction(() => {
    const el = document.getElementById('topbar');
    if (!el || el.classList.contains('tucked')) return false;
    const cs = getComputedStyle(el);
    return parseFloat(cs.opacity) > 0.9 && cs.visibility === 'visible' && cs.display !== 'none' && cs.pointerEvents !== 'none';
  }, { timeout: 2000 });
  const tbWithNotes = await page.locator('#topbar').boundingBox();
  assert.ok(tbWithNotes && tbWithNotes.y === 0 && tbWithNotes.width >= 620 && tbWithNotes.height >= 36,
    `expected full-width visible topbar with Notes open, got ${JSON.stringify(tbWithNotes)}`);
  await page.click('#ns-tab-book');
  await page.fill('#ns-textarea', 'Book summary');
  writeFileSync(md, readFileSync(md, 'utf8').replace(/<!-- My Notes:start[^\n]*\n/, '$&External edit\n'));
  await page.keyboard.press('Control+s');
  await page.waitForSelector('#ns-status-badge.is-draft');
  assert.doesNotMatch(readFileSync(md, 'utf8'), /Book summary/);
  // Cancel has no side effects. Confirm exports this book without launching Finder.
  await page.click('#btn-more');
  assert.ok(await page.locator('#mi-project').isVisible(), 'More menu should expose Open Book Project Folder');
  const bookDirs = readdirSync(join(notes, 'Books'));
  assert.ok(bookDirs.length >= 1, 'Opening a PDF should auto-initialize its book project folder');
  const bookProj = join(notes, 'Books', bookDirs[0]);
  assert.ok(existsSync(join(bookProj, 'AGENTS.md')), 'Book project should contain AGENTS.md');
  assert.ok(existsSync(join(bookProj, 'STATUS.md')), 'Book project should contain STATUS.md');
  assert.ok(existsSync(join(bookProj, 'STUDY_LOG.md')), 'Book project should contain STUDY_LOG.md');
  await page.click('#mi-export-pdf');
  await page.waitForSelector('#pdf-export[open]');
  assert.equal(await page.locator('#pdf-export input:checked').count(), 6);
  assert.equal(await page.locator('#pdf-export-custom').evaluate(el => el.open), false);
  assert.equal(await page.getAttribute('#pdf-export [data-preset=review]', 'aria-pressed'), 'true');
  assert.equal(await page.locator('#pdf-export input').count(), 7);
  assert.equal(await page.isChecked('#pdf-export [name=include_summary]'), true);
  assert.equal(await page.isChecked('#pdf-export [name=include_knowledge]'), false);
  await page.click('#pdf-export [data-preset=all]');
  assert.equal(await page.locator('#pdf-export input:checked').count(), 7);
  await page.click('#pdf-export-custom summary');
  await page.click('#pdf-export [data-preset=none]');
  assert.equal(await page.locator('#pdf-export input:checked').count(), 0);
  await page.click('#pdf-export [data-preset=marks]');
  assert.equal(await page.locator('#pdf-export input:checked').count(), 1);
  assert.ok(await page.isChecked('#pdf-export [name=include_highlights]'));
  await page.keyboard.press('Escape');
  await page.waitForSelector('#pdf-export', { state: 'hidden' });
  assert.equal(readdirSync(notes).some(n => n.endsWith('.pdf')), false);
  await page.click('#btn-more');
  await page.click('#mi-export-pdf');
  // A poll can update the registered edition while the old PDF is still visible.
  const savedFp = await page.evaluate(() => {
    const doc = window.__pdfReaderBridge.doc;
    const fp = doc.fp;
    doc.fp = 'changed-during-confirmation';
    return fp;
  });
  await page.click('#pdf-export-confirm');
  await page.locator('#toast').filter({ hasText: /PDF changed|PDF 已换版/ }).waitFor();
  assert.equal(readdirSync(notes).some(n => n.endsWith('.pdf')), false);
  await page.evaluate(fp => { window.__pdfReaderBridge.doc.fp = fp; }, savedFp);
  await page.click('#btn-more');
  await page.click('#mi-export-pdf');
  await page.click('#pdf-export-custom summary');
  await page.uncheck('#pdf-export [name=include_page_notes]');
  await page.route('**/api/export', async route => {
    const body = route.request().postDataJSON();
    await route.continue({ postData: JSON.stringify({ ...body, open: 'none' }) });
  }, { times: 1 });
  const pdfResult = page.waitForResponse(r => r.url().endsWith('/api/export'));
  await page.click('#pdf-export-confirm');
  const exported = await (await pdfResult).json();
  assert.equal(exported.appendix_pages, 1, JSON.stringify(exported));
  assert.equal(exported.exported_items, 0);
  assert.equal(exported.book_notes_source, 'draft');
  execFileSync(python, ['-c', `
import pymupdf, sys
with pymupdf.open(sys.argv[1]) as doc:
    assert len(doc) == 3 and "Book summary" in doc[-1].get_text()
    assert doc.embfile_get("My Notes.md") == b"Book summary"
    assert not list(doc[0].annots())
`, exported.path]);
  // No original to open (e.g. the filesystem could not publish a hard link).
  renameSync(md, md + '.away');
  await page.click('#ns-typora');
  await page.waitForSelector('#ns-merge:visible');
  assert.equal(await page.locator('#ns-merge-open').isDisabled(), true);
  assert.equal(await page.innerText('#ns-merge-path'), md);
  assert.match(await page.inputValue('#ns-proposal'), /Book summary/);
  await page.click('#ns-merge-close');
  renameSync(md + '.away', md);
  await page.click('#ns-confirm-btn');
  await page.waitForSelector('#ns-merge:visible');
  const proposal = await page.inputValue('#ns-proposal');
  assert.match(proposal, /Saved \$\$x\^2\$\$/);
  assert.match(proposal, /Book summary/);
  await page.click('#ns-merge-confirm');
  await page.waitForFunction(() => /retained|保留/.test(document.querySelector('#ns-merge-status').textContent));
  assert.match(await page.inputValue('#ns-original'), /External edit/);
  const revised = readFileSync(md, 'utf8').replace('External edit', 'Revised again');
  writeFileSync(md, revised);
  await page.fill('#ns-proposal', proposal + 'temporary');
  await page.click('#ns-merge-copy');
  await page.waitForFunction(() => /Original changed|原文件已变化/.test(document.querySelector('#ns-merge-status').textContent));
  assert.equal(await page.inputValue('#ns-original'), revised);
  assert.equal(await page.inputValue('#ns-proposal'), proposal + 'temporary');
  const merged = proposal.replace('Book summary', 'Revised again\nBook summary');
  await page.fill('#ns-proposal', merged);
  writeFileSync(md, merged);
  await page.click('#ns-merge-confirm');
  await page.waitForSelector('#ns-merge', { state: 'hidden' });
  assert.equal(await page.locator('#ns-automatic').count(), 0);
  const docId = await page.evaluate(() => window.__pdfReaderM1.state.doc.id);
  const draft = join(notes, '.pdfnotes', 'drafts', docId + '.md');
  assert.equal(readFileSync(md, 'utf8'), merged);
  await page.waitForSelector('#ns-status-badge.is-synced');
  await page.click('#ns-close');
  await page.setViewportSize({ width: 1180, height: 800 });
  // Upgrade from an old remembered grant while its revocation endpoint is
  // temporarily unavailable. Never re-enable or renew it from local storage.
  const readState = () => JSON.parse(readFileSync(statePath, 'utf8'));
  const unavailableMode = route => route.abort();
  const oldRevision = 'remembered-from-an-older-reader';
  for (const marker of [oldRevision, null]) {
    // Block both upgrade paths before seeding the old version’s grant. The
    // immediate report clears any debounce and queues behind all earlier
    // state writes, so a late online report cannot revoke the fixture.
    await page.route('**/api/annotation-mode', unavailableMode);
    await page.route('**/api/state', unavailableMode);
    assert.equal(await page.evaluate(() => window.__pdfReaderBridge.reportState({ immediate: true })), false);
    writeFileSync(statePath, JSON.stringify({
      ...readState(), question_flows: 1, annotation_mode: oldRevision, annotation_enabled: true,
      annotation_until: Date.now() + 30000, annotation_session: 'old-session', annotation_revision: 'old-selection',
    }));
    await page.evaluate(value => {
      if (value) localStorage.setItem('pdf-reader-annotation-mode', value);
      else localStorage.removeItem('pdf-reader-annotation-mode');
    }, marker);
    await page.reload();
    await page.waitForFunction(() => window.__pdfReaderBridge?.itemsReady);
    await page.waitForSelector('#legacy-annotation-status:visible');
    assert.match(await page.innerText('#legacy-annotation-status'), /not been confirmed off|尚未确认关闭/);
    assert.equal(await page.locator('#btn-auto-annotate, #sel-pin, #tray-ai-note, #tray-direct').count(), 0);
    assert.equal(await page.evaluate(() => localStorage.getItem('pdf-reader-annotation-mode')), marker);
    assert.equal(readState().annotation_enabled, true);
    await page.unroute('**/api/annotation-mode', unavailableMode);
    await page.unroute('**/api/state', unavailableMode);
    assert.equal(await page.evaluate(() => window.__pdfReaderBridge.reportState({ immediate: true })), true);
    await page.waitForSelector('#legacy-annotation-status', { state: 'hidden' });
    assert.equal(readState().annotation_enabled, false);
    assert.equal(readState().annotation_until, 0);
    assert.equal(readState().question_flows, 2);
    assert.equal(await page.evaluate(() => localStorage.getItem('pdf-reader-annotation-mode')), null);
  }

  const selectText = async () => {
    if (await page.locator('#btn-area.active').count()) await page.click('#btn-area');
    const source = page.locator('.page[data-page-number="1"] .textLayer span').filter({ hasText: 'Gradient descent' }).first();
    await page.evaluate(() => { document.getElementById('viewer-container').scrollTop = 0; });
    await source.scrollIntoViewIfNeeded();
    const bounds = await source.boundingBox();
    const mid = bounds.y + bounds.height / 2;
    await page.mouse.move(bounds.x + 1, mid);
    await page.mouse.down();
    await page.mouse.move(bounds.x + bounds.width - 1, mid, { steps: 8 });
    await page.mouse.up();
    await page.waitForSelector('#sel-annotate:visible');
  };
  const crop = async (x = 0.23, y = 0.28) => {
    if (!await page.locator('#btn-area.active').count()) await page.click('#btn-area');
    await page.evaluate(() => { document.getElementById('viewer-container').scrollTop = 0; });
    const box = await page.locator('.page[data-page-number="1"]').boundingBox();
    await page.mouse.move(box.x + x * box.width, box.y + y * box.height);
    await page.mouse.down();
    await page.mouse.move(box.x + (x + 0.16) * box.width, box.y + (y + 0.09) * box.height, { steps: 5 });
    await page.mouse.up();
    await page.waitForSelector('#area-annotate:visible');
  };
  let submissions = 0;
  let handoffCount = 0;
  page.on('request', req => {
    if (req.url().endsWith('/api/ai/annotate')) submissions++;
    if (req.url().endsWith('/api/tray/handoff')) handoffCount++;
  });
  await selectText();
  assert.match(await page.innerText('#sel-annotate'), /Ask & annotate|提问并批注/);
  assert.match(await page.innerText('#sel-tray'), /Add to chat|加入对话/);
  assert.equal(await page.locator('#sel-annotate svg').count(), 1);
  assert.equal(await page.locator('#btn-page-note svg').count(), 1);
  assert.equal(await page.locator('#fchip-note svg').count(), 1);
  await page.click('#sel-annotate');
  await page.waitForSelector('#annotation-question[open]');
  assert.match(await page.innerText('#annotation-question-quote'), /Gradient descent/);
  assert.equal(await page.locator('#annotation-question-prompt').evaluate(el => el === document.activeElement), true);
  await page.locator('#annotation-question-prompt').dispatchEvent('keydown', { key: 'Enter', isComposing: true });
  await page.locator('#annotation-question-prompt').dispatchEvent('keydown', { key: 'Enter', repeat: true });
  assert.equal(await page.locator('#annotation-question[open]').count(), 1);
  assert.equal(submissions, 0);
  await page.keyboard.press('Escape');
  await page.waitForSelector('#annotation-question', { state: 'hidden' });
  await page.waitForFunction(() => document.activeElement.id === 'viewer-container');

  // A new pointer gesture invalidates an older crop even if the stale PNG
  // finishes rendering while that new gesture is still in progress.
  await page.click('#btn-area');
  await page.evaluate(() => {
    const source = document.querySelector('.page[data-page-number="1"]');
    const { x, y, width, height } = source.getBoundingClientRect();
    const encode = HTMLCanvasElement.prototype.toDataURL;
    window.cropEncodingFinished = false;
    HTMLCanvasElement.prototype.toDataURL = function (...args) {
      const result = encode.apply(this, args);
      window.cropEncodingFinished = true;
      HTMLCanvasElement.prototype.toDataURL = encode;
      return result;
    };
    function pointer(type, left, top) {
      source.dispatchEvent(new PointerEvent(type, {
        bubbles: true, button: 0, clientX: x + width * left, clientY: y + height * top,
      }));
    }
    pointer('pointerdown', .23, .28);
    pointer('pointerup', .39, .37);
    pointer('pointerdown', .43, .27);
  });
  await page.waitForFunction(() => window.cropEncodingFinished);
  assert.equal(await page.locator('#area-annotate').isVisible(), false);
  await page.keyboard.press('Escape');
  await crop();
  await page.click('#area-tray');
  await page.waitForSelector('.tray-card img');
  assert.match(await page.innerText('#tray-send-chat'), /Copy question|复制提问指令/);
  assert.equal(handoffCount, 0);
  await page.evaluate(() => window.__pdfReaderM1.addToTray({ page: 2, kind: 'selection', quote: 'Excluded' }));
  const expectedSig = await page.evaluate(() => window.__pdfReaderM1.state.traySig);
  const update = page.waitForRequest(req => req.url().endsWith('/api/tray/update'));
  await page.locator('.tray-cb').nth(1).uncheck();
  assert.equal((await update).postDataJSON().expected_sig, expectedSig);
  await page.waitForSelector('#tray-clear-selected');
  await page.fill('#tray-prompt', 'Compare in chat only');
  const originalMaterials = await page.evaluate(() => window.__pdfReaderM1.state.trayItems.map(it => [it.id, it.selected]));
  await page.waitForFunction(r => window.__pdfReaderM1.state.traySig !== r, expectedSig);
  // No clipboard permission: the confirmed, isolated crop is still available
  // via manual copy, without changing the tray or adding the tray to the task.
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: async () => { throw Error('denied'); } } });
    document.execCommand = () => false;
  });
  await crop(0.43, 0.27);
  await page.click('#area-annotate');
  await page.waitForSelector('#annotation-question[open]');
  assert.equal(await page.locator('#annotation-question-image').isVisible(), true);
  assert.match(await page.innerText('#annotation-question-submit'), /Copy annotation instructions|复制批注指令/);
  await page.fill('#annotation-question-prompt', 'Explain only this cropped area');
  if (process.env.READER_ANNOTATION_SCREENSHOT) {
    await page.screenshot({ path: process.env.READER_ANNOTATION_SCREENSHOT });
  }
  const annotation = page.waitForResponse(r => r.url().endsWith('/api/ai/annotate'));
  await page.press('#annotation-question-prompt', 'Control+Enter');
  const annotationResponse = await annotation;
  const annotationBody = annotationResponse.request().postDataJSON();
  assert.equal(annotationBody.execution_mode, 'mcp');
  assert.equal(annotationBody.single_selection.kind, 'area');
  assert.match(annotationBody.single_selection.image_data_url, /^data:image\/png;base64,/);
  assert.equal(annotationBody.prompt, 'Explain only this cropped area');
  assert.equal('tray_ids' in annotationBody || 'auto_annotate' in annotationBody || 'anchor_page' in annotationBody, false);
  const { task } = await annotationResponse.json();
  assert.equal(task.snapshot.input_mode, 'single_selection');
  assert.equal(task.snapshot.tray_items.length, 1);
  assert.equal(task.snapshot.tray_items[0].page, 1);
  assert.deepEqual(task.anchor_bbox, task.snapshot.tray_items[0].bbox);
  assert.equal(task.snapshot.tray_items[0].id === originalMaterials[0][0], false);
  assert.deepEqual(await page.evaluate(() => window.__pdfReaderM1.state.trayItems.map(it => [it.id, it.selected])), originalMaterials);
  assert.equal(await page.inputValue('#tray-prompt'), 'Compare in chat only');
  await page.waitForSelector('#prompt-copy[open]');
  const manual = await page.inputValue('#prompt-copy-text');
  assert.match(manual, /begin_generation=true/);
  assert.ok(manual.includes(`pdf_current(task_id="${task.id}")`));
  assert.ok(manual.includes(`source_task_id="${task.id}"`));
  await page.keyboard.press('Escape');
  await page.waitForSelector('#prompt-copy', { state: 'hidden' });
  await page.waitForSelector('#ai-status-copy:visible');
  assert.equal(await page.locator('.pr-task-anchor, .agent-beacon.breathing').count(), 0);
  assert.equal(await page.isVisible('#ai-status-dot'), false);
  const taskId = task.id;
  await page.addInitScript(() => {
    window.copied = [];
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: async text => window.copied.push(text) } });
  });
  await page.reload();
  await page.waitForSelector('#ai-status-copy:visible');
  assert.equal(await page.evaluate(() => window.__pdfReaderM1.state.activeTask.id), taskId);
  assert.deepEqual(await page.evaluate(() => window.copied), []);
  await page.click('#ai-status-copy');
  await page.click('#handoff-confirm');
  await page.waitForFunction(() => window.copied.length === 1);
  assert.deepEqual(await page.evaluate(() => window.copied), [manual]);
  assert.equal(submissions, 1);
  assert.equal(await page.locator('.agent-beacon.breathing').count(), 0);
  execFileSync(python, ['-c', `
import json, sys
sys.path.insert(0, 'server')
import mcp_server
live = mcp_server.pdf_current()
assert not isinstance(live, list)
assert live['capture_tray'] == [] and live['tray_prompt'] == ""
assert not live['pending_ai_tasks'] and 'annotation_request' not in live
snapshot = mcp_server.pdf_current(task_id=sys.argv[1])
assert len(snapshot) == 2 and json.loads(snapshot[0])['capture_tray'][0]['page'] == 1
assert mcp_server.pdf_add_note(source_task_id=sys.argv[1], begin_generation=True)['ok']
`, taskId], {
    env: { ...process.env, PDF_READER_NOTES_DIR: notes, PDF_READER_RUN_DIR: join(root, 'run') },
  });
  await page.waitForSelector('.pr-task-anchor .agent-beacon.breathing svg');
  const taskAnchor = page.locator('.pr-task-anchor');
  await taskAnchor.hover({ timeout: 5000 });
  assert.ok(await taskAnchor.getAttribute('title'), 'Pending annotation should expose its status on hover');
  assert.equal((await page.innerText('.pr-task-anchor')).trim(), '', 'On-page task beacon should render pure icon without text label');
  for (const selector of ['.pr-task-anchor .agent-beacon', '#ai-status-dot']) {
    const icon = page.locator(selector);
    assert.equal(await icon.getAttribute('data-agent'), 'claude');
    assert.equal(await icon.locator('svg.ab-svg-claude path').count() > 0, true);
    assert.ok(await icon.evaluate(el => el.classList.contains('breathing')));
  }
  const bounds = await page.locator('.pr-task-bbox').evaluate(box => {
    const task = window.__pdfReaderM1.state.activeTask;
    const layer = box.parentElement.getBoundingClientRect();
    const rect = box.getBoundingClientRect();
    const [x, y, w, h] = task.anchor_bbox;
    return {
      page: Number(box.closest('.page').dataset.pageNumber), expectedPage: task.anchor_page,
      actual: [rect.left - layer.left, rect.top - layer.top, rect.width, rect.height],
      expected: [x * layer.width, y * layer.height, w * layer.width, h * layer.height],
    };
  });
  assert.equal(bounds.page, bounds.expectedPage);
  bounds.actual.forEach((v, i) => assert.ok(Math.abs(v - bounds.expected[i]) <= 1, JSON.stringify(bounds)));

  execFileSync(python, ['-c', `
import sys
sys.path.insert(0, 'server')
import mcp_server
mcp_server.pdf_add_note(comment='### AI Explanation\\n\\n| Symbol | Meaning |\\n| --- | --- |\\n| $y$ | Result $y=2$ |\\n\\n\`\`\`python\\nprint(2)\\n\`\`\`', source_task_id=sys.argv[1])
`, taskId], {
    env: { ...process.env, PDF_READER_NOTES_DIR: notes, PDF_READER_RUN_DIR: join(root, 'run') },
  });
  await page.waitForSelector('.pr-task-anchor', { state: 'detached' });
  await page.waitForSelector('.pr-area');
  await page.waitForSelector('.card .qa-shot');
  await page.click('#drawer-close');
  if (await page.locator('#btn-area.active').count()) await page.click('#btn-area');
  await page.waitForTimeout(320); // let Fit-Width ResizeObserver settle after closing drawer
  // Hovering over the annotation auto-expands the popover and renders AI Markdown + table + code + KaTeX
  const box = await page.locator('.pr-area').first().boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.waitForSelector('#hl-popover:not(.hidden) #pop-comment .katex');
  assert.ok(await page.locator('#hl-popover.is-rich').count() > 0, 'AI note popover should expand in rich width');
  assert.ok(await page.locator('#pop-comment table th').count() >= 2, 'AI note popover should render Markdown tables');
  assert.ok(await page.locator('#pop-comment pre code').count() >= 1, 'AI note popover should render fenced code blocks');
  assert.ok(await page.locator('#pop-badge:not(.hidden)').count() === 1, 'AI note popover should display AI badge');
  // Moving pointer into the popover keeps it open while reading/scrolling
  const popBox = await page.locator('#hl-popover').boundingBox();
  await page.mouse.move(popBox.x + popBox.width / 2, popBox.y + Math.min(40, popBox.height / 2));
  await page.waitForTimeout(350);
  assert.equal(await page.isVisible('#hl-popover'), true, 'Hover popover should stay open while pointer is inside it');
  // Moving pointer away from unpinned hover popover auto-closes it cleanly
  await page.mouse.move(10, 10);
  await page.waitForSelector('#hl-popover', { state: 'hidden' });
  // Clicking pins it open for editing as before
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await page.waitForSelector('#pop-comment .katex');
  await page.click('#pop-comment .m1-edit');
  await page.fill('#pop-comment textarea', 'Edited $z=3$');
  await page.keyboard.press('Control+Enter');
  await page.waitForSelector('#pop-comment .m1-md-preview .katex');
  assert.match(readFileSync(draft, 'utf8'), /Edited \$z=3\$/);
  assert.equal(requests.length, 0);
  await page.keyboard.press('Escape');
  // Configured API keys never expose a third destination, even in an old
  // cached config. Changing the chat transport invalidates the open review.
  const beforeChatChange = submissions;
  await page.evaluate(() => {
    window.annotationMessages = [];
    window.sidecar.conversationId = 'answer-in-the-reader';
    window.sidecar.agent = { sendMessage: async (text, id) => window.annotationMessages.push({ text, id }) };
  });
  await selectText();
  await page.click('#sel-annotate');
  assert.equal(await page.locator('#annotation-provider, #annotation-provider-row').count(), 0);
  assert.match(await page.innerText('#annotation-destination-label'), /answer-in-the-reader/);
  await page.evaluate(() => {
    window.sidecar.agent = { sendMessage: window.sidecar.agent.sendMessage };
    window.__pdfReaderM1.refreshQuestionDestinations();
  });
  await page.waitForSelector('#annotation-question-submit:disabled');
  assert.match(await page.innerText('#annotation-question-error'), /destination changed|接收方已变化/);
  await page.press('#annotation-question-prompt', 'Enter');
  assert.equal(submissions, beforeChatChange);
  assert.equal(requests.length, 0);
  await page.keyboard.press('Escape');
  await page.waitForSelector('#annotation-question', { state: 'hidden' });

  const askAgent = async () => {
    await selectText();
    await page.click('#sel-annotate');
    assert.match(await page.innerText('#annotation-destination-label'), /answer-in-the-reader/);
    await page.fill('#annotation-question-prompt', 'Explain this text');
    await page.click('#annotation-question-submit');
  };
  const localEnv = { ...process.env, PDF_READER_NOTES_DIR: notes, PDF_READER_RUN_DIR: join(root, 'run') };
  const otherDocId = String(execFileSync(python, ['-c', `
import sys
sys.path.insert(0, 'server')
from pdf_store import register_doc
print(register_doc(sys.argv[1])['id'])
`, switchPdf], { env: localEnv })).trim();
  const hostedAnnotation = page.waitForResponse(r => r.url().endsWith('/api/ai/annotate'));
  await askAgent();
  const hostedResponse = await hostedAnnotation;
  const hostedPayload = hostedResponse.request().postDataJSON();
  assert.equal(hostedPayload.execution_mode, 'mcp');
  assert.match(hostedPayload.single_selection.quote, /Gradient descent/);
  assert.doesNotMatch(JSON.stringify(hostedPayload), /endpoint_id|provider|recipient|tray_ids|Excluded|Compare in chat only/);
  const hostedTask = (await hostedResponse.json()).task;
  await page.waitForFunction(() => window.annotationMessages.length === 1);
  const [hosted] = await page.evaluate(() => window.annotationMessages);
  assert.equal(hosted.id, 'answer-in-the-reader');
  assert.ok(hosted.text.includes(`pdf_current(task_id="${hostedTask.id}")`));
  assert.doesNotMatch(hosted.text, /Excluded|Compare in chat only|Gradient descent/);
  execFileSync(python, ['-c', `
import sys
sys.path.insert(0, 'server')
import mcp_server as host
tid = sys.argv[1]
snapshot = host.pdf_current(task_id=tid, include_capture=False)
assert snapshot["prompt"] == "Explain this text"
assert len(snapshot["capture_tray"]) == 1 and "Gradient descent" in snapshot["capture_tray"][0]["quote"]
assert host.pdf_add_note(source_task_id=tid, begin_generation=True)["ok"]
assert host.pdf_add_note(source_task_id=tid, comment="Agent explanation saved")["ok"]
`, hostedTask.id], { env: localEnv });
  await page.waitForFunction(() => window.__pdfReaderBridge.items.some(it => it.comment === 'Agent explanation saved'));
  await page.waitForSelector('#ai-status-pill', { state: 'hidden' });
  assert.equal(await page.locator('.pr-task-anchor, .agent-beacon.breathing').count(), 0);
  assert.equal(readFileSync(draft, 'utf8').match(/Agent explanation saved/g)?.length, 1);
  assert.equal(readFileSync(md, 'utf8'), merged);
  assert.deepEqual(requests, []);
  await page.click('#drawer-close');
  // Hold the task response until a host request opens another book. The
  // undelivered reference must be cancelled, not sent or copied on return.
  const copiedBeforeSwitch = await page.evaluate(() => {
    const fetch = window.sidecar.fetch;
    window.sidecar.fetch = async (path, opts) => {
      if (path !== '/api/ai/annotate') return fetch(path, opts);
      window.sidecar.fetch = fetch;
      const response = await fetch(path, opts);
      window.heldAgentTask = (await response.clone().json()).task;
      await new Promise(resolve => { window.releaseAgentResponse = resolve; });
      return response;
    };
    return window.copied.length;
  });
  await askAgent();
  await page.waitForFunction(() => window.heldAgentTask && window.releaseAgentResponse);
  const heldAgentTask = await page.evaluate(() => window.heldAgentTask);
  assert.equal(heldAgentTask.status, 'queued');
  let navSequence = Date.now();
  function requestOpen(id) {
    const path = join(root, 'run', `open_request-standalone-v${protocol}.json`);
    writeFileSync(path + '.next', JSON.stringify({ seq: ++navSequence, doc_id: id, page: 1 }));
    renameSync(path + '.next', path);
  }
  requestOpen(otherDocId);
  await page.waitForFunction(id => window.__pdfReaderM1.state.doc?.id === id && window.__pdfReaderBridge.itemsReady, otherDocId);
  await page.locator('.page[data-page-number="1"] .textLayer span').filter({ hasText: 'A different document.' }).waitFor();
  const staleCancel = page.waitForResponse(r => r.url().endsWith('/api/ai/task-cancel'));
  await page.evaluate(() => window.releaseAgentResponse());
  const cancelled = (await (await staleCancel).json()).task;
  assert.equal(cancelled.id, heldAgentTask.id);
  assert.equal(cancelled.status, 'cancelled');
  await page.waitForSelector('#annotation-question', { state: 'hidden' });
  assert.equal(await page.evaluate(() => window.annotationMessages.length), 1);
  assert.equal(await page.evaluate(() => window.copied.length), copiedBeforeSwitch);
  assert.deepEqual(requests, []);
  requestOpen(docId);
  await page.waitForFunction(id => window.__pdfReaderM1.state.doc?.id === id && window.__pdfReaderBridge.itemsReady, docId);
  await page.locator('.page[data-page-number="1"] .textLayer span').filter({ hasText: 'Gradient descent' }).waitFor();
  assert.equal(await page.locator('#ai-status-pill').isVisible(), false);
  assert.equal(readFileSync(draft, 'utf8').match(/Agent explanation saved/g)?.length, 1);
  await page.click('#tray-clear-selected');
  await page.waitForFunction(() => window.__pdfReaderM1.state.trayItems.length === 1);
  const removeSig = await page.evaluate(() => window.__pdfReaderM1.state.traySig);
  // A rejected deletion followed by a failed refresh must leave the item
  // visible and tell the user that the displayed list may be out of date.
  const failTrayList = route => route.fulfill({ json: { ok: false, error: 'List unavailable' } });
  await page.route('**/api/tray/remove', route => route.fulfill({
    json: { ok: false, error: 'The tray changed.' },
  }), { times: 1 });
  await page.route('**/api/tray/list', failTrayList);
  await page.locator('.tray-rm').click();
  await page.locator('#toast:visible').filter({ hasText: /Collector refresh failed|多选收集栏刷新失败|Tray refresh failed|托盘刷新失败/ }).waitFor();
  await page.unroute('**/api/tray/list', failTrayList);
  assert.match(await page.innerText('#toast'), /The tray changed/);
  assert.equal(await page.locator('.tray-rm').count(), 1);
  assert.equal(await page.evaluate(() => window.__pdfReaderM1.state.traySig), removeSig);
  const removal = page.waitForRequest(req => req.url().endsWith('/api/tray/remove'));
  await page.locator('.tray-rm').click();
  assert.equal((await removal).postDataJSON().expected_sig, removeSig);
  await page.waitForFunction(() => window.__pdfReaderM1.state.trayItems.length === 0);

  // Collect across pages, with one excluded item. All delivery stays in a local mock.
  await page.evaluate(async () => {
    await window.__pdfReaderM1.addToTray({ page: 2, kind: 'selection', quote: 'Page 2 evidence' });
    await window.__pdfReaderM1.addToTray({ page: 2, kind: 'selection', quote: 'Page 2 excluded' });
  });
  await page.locator('.tray-cb').nth(1).uncheck();
  await page.waitForFunction(() => window.__pdfReaderM1.state.trayItems.filter(i => i.selected).length === 1);
  // Multi-capture always goes to chat, including when only one item remains.
  await page.evaluate(() => {
    window.hostMessages = [];
    window.sidecar = {
      ...window.sidecar,
      conversationId: 'test-conversation',
      agent: { sendMessage: async (text, id) => { window.hostMessages.push({ text, id }); } },
    };
  });
  // A conversation change after creating a single-selection task cancels it
  // without sharing an instruction with either conversation or the clipboard.
  await selectText();
  await page.click('#sel-annotate');
  assert.match(await page.innerText('#annotation-destination-label'), /test-conversation/);
  const staleAnnotation = page.waitForResponse(r => r.url().endsWith('/api/ai/annotate'));
  const cancelStale = page.waitForResponse(r => r.url().endsWith('/api/ai/task-cancel'));
  const copiedBeforeStale = await page.evaluate(() => window.copied.length);
  await page.route('**/api/ai/annotate', async route => {
    const response = await route.fetch();
    await page.evaluate(() => { window.sidecar.conversationId = 'another-chat'; });
    await route.fulfill({ response });
  }, { times: 1 });
  await page.click('#annotation-question-submit');
  const createdStale = (await (await staleAnnotation).json()).task;
  const cancelledStale = (await (await cancelStale).json()).task;
  assert.equal(cancelledStale.id, createdStale.id);
  assert.equal(cancelledStale.status, 'cancelled');
  assert.equal(await page.evaluate(() => window.hostMessages.length), 0);
  assert.equal(await page.evaluate(() => window.copied.length), copiedBeforeStale);
  await page.waitForSelector('#annotation-question-cancel:enabled');
  await page.keyboard.press('Escape');
  await page.waitForSelector('#annotation-question', { state: 'hidden' });
  await page.evaluate(() => { window.sidecar.conversationId = 'test-conversation'; });

  // Retrying a failed hosted annotation needs a new delivery review. A
  // changed host may offer clipboard copy, but it never copies by default.
  await selectText();
  await page.click('#sel-annotate');
  await page.fill('#annotation-question-prompt', 'Keep this exact wording on retry');
  const firstMcp = page.waitForResponse(r => r.url().endsWith('/api/ai/annotate'));
  await page.click('#annotation-question-submit');
  const firstMcpRequest = await firstMcp;
  const failedTask = (await firstMcpRequest.json()).task;
  await page.waitForFunction(() => window.hostMessages.length === 1);
  execFileSync(python, ['-c', `
import sys
sys.path.insert(0, 'server')
from pdf_store import ai_task_fail
ai_task_fail(sys.argv[1], "Host fixture declined")
`, failedTask.id], { env: localEnv });
  await page.waitForSelector('#ai-status-retry:visible');
  const beforeRetry = submissions;
  const copiesBeforeRetry = await page.evaluate(() => {
    delete window.sidecar.agent;
    return window.copied.length;
  });
  await page.click('#ai-status-retry');
  assert.match(await page.innerText('#handoff-confirm'), /Copy retry instructions|复制重试指令/);
  await page.click('#handoff-cancel');
  assert.equal(submissions, beforeRetry);
  assert.equal(await page.evaluate(() => window.copied.length), copiesBeforeRetry);
  await page.click('#ai-status-retry');
  const retried = page.waitForResponse(r => r.url().endsWith('/api/ai/annotate'));
  await page.click('#handoff-confirm');
  const retriedResponse = await retried;
  const retryBody = retriedResponse.request().postDataJSON();
  const originalBody = firstMcpRequest.request().postDataJSON();
  assert.equal(retryBody.retry_of, failedTask.id);
  assert.equal(retryBody.prompt, originalBody.prompt);
  assert.deepEqual(retryBody.single_selection, originalBody.single_selection);
  const retryTask = (await retriedResponse.json()).task;
  assert.notEqual(retryTask.id, failedTask.id);
  await page.waitForFunction(id => window.copied.at(-1)?.includes(id), retryTask.id);
  await page.click('#ai-status-cancel');
  await page.waitForSelector('#ai-status-pill', { state: 'hidden' });
  // Cancellation must not wait for the host to acknowledge its old message,
  // and a late acknowledgement cannot display success for a cancelled task.
  await page.evaluate(() => {
    window.sidecar.agent = { sendMessage: () => new Promise(resolve => { window.finishOldSend = resolve; }) };
  });
  await selectText();
  await page.click('#sel-annotate');
  await page.click('#annotation-question-submit');
  await page.waitForFunction(() => Boolean(window.finishOldSend));
  await page.click('#ai-status-cancel');
  await page.waitForSelector('#ai-status-pill', { state: 'hidden' });
  await selectText();
  await page.click('#sel-annotate');
  await page.waitForSelector('#annotation-question-submit:enabled');
  await page.evaluate(async () => {
    window.finishOldSend();
    await new Promise(resolve => setTimeout(resolve, 0));
  });
  assert.doesNotMatch(await page.innerText('#toast'), /Question sent|正在等待批注/);
  await page.keyboard.press('Escape');

  await page.evaluate(() => {
    window.hostMessages = [];
    window.sidecar.agent = { sendMessage: async (text, id) => { window.hostMessages.push({ text, id }); } };
  });

  await selectText();
  await page.click('#sel-tray');
  await page.waitForFunction(() => window.__pdfReaderM1.state.trayItems.length === 3);
  await page.fill('#tray-prompt', 'Compare page 2 and the paragraph');
  const selected = await page.evaluate(() => window.__pdfReaderM1.state.trayItems.filter(i => i.selected).map(i => i.id));
  const annotationCount = submissions;
  const providerCount = requests.length;
  const itemCount = await page.evaluate(() => window.__pdfReaderBridge.items.length);
  await page.press('#tray-prompt', 'Control+Enter');
  assert.match(await page.innerText('#handoff-target'), /test-conversation/);
  assert.match(await page.innerText('#handoff-title'), /2/);
  assert.match(await page.innerText('#handoff-warning'), /in chat only|只在对话中回答/);
  await page.click('#handoff-cancel');
  await page.waitForSelector('#tray-send-chat:enabled');
  assert.equal(handoffCount, 0);
  assert.equal(await page.evaluate(() => window.hostMessages.length), 0);

  await page.press('#tray-prompt', 'Enter');
  const handoff = page.waitForResponse(r => r.url().endsWith('/api/tray/handoff'));
  const confirmedSig = await page.evaluate(() => window.__pdfReaderM1.state.traySig);
  await page.click('#handoff-confirm');
  const handoffResponse = await handoff;
  assert.equal(handoffResponse.request().postDataJSON().expected_sig, confirmedSig);
  const snapshot = await handoffResponse.json();
  assert.equal(snapshot.task.target_mode, 'chat_handoff');
  assert.deepEqual(snapshot.task.snapshot.tray_items.map(i => i.id), selected);
  await page.waitForFunction(() => window.hostMessages.length === 1);
  const [sent] = await page.evaluate(() => window.hostMessages);
  assert.equal(sent.id, 'test-conversation');
  assert.match(sent.text, /Compare page 2 and the paragraph/);
  assert.ok(sent.text.includes('pdf_current(handoff_id="' + snapshot.handoff_id + '")'));
  assert.doesNotMatch(sent.text, /task_id=|pdf_add_note/);

  // A host switch after snapshot creation must invalidate the reviewed target.
  await page.route('**/api/tray/handoff', async route => {
    const response = await route.fetch();
    await page.evaluate(() => { window.sidecar.conversationId = 'another-chat'; });
    await route.fulfill({ response });
  }, { times: 1 });
  await page.click('#tray-send-chat');
  await page.click('#handoff-confirm');
  await page.locator('#toast:visible').filter({ hasText: /selection changed|材料已变化/ }).waitFor();
  assert.equal(await page.evaluate(() => window.hostMessages.length), 1);

  // A partially supported host offers just the copy form of the same action.
  await page.evaluate(() => { delete window.sidecar.agent; });
  await page.locator(`.tray-card[data-id="${selected.at(-1)}"] .tray-cb`).uncheck();
  await page.waitForFunction(() => window.__pdfReaderM1.state.trayItems.filter(i => i.selected).length === 1);
  assert.match(await page.innerText('#tray-send-chat'), /Copy question|复制提问指令/);
  await page.press('#tray-prompt', 'Enter');
  assert.match(await page.innerText('#handoff-target'), /paste|粘贴/i);
  assert.match(await page.innerText('#handoff-title'), /1/);
  await page.click('#handoff-confirm');
  await page.waitForFunction(() => window.copied.at(-1)?.includes('handoff_id='));
  assert.equal(await page.evaluate(() => window.hostMessages.length), 1);
  assert.equal(submissions, annotationCount);
  assert.equal(requests.length, providerCount);
  assert.equal(await page.evaluate(() => window.__pdfReaderBridge.items.length), itemCount);

  await page.setViewportSize({ width: 375, height: 700 });
  await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
  await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark');
  if (await page.locator('html').getAttribute('lang') !== 'zh-CN') {
    await page.click('#btn-settings');
    await page.selectOption('#settings-lang', 'zh');
    await page.click('#settings-done');
  }
  assert.match(await page.innerText('#tray-heading'), /在对话中提问/);
  assert.match(await page.innerText('#tray-send-chat'), /复制提问指令/);
  const layout = await page.evaluate(() => {
    const bounds = id => document.getElementById(id).getBoundingClientRect().toJSON();
    return { tray: bounds('capture-tray'), prompt: bounds('tray-prompt'), action: bounds('tray-send-chat') };
  });
  assert.ok(layout.prompt.width > 110 && layout.action.right <= layout.tray.right);
  assert.ok(layout.action.bottom <= layout.tray.bottom);
  await page.waitForSelector('#toast', { state: 'hidden' });
  if (process.env.READER_CHAT_SCREENSHOT) await page.screenshot({ path: process.env.READER_CHAT_SCREENSHOT });
  await page.click('#tray-clear');
  await page.waitForSelector('#capture-tray', { state: 'hidden' });
  await page.emulateMedia({ colorScheme: 'light' });
  await page.evaluate(() => {
    window.sidecar.agent = { sendMessage: async (text, id) => { window.hostMessages.push({ text, id }); } };
    window.sidecar.conversationId = 'test-conversation';
  });
  await page.setViewportSize({ width: 1180, height: 800 });
  const openMap = async () => {
    await page.click('#btn-knowledge');
    await page.waitForSelector('#knowledge-map[open]');
  };
  const mapNode = name => page.locator('.kg-node').filter({ hasText: new RegExp('^' + name + '$') });
  const mapFilter = async selector => {
    await page.click('.kg-view-tools > summary');
    await page.click(selector);
  };
  const cardMore = async selector => {
    await page.click('.kg-card-more > summary');
    await page.click(selector);
  };
  const showEvidence = async () => {
    const evidence = page.locator('.kg-card-evidence');
    await evidence.waitFor();
    if (await evidence.getAttribute('open') === null) await evidence.locator('summary').click();
  };
  await openMap();
  // Empty state offers direct PDF initialization & manual card creation.
  await page.locator('.kg-empty-init').waitFor();
  await page.click('.kg-add');
  await page.fill('.kg-form [name=name]', 'Alpha');
  await page.click('.kg-edit-options summary');
  await page.fill('.kg-form [name=summary]', 'Energy $E=mc^2$');
  await page.click('.kg-save');
  await mapNode('Alpha').click();
  await page.waitForSelector('.kg-editor .kg-summary .katex');
  await page.click('.kg-card-learn');
  await page.waitForSelector('.kg-node[data-stage="1"]');
  await page.click('.kg-card-review');
  await page.waitForSelector('.kg-node[data-stage="2"]');
  await page.click('.kg-card-mention');
  await page.locator('.kg-editor .kg-stage-meta').filter({ hasText: /Mentions 1|再次提及 1/ }).waitFor();
  await page.keyboard.press('Escape');
  await page.click('.kg-add');
  await page.fill('.kg-form [name=name]', 'Prerequisite');
  await page.click('.kg-edit-options summary');
  await page.selectOption('.kg-form [name=origin]', 'supplement');
  await page.fill('.kg-form [name=summary]', 'Background from another book');
  await page.click('.kg-save');
  await mapNode('Prerequisite').waitFor();
  await page.click('.kg-action-link');
  await page.click('.kg-link-palette [data-relation=requires]');
  await mapNode('Prerequisite').click();
  await mapNode('Alpha').click();
  await page.waitForSelector('.kg-edge-requires');
  await mapNode('Prerequisite').click();
  await page.waitForSelector('.kg-connection');
  await cardMore('.kg-card-focus');
  await page.click('.kg-neighbor');
  assert.equal(await page.innerText('.kg-hub strong'), 'Alpha');
  await page.click('.kg-follow');
  assert.equal(await page.innerText('.kg-hub strong'), 'Prerequisite');
  await page.click('.kg-focus-exit');
  // Verify default left-sidebar dock, direct Init button in map bar, resizer width adjustment, and stable direct manipulation.
  assert.ok(await page.locator('#knowledge-map .kg-init-btn').isVisible());
  assert.ok(await page.locator('#knowledge-map.kg-docked').isVisible());
  assert.ok(await page.locator('#kg-resizer').isVisible());
  await page.waitForFunction(() => {
    const el = document.getElementById('topbar');
    if (!el || el.classList.contains('tucked')) return false;
    const cs = getComputedStyle(el);
    return parseFloat(cs.opacity) > 0.9 && cs.visibility === 'visible' && cs.display !== 'none' && cs.pointerEvents !== 'none';
  }, { timeout: 2000 });
  const tbWithDock = await page.locator('#topbar').boundingBox();
  assert.ok(tbWithDock && tbWithDock.y === 0 && tbWithDock.width >= 1000 && tbWithDock.height >= 36,
    `expected full-width visible topbar above docked map, got ${JSON.stringify(tbWithDock)}`);
  const boxBeforeResize = await page.locator('#knowledge-map').boundingBox();
  const resizerBox = await page.locator('#kg-resizer').boundingBox();
  await page.mouse.move(resizerBox.x + resizerBox.width / 2, resizerBox.y + 120);
  await page.mouse.down();
  await page.mouse.move(resizerBox.x + 140, resizerBox.y + 120, { steps: 6 });
  await page.mouse.up();
  const boxWidened = await page.locator('#knowledge-map').boundingBox();
  assert.ok(boxWidened.width > boxBeforeResize.width + 60, `expected widened dock: ${boxBeforeResize.width} -> ${boxWidened.width}`);
  const resizerAfterWiden = await page.locator('#kg-resizer').boundingBox();
  await page.mouse.move(resizerAfterWiden.x + resizerAfterWiden.width / 2, resizerAfterWiden.y + 120);
  await page.mouse.down();
  await page.mouse.move(resizerAfterWiden.x - 100, resizerAfterWiden.y + 120, { steps: 6 });
  await page.mouse.up();
  const boxNarrowed = await page.locator('#knowledge-map').boundingBox();
  assert.ok(boxNarrowed.width < boxWidened.width - 40, `expected narrowed dock: ${boxWidened.width} -> ${boxNarrowed.width}`);
  await page.locator('#kg-resizer').focus();
  await page.keyboard.press('ArrowRight');
  const boxKeyWidened = await page.locator('#knowledge-map').boundingBox();
  assert.ok(boxKeyWidened.width > boxNarrowed.width + 8, `expected keyboard ArrowRight to widen dock: ${boxNarrowed.width} -> ${boxKeyWidened.width}`);

  // The dock width is synchronous, but its ResizeObserver recenters the graph
  // after layout. Measure the drag from the first frame after that refit.
  await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))));

  // Only the dragged star and incident edge move. Releasing must not fling either endpoint.
  const alphaNode = page.locator('.kg-node').filter({ hasText: /^Alpha$/ });
  const prereqNode = page.locator('.kg-node').filter({ hasText: /^Prerequisite$/ });
  const alphaBefore = await alphaNode.boundingBox();
  const prereqBefore = await prereqNode.boundingBox();
  const edgeBefore = await page.locator('.kg-edge').first().getAttribute('d');
  await page.mouse.move(alphaBefore.x + alphaBefore.width / 2, alphaBefore.y + 34);
  await page.mouse.down();
  // Drop into free space, not on top of Prerequisite: stars stay exactly where placed.
  const dy = alphaBefore.y > prereqBefore.y ? 108 : -108;
  await page.mouse.move(alphaBefore.x + alphaBefore.width / 2 + 35, alphaBefore.y + 34 + dy, { steps: 12 });
  await page.mouse.up();
  const alphaReleased = await alphaNode.boundingBox();
  await page.waitForTimeout(260);
  const alphaAfter = await alphaNode.boundingBox();
  const prereqAfter = await prereqNode.boundingBox();
  const edgeAfter = await page.locator('.kg-edge').first().getAttribute('d');
  const alphaMove = Math.hypot(alphaAfter.x - alphaBefore.x, alphaAfter.y - alphaBefore.y);
  const prereqMove = Math.hypot(prereqAfter.x - prereqBefore.x, prereqAfter.y - prereqBefore.y);
  assert.ok(alphaMove > 60, `expected dragged star to move, got ${alphaMove}`);
  assert.ok(prereqMove < 1, `a drag moved the neighboring star by ${prereqMove}px`);
  assert.ok(Math.hypot(alphaAfter.x - alphaReleased.x, alphaAfter.y - alphaReleased.y) < 1, 'no rebound');
  assert.match(edgeAfter, /^M[^QC]+ L[^QC]+ L[^QC]+$/);
  assert.notEqual(edgeAfter, edgeBefore, 'expected SVG edge path to track dragged stars');

  // Verify two-finger trackpad scroll pans smoothly without zooming, pinch wheel does not zoom,
  // and zooming only responds to the bottom HUD buttons (− / +).
  const beforePan = await page.evaluate(() => ({
    scale: document.querySelector('.kg-hud-scale')?.textContent,
    tf: new DOMMatrix(document.querySelector('.kg-viewport').style.transform).toJSON(),
  }));
  await page.locator('.kg-frame').evaluate(el => {
    el.dispatchEvent(new WheelEvent('wheel', { deltaX: 48, deltaY: 32, bubbles: true, cancelable: true }));
    el.dispatchEvent(new WheelEvent('wheel', { deltaY: -120, ctrlKey: true, bubbles: true, cancelable: true }));
  });
  const afterPan = await page.evaluate(() => ({
    scale: document.querySelector('.kg-hud-scale')?.textContent,
    tf: new DOMMatrix(document.querySelector('.kg-viewport').style.transform).toJSON(),
  }));
  assert.equal(afterPan.scale, beforePan.scale, 'Wheel scroll & pinch must never change Knowledge Map zoom');
  // Chromium rounds DOMMatrix translations to single precision.
  assert.ok(Math.abs(afterPan.tf.e - beforePan.tf.e + 48) < 0.01, 'Pan left by 48 CSS pixels');
  assert.ok(Math.abs(afterPan.tf.f - beforePan.tf.f + 32) < 0.01, 'Pan up by 32 CSS pixels');
  await page.locator('.kg-hud-btn').filter({ hasText: '+' }).click();
  const afterZoomIn = await page.innerText('.kg-hud-scale');
  assert.ok(parseFloat(afterZoomIn) > parseFloat(beforePan.scale), 'Bottom HUD + button must zoom in');
  await page.locator('.kg-hud-btn').filter({ hasText: '−' }).click();
  // Click directly to edit, with the same centered dialog in both layouts.
  await mapNode('Alpha').click();
  await page.waitForSelector('.kg-editor[open] .kg-edit-form');
  const editFit = await page.evaluate(() => {
    const modal = document.querySelector('.kg-editor[open]');
    const box = modal.getBoundingClientRect();
    const save = modal.querySelector('.kg-save').getBoundingClientRect();
    return modal.matches(':modal') && save.bottom <= box.bottom + 1
      && Math.abs(box.x + box.width / 2 - innerWidth / 2) <= 1
      && Math.abs(box.y + box.height / 2 - innerHeight / 2) <= 1;
  });
  assert.ok(editFit, 'centered edit window should keep Save visible');
  assert.equal(await page.isVisible('.kg-sheet-resizer'), false);
  await page.fill('.kg-edit-form [name="name"]', 'Unsaved name');
  await page.keyboard.press('Escape');
  assert.equal(await mapNode('Alpha').count(), 1);

  if (process.env.READER_TEST_SCREENSHOT) await page.screenshot({ path: process.env.READER_TEST_SCREENSHOT });
  await page.click('.kg-mode-route');
  assert.ok(await page.locator('.kg-node').count() === 2);
  await mapFilter('.kg-isolated');
  assert.equal(await page.locator('.kg-node').count(), 0);
  await page.keyboard.press('Escape');
  await page.reload();
  await page.waitForFunction(() => window.__pdfReaderBridge?.itemsReady);
  await openMap();
  await page.waitForSelector('.kg-node[data-stage="2"]');
  assert.equal(await page.locator('.kg-node[aria-pressed=true]').count(), 0);
  await mapNode('Alpha').click();
  assert.equal(await page.locator('.kg-connection').count(), 1);
  // In left-sidebar docked mode, jumping navigates the PDF while keeping the sidebar open.
  await page.click('.kg-card-jump');
  assert.equal(await page.isVisible('#knowledge-map'), true);
  // Expanding to wide modal mode hides the stacked-only sheet resizer and closes on jump so the PDF is unobstructed.
  await page.click('.kg-dock-toggle');
  assert.equal(await page.locator('#knowledge-map.kg-docked').count(), 0);
  assert.equal(await page.locator('.kg-sheet-resizer').isVisible(), false, 'wide side-by-side layout hides stacked sheet resizer');
  await mapNode('Alpha').click();
  await page.click('.kg-card-jump');
  assert.equal(await page.isVisible('#knowledge-map'), false);
  await page.click('#btn-more');
  await page.click('#mi-initialize');
  await page.waitForSelector('#knowledge-map[open]');
  await page.selectOption('.kg-chapter', '0');
  assert.equal(await page.inputValue('.kg-range [name=last]'), '1');
  await page.click('.kg-start');
  await page.waitForSelector('.kg-skip');
  assert.match(await page.innerText('.kg-coverage'), /1\/2/);
  await page.click('.kg-skip');
  await page.waitForSelector('.kg-other:not([hidden])');
  await page.keyboard.press('Escape');
  await page.reload();
  await page.waitForFunction(() => window.__pdfReaderBridge?.itemsReady);
  await page.click('#btn-more');
  await page.click('#mi-initialize');
  await page.waitForSelector('.kg-other:not([hidden])');
  assert.match(await page.innerText('.kg-coverage'), /1\/2/);
  await page.click('.kg-other summary');
  await page.click('.kg-restore');
  await page.waitForSelector('.kg-skip');
  await page.click('.kg-start');
  await page.waitForSelector('.kg-gaps');
  assert.match(await page.innerText('.kg-coverage'), /2\/2/);
  await page.click('.kg-hit');
  assert.equal(await page.inputValue('.kg-form [name=name]'), 'Gradient descent');
  assert.ok(await page.locator('.kg-editor[open]').evaluate(el => el.matches(':modal')));
  await page.keyboard.press('Escape');
  await page.click('.kg-quick-add');
  assert.equal(await page.inputValue('.kg-editor[open] [name=name]'), 'Gradient descent');
  assert.ok(await page.locator('.kg-editor[open]').evaluate(el => el.matches(':modal')));
  assert.equal(await mapNode('Gradient descent').count(), 0, 'candidate plus must not bypass review');
  await page.click('.kg-save');
  await mapNode('Gradient descent').click();
  // Initially only the OCR block contains the excerpt. Native text wins the next lookup.
  const initialRegion = async route => {
    if (route.request().postDataJSON().op !== 'pages') return route.continue();
    const response = await route.fetch();
    const json = await response.json();
    const first = json.pages[0];
    first.ocr = { text: first.text, blocks: [{ text: first.text, bbox: [0.1, 0.1, 0.4, 0.1] }] };
    first.text = '';
    await route.fulfill({ response, json });
  };
  await page.route('**/api/book-index', initialRegion);
  await cardMore('.kg-card-lookup');
  await page.click('.kg-pin');
  await page.unroute('**/api/book-index', initialRegion);
  await showEvidence();
  await page.waitForSelector('.kg-source');
  assert.match(await page.innerText('.kg-source'), /定义|Definition/);
  execFileSync(python, ['-c', `
import sys
sys.path.insert(0, 'server')
import pdf_store
doc = pdf_store._require_doc(sys.argv[1])
text = "Gradient descent is defined as an optimization method."
pdf_store.save_ocr_pages(doc["id"], doc["fp"], "en-US", {
    1: {"text": text, "blocks": [{"text": text, "bbox": [0.3, 0.1, 0.4, 0.1]}]}})
`, docId], { env: { ...process.env, PDF_READER_NOTES_DIR: notes, PDF_READER_RUN_DIR: join(root, 'run') } });
  await cardMore('.kg-card-lookup');
  await page.click('.kg-evidence-review .kg-update-region');
  await showEvidence();
  await page.waitForSelector('.kg-source');
  await cardMore('.kg-card-lookup');
  await page.locator('.kg-hit').filter({ hasText: 'p.1' }).waitFor();
  assert.equal(await page.locator('.kg-evidence-review').count(), 0);
  const changedText = async route => {
    if (route.request().postDataJSON().op !== 'pages') return route.continue();
    const response = await route.fetch();
    const json = await response.json();
    json.pages[0].text = 'Unrelated replacement';
    json.pages[0].ocr = { text: '', blocks: [] };
    await route.fulfill({ response, json });
  };
  await page.route('**/api/book-index', changedText);
  await page.click('.kg-refresh');
  await page.waitForSelector('.kg-evidence-review');
  assert.match(await page.innerText('.kg-evidence-review'), /Gradient descent/);
  await page.unroute('**/api/book-index', changedText);
  await page.click('.kg-refresh');
  await page.waitForSelector('.kg-hit');
  assert.equal(await page.locator('.kg-evidence-review').count(), 0);
  assert.equal(await page.locator('.kg-pin').count(), 0);
  await page.evaluate(() => window.__pdfReaderBridge.goToPage(2));
  await page.waitForFunction(() => window.__pdfReaderBridge.page === 2);
  await page.locator('.kg-hit').filter({ hasText: 'p.1' }).click();
  await page.waitForFunction(() => window.__pdfReaderBridge.page === 1);
  // Print a full review from the Chinese dialog, including saved knowledge and AI notes.
  if (await page.isVisible('#knowledge-map')) await page.keyboard.press('Escape');
  if (await page.locator('html').getAttribute('lang') !== 'zh-CN') {
    await page.click('#btn-settings');
    await page.selectOption('#settings-lang', 'zh');
    await page.click('#settings-done');
  }
  await page.click('#btn-more');
  await page.click('#mi-export-pdf');
  await page.click('#pdf-export [data-preset=all]');
  assert.equal(await page.textContent('#pdf-export-title'), '导出 PDF 副本');
  if (process.env.READER_EXPORT_SCREENSHOT) {
    await page.locator('#pdf-export').screenshot({ path: process.env.READER_EXPORT_SCREENSHOT });
  }
  await page.route('**/api/export', async route => {
    const body = route.request().postDataJSON();
    await route.continue({ postData: JSON.stringify({ ...body, open: 'none' }) });
  }, { times: 1 });
  const fullResult = page.waitForResponse(r => r.url().endsWith('/api/export'));
  await page.click('#pdf-export-confirm');
  const full = await (await fullResult).json();
  assert.equal(full.knowledge_cards, 3, JSON.stringify(full));
  assert.ok(full.summary_pages > 0 && full.book_pages === 1 && full.knowledge_pages > 0);
  execFileSync(python, ['-c', `
import pymupdf, sys
with pymupdf.open(sys.argv[1]) as doc:
    text = "".join(p.get_text() for p in doc)
    assert "Agent explanation saved" in text and "Background from another book" in text
    assert "Book summary" in text and "Book summary" in doc.embfile_get("My Notes.md").decode()
    assert any(link["page"] == 0 for link in doc[-1].get_links())
`, full.path]);
  // Hold the first eight-page response so the pause click is deterministic.
  const course = join(root, '优化方法.pdf');
  execFileSync(python, ['-c', `
import pymupdf, sys
text = [
    "导数是指函数在某一点的瞬时变化率。",
    "梯度是指由各个偏导数组成的向量。",
    "梯度下降是指沿负梯度方向更新参数的方法。",
    "学习率是指控制每次参数更新幅度的系数。",
    "损失函数是指衡量模型预测与实际结果之间差异的函数。",
    "收敛是指迭代产生的序列逐渐接近某个极限。",
]
with pymupdf.open() as doc:
    for i in range(18):
        doc.new_page().insert_text((60, 100), text[i % len(text)], fontname="china-s")
    doc.set_toc([[1, "微分与梯度", 1], [1, "迭代优化", 9]])
    doc.save(sys.argv[1])
`, course]);
  await page.goto(url + '/?file=' + encodeURIComponent(course));
  await page.waitForFunction(() => window.__pdfReaderBridge?.itemsReady && window.__pdfReaderBridge.pageCount === 18);
  const initialize = async () => {
    await page.click('#btn-more');
    await page.click('#mi-initialize');
  };
  // Hold a committed batch until the user action, even on very fast machines.
  async function duringBatch(startSelector, actionSelector) {
    let firstBatch;
    const received = new Promise(resolve => { firstBatch = resolve; });
    const hold = async route => {
      if (route.request().postDataJSON().op !== 'advance') return route.continue();
      const response = await route.fetch();
      firstBatch(() => route.fulfill({ response }));
    };
    await page.route('**/api/book-index', hold);
    await page.click(startSelector);
    const releaseBatch = await Promise.race([received, new Promise((_, reject) =>
      setTimeout(() => reject(new Error('Missing first batch')), 8000).unref())]);
    try {
      await page.click(actionSelector);
    } finally {
      await releaseBatch();
      await page.unroute('**/api/book-index', hold);
    }
  }
  // Start after a gap. Pausing during the final response must still render results.
  await page.route('**/api/book-index', async route => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...await response.json(), can_ocr: true } });
  }, { times: 1 });
  await initialize();
  await page.fill('.kg-range [name=first]', '7');
  await page.fill('.kg-range [name=last]', '8');
  await duringBatch('.kg-start', '.kg-pause');
  await page.waitForSelector('.kg-hit');
  assert.equal(await page.innerText('.kg-error'), '');
  assert.match(await page.innerText('.kg-coverage'), /2\/18/);
  assert.equal(await page.locator('.kg-resume').count(), 0);
  assert.equal(await page.locator('.kg-hit').count(), 2);
  assert.match(await page.innerText('.kg-index-results'), /导数 · p\.7/);
  assert.match(await page.innerText('.kg-index-results'), /梯度 · p\.8/);
  // Even pages with native text can request Vision. Simulate its response on Linux.
  await page.click('.kg-ocr-page summary');
  await page.fill('.kg-ocr-page input', '8');
  await page.route('**/api/book-index', async route => {
    const request = route.request().postDataJSON();
    assert.equal(request.op, 'ocr');
    assert.equal(request.page, 8);
    await route.fulfill({ json: { ok: true, recognized: false } });
  }, { times: 1 });
  await page.click('.kg-ocr-page button');
  await page.locator('.kg-ocr-page button').filter({ hasText: /retry|重试/ }).waitFor();
  await duringBatch('.kg-start', '.kg-pause');
  await page.waitForSelector('.kg-resume');
  assert.match(await page.innerText('.kg-coverage'), /8\/18/);
  await page.reload();
  await page.waitForFunction(() => window.__pdfReaderBridge?.itemsReady);
  await initialize();
  await page.waitForSelector('.kg-resume');
  assert.match(await page.innerText('.kg-coverage'), /8\/18/);
  const completed = page.waitForResponse(r => r.url().endsWith('/api/book-index')
    && r.request().postDataJSON().op === 'advance' && r.request().postDataJSON().next_page === 17);
  await duringBatch('.kg-resume', '.kg-close');
  await completed;
  await initialize();
  await page.waitForSelector('.kg-skip');
  assert.match(await page.innerText('.kg-coverage'), /18\/18/);
  assert.equal(await page.locator('.kg-hit').count(), 6);
  assert.equal(await page.locator('.kg-node').count(), 0);
  // Confirm four suggestions and explore three relationships from the center.
  for (const term of ['导数', '梯度', '梯度下降', '学习率']) {
    await page.locator('.kg-hit').filter({ hasText: new RegExp('^' + term + ' ·') }).click();
    await page.click('.kg-save');
    await mapNode(term).waitFor();
    if (term !== '学习率') await initialize();
  }
  async function connect(source, target, relation) {
    await page.click('.kg-action-link');
    await page.click(`.kg-link-palette [data-relation="${relation}"]`);
    await mapNode(source).click();
    const saved = page.waitForResponse(r => r.url().endsWith('/api/knowledge'));
    await mapNode(target).click();
    await saved;
    await page.waitForSelector('.kg-body:not([inert])');
  }
  await connect('导数', '梯度', 'requires');
  await connect('梯度', '梯度下降', 'requires');
  await connect('梯度', '学习率', 'related');
  await mapNode('梯度').click();
  await cardMore('.kg-card-focus');
  assert.equal(await page.locator('.kg-neighbor').count(), 3);
  assert.match(await page.locator('.kg-neighbor').filter({ hasText: '导数' }).innerText(), /先修/);
  assert.match(await page.locator('.kg-neighbor').filter({ hasText: '梯度下降' }).innerText(), /后续/);
  if (process.env.READER_FOCUS_SCREENSHOT) await page.screenshot({ path: process.env.READER_FOCUS_SCREENSHOT });
  await page.click('.kg-focus-exit');
  const indexStatus = page.waitForResponse(r => r.url().endsWith('/api/book-index')
    && r.request().postDataJSON()?.op === 'status');
  const indexPages = page.waitForRequest(r => r.url().endsWith('/api/book-index')
    && r.postDataJSON()?.op === 'pages');
  await initialize();
  const indexSnapshot = await (await indexStatus).json();
  assert.match(indexSnapshot.index_scope, /^[a-f0-9]{64}$/);
  assert.equal((await indexPages).postDataJSON().index_scope, indexSnapshot.index_scope);
  await page.waitForSelector('.kg-hit');
  assert.equal(await page.locator('.kg-hit').count(), 2);
  if (process.env.READER_INDEX_SCREENSHOT) await page.screenshot({ path: process.env.READER_INDEX_SCREENSHOT });
  // Step 2 AI map panel opens automatically on Initialize PDF.
  if (await page.locator('.kg-ai').getAttribute('open') === null) await page.click('.kg-ai summary');
  // Only a user-confirmed Agent handoff may generate a map. Resume an
  // interrupted extraction without replaying pages or leaving the old token live.
  assert.equal(await page.locator('.kg-generate').count(), 0);
  const copyGraph = async () => {
    const before = await page.evaluate(() => window.copied.length);
    await page.click('.kg-host-copy');
    await page.click('.kg-graph-ok');
    await page.waitForFunction(n => window.copied.length === n + 1, before);
    await page.waitForSelector('.kg-progress');
    return page.evaluate(() => window.copied.at(-1).match(/kg_[a-f0-9]{64}/)[0]);
  };
  const firstGraphStart = page.waitForRequest(r => r.url().endsWith('/api/graph/run')
    && r.postDataJSON()?.op === 'start');
  const firstToken = await copyGraph();
  assert.equal((await firstGraphStart).postDataJSON().index_scope, indexSnapshot.index_scope);
  execFileSync(python, ['-c', `
import sys
sys.path.insert(0, 'server')
from mcp_server import pdf_graph_batch
token = sys.stdin.read()
batch = pdf_graph_batch(token)
assert batch['phase'] == 'extract' and batch['step'] == 0, batch
batch = pdf_graph_batch(token, 0, {
    "nodes": [{"name": "向量", "origin": "concept", "summary": "多个分量", "page": 2, "quote": "偏导数组成的向量"},
              {"name": "虚构", "origin": "concept", "page": 2, "quote": "not in this book"}],
    "edges": [{"source": "向量", "target": "梯度", "relation": "requires", "weight": 3,
               "reason": "用向量定义梯度", "page": 2, "quote": "梯度是指由各个偏导数组成的向量"}],
})
assert batch['step'] == 1, batch
`], { input: firstToken, env: localEnv });
  await page.click('.kg-progress');
  const resumedToken = await copyGraph();
  assert.notEqual(resumedToken, firstToken);
  execFileSync(python, ['-c', `
import json, sys
sys.path.insert(0, 'server')
from mcp_server import pdf_graph_batch
from pdf_db import PdfError
old, token = json.load(sys.stdin)
try:
    pdf_graph_batch(old)
    raise AssertionError('A replaced token must not read another batch')
except PdfError as exc:
    assert 'expired' in str(exc)
batch = pdf_graph_batch(token)
for step in (1, 2):
    assert batch['phase'] == 'extract' and batch['step'] == step, batch
    batch = pdf_graph_batch(token, step, {"nodes": [], "edges": []})
assert batch['phase'] == 'done', batch
`], { input: JSON.stringify([firstToken, resumedToken]), env: localEnv });
  await page.waitForSelector('.kg-accept-graph');
  if (process.env.READER_GRAPH_SCREENSHOT) await page.screenshot({ path: process.env.READER_GRAPH_SCREENSHOT });
  assert.equal(await page.locator('.kg-ai label').count(), 2);
  // Quick-select toolbar works and preview items expose clickable source page jumps.
  assert.ok(await page.locator('.kg-preview-jump').count() >= 1);
  await page.click('.kg-select-none');
  assert.ok(await page.isDisabled('.kg-accept-graph'));
  await page.click('.kg-select-all');
  await page.locator('.kg-ai label input').first().uncheck();
  await page.click('.kg-ai > summary');
  await page.click('.kg-ai > summary');
  assert.equal(await page.locator('.kg-ai label input').first().isChecked(), false);
  assert.ok(await page.locator('.kg-ai label input').last().isDisabled());
  assert.ok(await page.isDisabled('.kg-accept-graph'));
  await page.locator('.kg-ai label input').first().check();
  assert.match(await page.innerText('.kg-accept-graph'), /2/);
  assert.equal(await page.locator('.kg-node').count(), 4);
  await page.click('.kg-accept-graph');
  await page.locator('.kg-details h2').filter({ hasText: '向量' }).waitFor();
  assert.equal(await page.locator('.kg-node').count(), 5);
  assert.match(await page.innerText('.kg-connection'), /梯度/);
  // Hand the reader's scoped token to the real Python tool in another process.
  await initialize();
  if (await page.locator('.kg-ai').getAttribute('open') === null) await page.click('.kg-ai summary');
  const beforeCancel = await page.evaluate(() => window.copied.length);
  await page.click('.kg-host-copy');
  await page.keyboard.press('Escape');
  await page.waitForSelector('.kg-host-copy:enabled');
  assert.equal(await page.evaluate(() => window.copied.length), beforeCancel);
  const graphToken = await copyGraph();
  // Canceling either confirmation must not stop the active Agent progress poll.
  for (const selector of ['.kg-discard', '.kg-host-copy']) {
    await page.click(selector);
    await page.waitForSelector('dialog.kg-graph-confirm[open]');
    const nextPoll = page.waitForResponse(response =>
      response.url().endsWith('/api/graph/run') && response.request().postDataJSON()?.op === 'status');
    await page.keyboard.press('Escape');
    await nextPoll;
    assert.equal(await page.locator('.kg-graph-confirm[open]').count(), 0);
  }
  execFileSync(python, ['-c', `
import sys
sys.path.insert(0, 'server')
from mcp_server import pdf_graph_batch
token = sys.stdin.read()
batch = pdf_graph_batch(token)
for step in range(3):
    assert batch['phase'] == 'extract' and batch['step'] == step, batch
    nodes = [{"name": "迭代", "origin": "method", "page": 3, "quote": "负梯度方向更新参数"}] if step == 0 else []
    batch = pdf_graph_batch(token, step, {"nodes": nodes, "edges": []})
assert batch["phase"] == "done", batch
`], { input: graphToken, env: { ...process.env, PDF_READER_NOTES_DIR: notes, PDF_READER_RUN_DIR: join(root, 'run') } });
  await page.reload();
  await page.waitForFunction(() => window.__pdfReaderBridge?.itemsReady);
  await initialize();
  if (await page.locator('.kg-ai').getAttribute('open') === null) await page.click('.kg-ai summary');
  await page.waitForSelector('.kg-accept-graph');
  assert.equal(await page.locator('.kg-node').count(), 5);
  assert.match(await page.innerText('.kg-ai'), /迭代/);
  await page.click('.kg-accept-graph');
  await page.locator('.kg-details h2').filter({ hasText: '迭代' }).waitFor();
  assert.equal(await page.locator('.kg-node').count(), 6);
  // Drop a three-chunk PDF. First lose the connection mid-file, then retry
  // the import immediately and lose each response after the server committed.
  await page.goto(url + '/');
  await page.waitForFunction(() => Boolean(window.__pdfReaderBridge));
  await page.route('**/synthetic-drop.pdf', route => route.fulfill({ path: dropped }));
  await page.evaluate(async () => {
    const file = new File([await (await fetch('/synthetic-drop.pdf')).blob()], 'drop.pdf', { type: 'application/pdf' });
    window.dropPdf = () => {
      const dataTransfer = new DataTransfer();
      dataTransfer.items.add(file);
      document.getElementById('stage').dispatchEvent(new DragEvent('drop', { dataTransfer }));
    };
    const send = window.sidecar.fetch.bind(window.sidecar);
    window.uploadAttempts = [];
    window.sidecar.fetch = async (path, opts) => {
      if (path !== '/api/upload') return send(path, opts);
      const { offset, cancel } = JSON.parse(opts.body);
      if (!window.cancelledImport && offset) throw new Error('Simulated disconnect');
      const response = await send(path, opts);
      if (cancel) window.cancelledImport = true;
      else if (window.cancelledImport && window.uploadAttempts.push(offset) % 2) {
        await response.arrayBuffer();
        throw new Error('Simulated missing acknowledgement');
      }
      return response;
    };
    window.dropPdf();
  });
  await page.waitForFunction(() => window.cancelledImport);
  assert.equal(readdirSync(join(root, 'run')).some(name => name.startsWith('upload_')), false);
  await page.evaluate(() => window.dropPdf());
  // Six real uploads plus SQLite and PDF.js finish the replay; on a shared
  // runner this can exceed the usual eight-second UI wait.
  await page.waitForFunction(() => window.__pdfReaderM1?.state?.doc?.name === 'drop.pdf' && window.__pdfReaderBridge?.itemsReady,
    undefined, { timeout: 30_000 });
  assert.deepEqual(await page.evaluate(() => window.uploadAttempts), [0, 0, 2097152, 2097152, 4194304, 4194304]);
  assert.ok(readFileSync(join(notes, 'Imported PDFs', 'drop.pdf')).equals(readFileSync(dropped)));
  assert.deepEqual(errors, []);
  assert.deepEqual(requests, []);
  console.log('Standalone browser acceptance passed');
} finally {
  provider.close();
  provider.closeAllConnections();
  await browser?.close();
  if (server && server.exitCode === null) {
    const exited = once(server, 'exit');
    server.kill();
    await exited;
  }
  rmSync(root, { recursive: true, force: true });
}

// Keep focused scenarios on the same serial acceptance path used by CI.
execFileSync(process.execPath, ['tests/reader_chat_browser.mjs'], { stdio: 'inherit' });
execFileSync(process.execPath, ['tests/reader_orca_browser.mjs'], { stdio: 'inherit' });
execFileSync(process.execPath, ['tests/outline_browser.mjs'], { stdio: 'inherit' });
execFileSync(process.execPath, ['tests/knowledge_manual_browser.mjs'], { stdio: 'inherit' });
execFileSync(process.execPath, ['tests/knowledge_graph_review_browser.mjs'], { stdio: 'inherit' });
execFileSync(process.execPath, ['tests/mastery_browser.mjs'], { stdio: 'inherit' });
execFileSync(process.execPath, ['tests/knowledge_links_browser.mjs'], { stdio: 'inherit' });
execFileSync(process.execPath, ['tests/knowledge_star_visibility_browser.mjs'], { stdio: 'inherit' });
execFileSync(process.execPath, ['tests/reader_review_browser.mjs'], { stdio: 'inherit' });
execFileSync(process.execPath, ['tests/reader_lifecycle_browser.mjs'], { stdio: 'inherit' });
execFileSync(process.execPath, ['tests/settings_browser.mjs'], { stdio: 'inherit' });
execFileSync(process.execPath, ['tests/knowledge_loader_browser.mjs'], { stdio: 'inherit' });
execFileSync(process.execPath, ['tests/settings_persistence_browser.mjs'], { stdio: 'inherit' });
execFileSync(process.execPath, ['tests/reader_rotation_browser.mjs'], { stdio: 'inherit' });
