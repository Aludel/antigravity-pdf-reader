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
const notes = join(root, 'notes');
const python = process.env.PDF_READER_PYTHON || 'python3';
let browser, server, pending;
const requests = [];
const provider = createServer(async (req, res) => {
  let source = '';
  for await (const chunk of req) source += chunk;
  const rawContent = JSON.parse(source).messages?.[0]?.content;
  const prompt = typeof rawContent === 'string' ? rawContent : rawContent?.[0]?.text;
  if (prompt?.startsWith('PDF_GRAPH:')) {
    const { pages } = JSON.parse(prompt.split('\n').at(-1));
    const graph = pages[0].page === 1 ? {
      nodes: [{ name: '向量', origin: 'concept', summary: '多个分量', page: 2, quote: '偏导数组成的向量' },
        { name: '虚构', origin: 'concept', page: 2, quote: 'not in this book' }],
      edges: [{ source: '向量', target: '梯度', relation: 'requires', weight: 3,
        reason: '用向量定义梯度', page: 2, quote: '梯度是指由各个偏导数组成的向量' }],
    } : { nodes: [], edges: [] };
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(graph) } }] }));
    return;
  }
  requests.push(JSON.parse(source));
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  res.write('data: {"choices":[{"delta":{"content":"A partial answer"}}]}\n\n');
  pending = res;
});
try {
  execFileSync(python, ['-c', `
import pymupdf, sys
doc = pymupdf.open()
doc.new_page().insert_text((72, 72), "Gradient descent is defined as an optimization method.")
doc.new_page()
doc.set_toc([[1, "Methods", 1], [1, "Exercises", 2]])
doc.save(sys.argv[1])
stream = doc[0].get_contents()[0]
doc.update_stream(stream, doc.xref_stream(stream) + b" " * (4 * 1024 * 1024), compress=False)
doc.save(sys.argv[2])
`, pdf, dropped]);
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
  browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1180, height: 800 } });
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
  await page.click('#btn-area');
  await page.mouse.move(250, 215);
  await page.mouse.down();
  await page.mouse.move(450, 300, { steps: 5 });
  await page.mouse.up();
  await page.click('#area-tray');
  await page.waitForSelector('.tray-card img');
  assert.equal(await page.isVisible('#tray-send-chat'), false);
  assert.equal(await page.isVisible('#tray-copy-chat'), true);
  await page.evaluate(() => window.__pdfReaderM1.addToTray({ page: 2, kind: 'selection', quote: 'Excluded' }));
  const expectedSig = await page.evaluate(() => window.__pdfReaderM1.state.traySig);
  const update = page.waitForRequest(req => req.url().endsWith('/api/tray/update'));
  await page.locator('.tray-cb').nth(1).uncheck();
  assert.equal((await update).postDataJSON().expected_sig, expectedSig);
  await page.waitForSelector('#tray-clear-selected');
  await page.fill('#tray-prompt', 'Explain this area');
  await page.waitForSelector('#tray-direct');
  // Simulate an embedded reader without clipboard permission.
  let submissions = 0;
  page.on('request', req => { if (req.url().endsWith('/api/ai/annotate')) submissions++; });
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: async () => { throw Error('denied'); } } });
    document.execCommand = () => false;
  });
  assert.equal(await page.getAttribute('#btn-auto-annotate', 'aria-pressed'), 'false');
  // An in-flight enabled state must not overwrite a newer opt-out.
  await page.evaluate(() => {
    const fetch = window.sidecar.fetch.bind(window.sidecar);
    window.stateRequests = [];
    window.sidecar.fetch = async (path, options) => {
      if (path === '/api/state') {
        const enabled = JSON.parse(options.body).auto_annotate;
        if (enabled || window.releaseEnabled) {
          window.stateRequests.push(enabled);
          if (enabled) await new Promise(resolve => { window.releaseEnabled = resolve; });
          else window.sidecar.fetch = fetch;
        }
      }
      return fetch(path, options);
    };
  });
  await page.click('#btn-auto-annotate');
  await page.waitForFunction(() => window.releaseEnabled);
  await page.click('#btn-auto-annotate');
  await page.waitForSelector('#btn-auto-annotate[aria-pressed=false]');
  assert.deepEqual(await page.evaluate(() => window.stateRequests), [true]);
  const disabled = page.waitForResponse(r => r.url().endsWith('/api/state') && !r.request().postDataJSON().auto_annotate);
  await page.evaluate(() => window.releaseEnabled());
  await disabled;
  assert.equal(JSON.parse(readFileSync(join(root, 'run', 'state.json'), 'utf8')).annotation_fp, '');
  const enabled = page.waitForResponse(r => r.url().endsWith('/api/state') && r.request().postDataJSON().auto_annotate);
  await page.click('#btn-auto-annotate');
  const firstState = (await enabled).request().postDataJSON();
  const readerState = () => JSON.parse(readFileSync(join(root, 'run', 'state.json'), 'utf8'));
  assert.equal(readerState().annotation_fp, await page.evaluate(() => window.__pdfReaderM1.state.doc.fp));
  assert.ok(readerState().annotation_until > Date.now());
  assert.ok(readerState().annotation_until <= firstState.annotation_sent + 30000);
  // A conversation switch with no selection change must still update the reader state.
  const switchChat = async cid => {
    const updated = page.waitForResponse(r => r.url().endsWith('/api/state') && r.request().postDataJSON().cid === cid);
    await page.evaluate(id => { window.sidecar.conversationId = id; }, cid);
    await updated;
    assert.equal(readerState().conversation_id, cid);
  };
  const firstRevision = readerState().annotation_revision;
  await switchChat('alternate-conversation');
  const replay = body => page.evaluate(async data => {
    const response = await window.sidecar.fetch('/api/state', { method: 'POST', body: JSON.stringify(data) });
    return response.json();
  }, body);
  // A delayed state request from another tab cannot roll the newer context back.
  assert.equal((await replay(firstState)).superseded, true);
  assert.equal((await replay({ ...firstState, renew_revision: firstRevision, annotation_sent: Date.now() })).superseded, true);
  assert.equal(readerState().conversation_id, 'alternate-conversation');
  await switchChat(firstState.cid);
  assert.notEqual(readerState().annotation_revision, firstRevision);
  // Simulate a disconnected reader. No success claim or renewal while an opt-out is unacknowledged.
  const beforeDisconnect = readerState().annotation_until;
  await page.evaluate(async () => {
    const fetch = window.sidecar.fetch.bind(window.sidecar);
    window.reconnect = () => { window.sidecar.fetch = fetch; };
    window.sidecar.fetch = async (path, options) => {
      if (path === '/api/annotation-mode' || path === '/api/state') throw new Error('Disconnected');
      return fetch(path, options);
    };
    await window.__pdfReaderBridge.reportState({ immediate: true });
  });
  assert.match(await page.getAttribute('#btn-auto-annotate', 'title'), /Renewal failed|未能续期/);
  await page.click('#btn-auto-annotate');
  assert.match(await page.getAttribute('#btn-auto-annotate', 'title'), /30/);
  assert.equal(await page.getAttribute('#btn-auto-annotate', 'aria-pressed'), 'true');
  assert.equal(readerState().annotation_until, beforeDisconnect);
  // Reopening the reader while disconnected must not turn the pending marker into a false "off".
  const reopened = await context.newPage();
  reopened.setDefaultTimeout(8000);
  try {
    await reopened.route('**/api/annotation-mode', route => route.abort());
    await reopened.route('**/api/state', route => route.abort());
    await reopened.goto(page.url());
    await reopened.waitForFunction(() => window.__pdfReaderBridge?.itemsReady);
    assert.match(await reopened.getAttribute('#btn-auto-annotate', 'title'), /30/);
    assert.equal(await reopened.evaluate(() => window.__pdfReaderBridge.autoAnnotate), false);
    assert.equal(readerState().annotation_until, beforeDisconnect);
  } finally {
    await reopened.close();
  }
  await page.evaluate(() => window.reconnect());
  await page.waitForSelector('#btn-auto-annotate[aria-pressed=false]');
  assert.equal(readerState().annotation_fp, '');
  assert.equal((await replay(firstState)).revoked, true);
  assert.equal(readerState().annotation_fp, '');
  // Re-enabling never restores a previously issued consent or anchor identity.
  const reenabled = page.waitForResponse(r => r.url().endsWith('/api/state') && r.request().postDataJSON().auto_annotate);
  await page.click('#btn-auto-annotate');
  await reenabled;
  assert.notEqual(readerState().annotation_mode, firstState.annotation_mode);
  assert.notEqual(readerState().annotation_revision, firstRevision);
  assert.equal((await replay(firstState)).revoked, true);
  await page.click('#tray-copy-chat');
  await page.click('#handoff-confirm');
  await page.waitForSelector('#prompt-copy:visible');
  const manual = await page.inputValue('#prompt-copy-text');
  await page.keyboard.press('Escape');
  await page.waitForSelector('#prompt-copy', { state: 'hidden' });
  await page.waitForSelector('#ai-status-copy:visible');
  assert.equal(await page.locator('.pr-task-anchor, .agent-beacon.breathing').count(), 0);
  assert.equal(await page.isVisible('#ai-status-dot'), false);
  assert.match(manual, /begin_generation=true/);
  const taskId = await page.evaluate(() => window.__pdfReaderM1.state.activeTask.id);
  assert.equal(await page.evaluate(() => window.__pdfReaderM1.state.activeTask.snapshot.tray_items.length), 1);
  await page.click('#tray-clear-selected');
  await page.waitForFunction(() => window.__pdfReaderM1.state.trayItems.length === 1);
  assert.equal(await page.locator('.tray-thumb-text').innerText(), 'Excluded');
  assert.ok(manual.includes(`pdf_current(task_id="${taskId}")`));
  assert.ok(manual.includes(`source_task_id="${taskId}"`));
  // Reload must adopt the same queued task without creating or copying a new one.
  await page.addInitScript(() => {
    window.copied = [];
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: async text => window.copied.push(text) } });
  });
  await page.reload();
  await page.waitForSelector('#ai-status-copy:visible');
  assert.equal(await page.evaluate(() => window.__pdfReaderM1.state.activeTask.id), taskId);
  assert.deepEqual(await page.evaluate(() => window.copied), []);
  await page.click('#ai-status-copy');
  assert.deepEqual(await page.evaluate(() => window.copied), [manual]);
  assert.equal(submissions, 1);
  assert.equal(await page.getAttribute('#btn-auto-annotate', 'aria-pressed'), 'true');
  assert.equal(await page.locator('.agent-beacon.breathing').count(), 0);
  execFileSync(python, ['-c', `
import sys
sys.path.insert(0, 'server')
import mcp_server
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
  await page.click('#btn-auto-annotate');
  await page.waitForSelector('#btn-auto-annotate[aria-pressed=false]');
  await page.click('#drawer-close');
  if (await page.locator('#btn-area.active').count()) await page.click('#btn-area');
  await page.waitForTimeout(320); // let Fit-Width ResizeObserver settle after closing drawer
  // Verify clear button naming & crisp SVG icons (no raw pushpin/memo emojis)
  assert.match(await page.innerText('#sel-pin'), /Quick Ask|快捷提问/);
  assert.doesNotMatch(await page.innerText('#sel-pin'), /📌/);
  assert.equal(await page.locator('#sel-pin svg').count(), 1, 'Quick Ask button should render an SVG icon');
  assert.equal(await page.locator('#pop-pin svg').count(), 1, 'Popover Quick Ask button should render an SVG icon');
  assert.equal(await page.locator('#btn-page-note svg').count(), 1, 'Topbar Notes button should render an SVG icon');
  assert.equal(await page.locator('#fchip-note svg').count(), 1, 'Drawer Notes chip should render an SVG icon');
  assert.match(await page.innerText('#sel-tray'), /Multi \/ AI Note|多选\/批注/);
  assert.match(await page.innerText('#tray-ai-note'), /AI Note|生成 AI 批注/);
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
  await page.click('#pop-comment .m1-md-preview');
  await page.locator('.tray-cb').check();
  await page.click('#tray-direct');
  await page.waitForSelector('#ai-preview:visible');
  assert.equal(await page.isVisible('#ai-status-copy'), false);
  assert.equal(await page.isVisible('#ai-status-dot.breathing'), true);
  assert.equal(await page.innerText('#ai-preview'), 'A partial answer');
  assert.equal(requests[0].stream, true);
  assert.doesNotMatch(readFileSync(draft, 'utf8'), /partial answer/);
  await page.click('#ai-status-cancel');
  await page.waitForSelector('#ai-preview', { state: 'hidden' });
  assert.equal(await page.locator('.agent-beacon.breathing').count(), 0);
  assert.doesNotMatch(readFileSync(draft, 'utf8'), /partial answer/);
  await page.click('#tray-direct');
  await page.waitForSelector('#ai-preview:visible');
  assert.equal(requests.length, 2);
  pending.end('data: {"choices":[{"delta":{"content":" completed"}}]}\n\ndata: [DONE]\n\n');
  await page.waitForFunction(() => window.__pdfReaderBridge.items.some(it => it.comment === 'A partial answer completed'));
  // Item polling can beat the terminal task response. Let the completion toast
  // and generation beacon settle before testing a separate tray error.
  await page.waitForSelector('#ai-status-pill', { state: 'hidden' });
  assert.equal(await page.locator('.pr-task-anchor, .agent-beacon.breathing').count(), 0);
  assert.equal(readFileSync(draft, 'utf8').match(/partial answer completed/g)?.length, 1);
  assert.equal(readFileSync(md, 'utf8'), merged);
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

  // Three real crops, only A and C selected. No host messages leave this page.
  await page.evaluate(() => {
    window.hostMessages = [];
    window.sidecar.conversationId = 'test-conversation';
    window.sidecar.agent = { sendMessage: async (text, id) => window.hostMessages.push({ text, id }) };
  });
  for (const x of [210, 280, 350]) {
    if (!(await page.locator('#btn-area.active').count())) await page.click('#btn-area');
    await page.mouse.move(x, 260);
    await page.mouse.down();
    await page.mouse.move(x + 60, 320, { steps: 4 });
    await page.mouse.up();
    await page.click('#area-tray');
    await page.waitForFunction(n => window.__pdfReaderM1.state.trayItems.length === n, (x - 210) / 70 + 1);
  }
  await page.locator('.tray-cb').nth(1).uncheck();
  await page.waitForSelector('#tray-clear-selected');
  await page.fill('#tray-prompt', 'Compare A and C');
  const selected = await page.evaluate(() => window.__pdfReaderM1.state.trayItems.filter(i => i.selected).map(i => i.id));
  assert.equal(selected.length, 2);
  await page.click('#btn-auto-annotate');
  await page.waitForSelector('#btn-auto-annotate[aria-pressed=true]');
  // A task may be created after consent changes, but its instructions must not be delivered.
  const beforeCopy = await page.evaluate(() => window.copied);
  await page.route('**/api/ai/annotate', async route => {
    const response = await route.fetch();
    await page.evaluate(() => document.getElementById('btn-auto-annotate').click());
    await page.waitForSelector('#btn-auto-annotate[aria-pressed=false]');
    await route.fulfill({ response });
  }, { times: 1 });
  const revoked = page.waitForResponse(r => r.url().endsWith('/api/ai/annotate'));
  await page.click('#tray-copy-chat');
  await page.click('#handoff-confirm');
  const revokedTask = (await (await revoked).json()).task;
  assert.ok(revokedTask.snapshot.annotation_binding);
  await page.waitForSelector('#tray-copy-chat:enabled');
  assert.deepEqual(await page.evaluate(() => window.copied), beforeCopy);
  assert.equal(await page.evaluate(() => window.hostMessages.length), 0);
  await page.waitForSelector('#ai-status-pill', { state: 'hidden' });
  execFileSync(python, ['-c', `
import sys
sys.path.insert(0, 'server')
import mcp_server
for params in ({'begin_generation': True}, {'comment': 'Do not save'}):
    try:
        mcp_server.pdf_add_note(source_task_id=sys.argv[1], **params)
    except mcp_server.PdfError as exc:
        assert 'permission' in str(exc)
    else:
        raise AssertionError('Revoked automatic task accepted')
`, revokedTask.id], { env: { ...process.env, PDF_READER_NOTES_DIR: notes, PDF_READER_RUN_DIR: join(root, 'run') } });

  await page.click('#btn-auto-annotate');
  await page.waitForSelector('#btn-auto-annotate[aria-pressed=true]');
  await page.press('#tray-prompt', 'Enter');
  assert.match(await page.innerText('#handoff-warning'), /write|写入/i);
  await page.click('#handoff-confirm');
  await page.waitForFunction(() => window.hostMessages.length === 1);
  const forced = await page.evaluate(() => window.hostMessages.pop());
  assert.equal(forced.id, 'test-conversation');
  assert.match(forced.text, /begin_generation=true/);
  assert.doesNotMatch(forced.text, /handoff_id/);
  await page.click('#ai-status-cancel');
  await page.waitForSelector('#ai-status-pill', { state: 'hidden' });
  await page.click('#btn-auto-annotate');
  await page.waitForSelector('#btn-auto-annotate[aria-pressed=false]');
  let handoffCount = 0;
  page.on('request', req => { if (req.url().endsWith('/api/tray/handoff')) handoffCount++; });
  await page.click('#tray-send-chat');
  assert.match(await page.innerText('#handoff-target'), /test-conversation/);
  assert.match(await page.innerText('#handoff-title'), /2/);
  await page.click('#handoff-cancel');
  await page.waitForSelector('#tray-send-chat:enabled');
  assert.equal(handoffCount, 0);
  assert.equal(await page.evaluate(() => window.hostMessages.length), 0);
  await page.click('#tray-send-chat');
  const handoff = page.waitForResponse(r => r.url().endsWith('/api/tray/handoff'));
  await page.click('#handoff-confirm');
  const snapshot = await (await handoff).json();
  assert.deepEqual(snapshot.task.snapshot.tray_items.map(i => i.id), selected);
  await page.waitForFunction(() => window.hostMessages.length === 1);
  const [sent] = await page.evaluate(() => window.hostMessages);
  assert.equal(sent.id, 'test-conversation');
  assert.ok(sent.text.includes('Compare A and C'));
  assert.ok(sent.text.includes('pdf_current(handoff_id="' + snapshot.handoff_id + '")'));
  await page.click('#tray-copy-chat');
  assert.match(await page.innerText('#handoff-target'), /clipboard|剪贴板/i);
  await page.click('#handoff-confirm');
  await page.waitForFunction(() => window.copied.at(-1)?.includes('handoff_id='));
  assert.equal(await page.evaluate(() => window.hostMessages.length), 1);
  await page.route('**/api/tray/handoff', async route => {
    const response = await route.fetch();
    await page.evaluate(() => { window.sidecar.conversationId = 'another-chat'; });
    await route.fulfill({ response });
  }, { times: 1 });
  await page.click('#tray-send-chat');
  await page.click('#handoff-confirm');
  await page.waitForFunction(() => window.sidecar.conversationId === 'another-chat'
    && !document.getElementById('tray-send-chat').disabled);
  assert.equal(await page.evaluate(() => window.hostMessages.length), 1);
  if (await page.locator('html').getAttribute('lang') !== 'zh-CN') {
    await page.click('#btn-more');
    await page.click('#mi-lang');
  }
  const openMap = async () => {
    await page.click('#btn-knowledge');
    await page.waitForSelector('#knowledge-map[open]');
  };
  await openMap();
  await page.click('.kg-add');
  await page.fill('.kg-form [name=name]', 'Alpha');
  await page.fill('.kg-form [name=summary]', 'Energy $E=mc^2$');
  await page.click('.kg-save');
  await page.waitForSelector('.kg-summary .katex');
  await page.click('.kg-progress');
  await page.waitForSelector('.kg-node[data-stage="1"]');
  await page.click('.kg-progress');
  await page.waitForSelector('.kg-node[data-stage="2"]');
  await page.click('.kg-progress');
  await page.locator('.kg-details p').filter({ hasText: /Mentions 1|再次提及 1/ }).waitFor();
  await page.click('.kg-add');
  await page.fill('.kg-form [name=name]', 'Prerequisite');
  await page.selectOption('.kg-form [name=origin]', 'supplement');
  await page.fill('.kg-form [name=summary]', 'Background from another book');
  await page.click('.kg-save');
  await page.click('.kg-link');
  await page.waitForSelector('.kg-connection');
  await page.click('.kg-focus');
  await page.click('.kg-neighbor');
  assert.equal(await page.innerText('.kg-hub strong'), 'Alpha');
  await page.click('.kg-follow');
  assert.equal(await page.innerText('.kg-hub strong'), 'Prerequisite');
  await page.click('.kg-focus');
  // Verify default left-sidebar dock, no PDF-init clutter inside map bar, resizer width adjustment, and Obsidian-style spring dragging.
  assert.equal(await page.locator('#knowledge-map .kg-scan').count(), 0);
  assert.equal(await page.locator('#knowledge-map .kg-ai-trigger').count(), 0);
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

  // Drag star Alpha freely and verify connected neighbor & SVG edge follow via live spring physics.
  const alphaNode = page.locator('.kg-node').filter({ hasText: /^Alpha$/ });
  const prereqNode = page.locator('.kg-node').filter({ hasText: /^Prerequisite$/ });
  const alphaBefore = await alphaNode.boundingBox();
  const prereqBefore = await prereqNode.boundingBox();
  const edgeBefore = await page.locator('.kg-edge').first().getAttribute('d');
  await page.mouse.move(alphaBefore.x + alphaBefore.width / 2, alphaBefore.y + 34);
  await page.mouse.down();
  await page.mouse.move(alphaBefore.x + alphaBefore.width / 2 + 130, alphaBefore.y + 34 + 60, { steps: 12 });
  await page.waitForTimeout(260);
  await page.mouse.up();
  await page.waitForTimeout(260);
  const alphaAfter = await alphaNode.boundingBox();
  const prereqAfter = await prereqNode.boundingBox();
  const edgeAfter = await page.locator('.kg-edge').first().getAttribute('d');
  const alphaMove = Math.hypot(alphaAfter.x - alphaBefore.x, alphaAfter.y - alphaBefore.y);
  const prereqMove = Math.hypot(prereqAfter.x - prereqBefore.x, prereqAfter.y - prereqBefore.y);
  assert.ok(alphaMove > 60, `expected dragged star to move, got ${alphaMove}`);
  assert.ok(prereqMove > 6, `expected connected star to follow via spring physics, got ${prereqMove}`);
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
  // Verify the Edit Concept sheet keeps Save inside the viewport and can be pulled down via its handle.
  await page.locator('.kg-secondary-btn').click();
  await page.waitForSelector('.kg-edit-form');
  const editFit = await page.evaluate(() => {
    const dlg = document.getElementById('knowledge-map').getBoundingClientRect();
    const det = document.querySelector('.kg-details').getBoundingClientRect();
    const save = document.querySelector('.kg-save').getBoundingClientRect();
    return { detInside: det.bottom <= dlg.bottom + 1, saveVisible: save.bottom <= dlg.bottom + 1, h: det.height };
  });
  assert.ok(editFit.detInside && editFit.saveVisible, `Edit form should stay inside dialog without clipping: ${JSON.stringify(editFit)}`);
  const sheetHandle = await page.locator('.kg-sheet-resizer').boundingBox();
  assert.ok(sheetHandle && sheetHandle.height > 0, 'Docked editor should have a visible resize handle');
  {
    await page.fill('.kg-edit-form [name="name"]', 'Unsaved name');
    await page.mouse.move(sheetHandle.x + sheetHandle.width / 2, sheetHandle.y + sheetHandle.height / 2);
    await page.mouse.down();
    await page.mouse.move(sheetHandle.x + sheetHandle.width / 2, sheetHandle.y + sheetHandle.height / 2 + editFit.h - 24, { steps: 6 });
    await page.mouse.up();
    assert.equal(await page.inputValue('.kg-edit-form [name="name"]'), 'Unsaved name');
    await page.locator('.kg-sheet-resizer').press('Home');
    await page.mouse.move(sheetHandle.x + sheetHandle.width / 2, sheetHandle.y + sheetHandle.height / 2);
    await page.mouse.down();
    await page.mouse.move(sheetHandle.x + sheetHandle.width / 2, sheetHandle.y + sheetHandle.height / 2 + 110, { steps: 6 });
    await page.mouse.up();
    const hPulled = (await page.locator('.kg-details').boundingBox()).height;
    assert.ok(hPulled < editFit.h - 40, `Pulling sheet handle down should shrink panel: ${editFit.h} -> ${hPulled}`);
  }
  await page.locator('.kg-edit-form .kg-ghost-btn').last().click();

  if (process.env.READER_TEST_SCREENSHOT) await page.screenshot({ path: process.env.READER_TEST_SCREENSHOT });
  await page.click('.kg-mode');
  assert.ok(await page.locator('.kg-node').count() === 2);
  await page.click('.kg-isolated');
  assert.equal(await page.locator('.kg-node').count(), 0);
  await page.keyboard.press('Escape');
  await page.reload();
  await page.waitForFunction(() => window.__pdfReaderBridge?.itemsReady);
  await openMap();
  await page.waitForSelector('.kg-node[data-stage="2"]');
  assert.equal(await page.locator('.kg-connection').count(), 1);
  // In left-sidebar docked mode, jumping navigates the PDF while keeping the sidebar open.
  await page.click('.kg-jump');
  assert.equal(await page.isVisible('#knowledge-map'), true);
  // Expanding to modal mode closes on jump so the PDF is unobstructed.
  await page.click('.kg-dock-toggle');
  assert.equal(await page.locator('#knowledge-map.kg-docked').count(), 0);
  const wideHandle = page.locator('.kg-sheet-resizer');
  assert.ok(await wideHandle.isVisible());
  const wideHeight = (await page.locator('.kg-details').boundingBox()).height;
  await wideHandle.press('ArrowDown');
  assert.ok((await page.locator('.kg-details').boundingBox()).height < wideHeight - 30);
  await wideHandle.press('Home');
  await page.click('.kg-jump');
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
  await page.click('.kg-save');
  await page.locator('.kg-details h2').filter({ hasText: 'Gradient descent' }).waitFor();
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
  await page.click('.kg-lookup');
  await page.click('.kg-pin');
  await page.unroute('**/api/book-index', initialRegion);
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
  await page.click('.kg-lookup');
  await page.click('.kg-evidence-review .kg-update-region');
  await page.waitForSelector('.kg-source');
  await page.click('.kg-lookup');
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
    await page.click('#btn-more');
    await page.click('#mi-lang');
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
    assert "A partial answer completed" in text and "Background from another book" in text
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
    await page.locator('.kg-details h2').filter({ hasText: new RegExp('^' + term + '$') }).waitFor();
    if (term !== '学习率') await initialize();
  }
  async function connect(source, target, relation) {
    await page.locator('.kg-node').filter({ hasText: new RegExp('^' + source + '$') }).click();
    await page.selectOption('.kg-form [name=target]', { label: target });
    await page.selectOption('.kg-form [name=relation]', relation);
    const saved = page.waitForResponse(r => r.url().endsWith('/api/knowledge'));
    await page.click('.kg-link');
    await saved;
    await page.waitForSelector('.kg-body:not([inert])');
  }
  await connect('导数', '梯度', 'requires');
  await connect('梯度', '梯度下降', 'requires');
  await connect('梯度', '学习率', 'related');
  await page.click('.kg-focus');
  assert.equal(await page.locator('.kg-neighbor').count(), 3);
  assert.match(await page.locator('.kg-neighbor').filter({ hasText: '导数' }).innerText(), /先修/);
  assert.match(await page.locator('.kg-neighbor').filter({ hasText: '梯度下降' }).innerText(), /后续/);
  if (process.env.READER_FOCUS_SCREENSHOT) await page.screenshot({ path: process.env.READER_FOCUS_SCREENSHOT });
  await page.click('.kg-focus');
  await initialize();
  await page.waitForSelector('.kg-hit');
  assert.equal(await page.locator('.kg-hit').count(), 2);
  if (process.env.READER_INDEX_SCREENSHOT) await page.screenshot({ path: process.env.READER_INDEX_SCREENSHOT });
  await page.click('.kg-ai summary');
  // Pause after a committed model batch, then resume without paying for it twice.
  const batches = [];
  let finalPhase = '';
  let releaseGraph;
  const firstGraph = new Promise(resolve => { releaseGraph = resolve; });
  await page.route('**/api/ai/graph', async route => {
    const response = await route.fetch();
    const body = await response.json();
    finalPhase = body.phase;
    if (body.step !== undefined) batches.push(body.step);
    if (batches.length === 1) releaseGraph(() => route.fulfill({ response }));
    else await route.fulfill({ response });
  });
  await page.click('.kg-generate');
  const release = await Promise.race([firstGraph, new Promise((_, reject) =>
    setTimeout(() => reject(new Error('No AI graph batch')), 8000).unref())]);
  await page.click('.kg-ai-pause');
  await release();
  await page.waitForSelector('.kg-progress');
  await page.click('.kg-generate');
  await page.waitForSelector('.kg-accept-graph');
  assert.deepEqual(batches, [1, 2, 3]);
  assert.equal(finalPhase, 'done');
  if (process.env.READER_GRAPH_SCREENSHOT) await page.screenshot({ path: process.env.READER_GRAPH_SCREENSHOT });
  assert.equal(await page.locator('.kg-ai label').count(), 2);
  await page.locator('.kg-ai label input').first().uncheck();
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
  await page.click('.kg-ai summary');
  await page.click('.kg-host-copy');
  await page.keyboard.press('Escape');
  await page.waitForSelector('.kg-host-copy:enabled');
  assert.equal(await page.evaluate(() => window.copied.length), 0);
  await page.click('.kg-host-copy');
  await page.click('.kg-graph-ok');
  await page.waitForSelector('.kg-progress');
  const graphToken = await page.evaluate(() => window.copied.at(-1).match(/kg_[a-f0-9]{64}/)[0]);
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
  await page.click('.kg-ai summary');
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
  await page.waitForFunction(() => window.__pdfReaderM1.state.doc?.name === 'drop.pdf' && window.__pdfReaderBridge.itemsReady);
  assert.deepEqual(await page.evaluate(() => window.uploadAttempts), [0, 0, 2097152, 2097152, 4194304, 4194304]);
  assert.ok(readFileSync(join(notes, 'Imported PDFs', 'drop.pdf')).equals(readFileSync(dropped)));
  assert.deepEqual(errors, []);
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
