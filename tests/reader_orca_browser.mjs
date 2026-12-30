// Standalone Chromium + PDF.js + real gateway. Only the Orca executable is synthetic.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { chatBrand } from '../sidecars/reader/modules/reader-chat.js';

// A substring, requested model or host must not brand an unknown Orca agent.
for (const [agent, model] of [['opencode', 'gpt'], ['zcode', 'other'], ['custom-codex-agent', 'other']]) {
  assert.equal(chatBrand({ agent, model }, { hostAgent: 'claude' }).id, 'generic');
}
assert.equal(chatBrand({ agent: 'antigravity', model: 'claude' }).id, 'antigravity');

const { chromium } = createRequire(import.meta.url)('playwright');
const root = realpathSync(mkdtempSync(join(tmpdir(), 'reader-orca-')));
const workspace = join(root, 'Synthetic workspace');
const cli = join(workspace, 'fixture.mjs');
const transcript = join(workspace, 'calls.jsonl');
const calls = command => readFileSync(transcript, 'utf8').split('\n').filter(Boolean)
  .map(line => JSON.parse(line)).filter(call => !command || call.command === command);
const pdf = join(root, 'Private-title-canary - Shore and offshore observations.pdf');
const other = join(root, 'Second book.pdf');
const env = {
  HOME: root, PATH: dirname(process.execPath) + ':' + process.env.PATH,
  PDF_READER_PYTHON: process.env.PDF_READER_PYTHON || 'python3',
  PDF_READER_NOTES_DIR: join(root, 'notes'), PDF_READER_RUN_DIR: join(root, 'run'),
  PDF_READER_HOST: 'standalone', PDF_READER_AI_PROVIDER: 'disabled',
  PDF_READER_ORCA_BIN: cli, PDF_READER_ORCA_WORKTREE: workspace, ORCA_CLI_COMMAND: cli,
  PDF_READER_ORCA_ISOLATED_AGENTS: 'codex,dsh,antigravity',
};
let gateway, browser;
try {
  mkdirSync(workspace);
  writeFileSync(transcript, '');
  const stub = readFileSync(new URL('./fixtures/reader-orca-cli.mjs', import.meta.url), 'utf8');
  const interpreter = /\s/.test(process.execPath) ? '/usr/bin/env node' : process.execPath;
  writeFileSync(cli, '#!' + interpreter + '\n' + stub, { mode: 0o700 });
  execFileSync(env.PDF_READER_PYTHON, ['-c', `
import pymupdf, sys
for name, heading in zip(sys.argv[1:], ['EXCERPT-CANARY', 'Second book']):
    book = pymupdf.open()
    page = book.new_page()
    page.insert_text((60, 90), heading, fontsize=20)
    page.insert_text((60, 140), 'PAGE-ONLY-CANARY')
    page.add_text_annot((100, 174), 'PRIVATE-ANNOTATION')
    book.new_page().insert_text((60, 100), 'OTHER-PAGE-CANARY')
    book.set_toc([[1, 'Observations', 1]])
    book.save(name)
`, pdf, other], { env });
  const before = readFileSync(pdf);
  gateway = spawn(process.execPath, ['sidecars/reader/main.mjs', '--standalone'], {
    env, stdio: ['ignore', 'pipe', 'pipe'],
  });
  let logs = '';
  for (const stream of [gateway.stdout, gateway.stderr]) stream.on('data', chunk => { logs += chunk; });
  const [chunk] = await once(gateway.stdout, 'data', { signal: AbortSignal.timeout(15_000) });
  const origin = String(chunk).match(/http:\/\/127\.0\.0\.1:\d+/)[0];
  const url = origin + '/?file=' + encodeURIComponent(pdf);
  browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1180, height: 780 }, locale: 'en-US', reducedMotion: 'reduce' });
  page.setDefaultTimeout(15_000);
  const requests = [], unexpected = [], errors = [];
  const ops = op => requests.filter(body => body.op === op);
  const endpoint = origin + '/api/reader-orca';
  const responseFor = op => page.waitForResponse(r => r.url() === endpoint && r.request().postDataJSON().op === op);
  let orcaLoads = 0;
  page.on('pageerror', err => errors.push(err.message));
  page.on('console', msg => { logs += msg.text(); });
  await page.route('**/*', route => {
    const target = new URL(route.request().url());
    if (target.origin === origin) return route.continue();
    unexpected.push(target.protocol);
    return route.abort();
  });
  page.on('request', request => {
    const path = new URL(request.url()).pathname;
    if (request.url() === endpoint) requests.push(request.postDataJSON());
    if (path === '/modules/reader-orca.js') orcaLoads++;
    if (/^\/api\/(?:reader-chat|ai\/annotate|annot\/(upsert|delete)|tray\/(?!list)|notes\/my\/(write|confirm)|export|graph\/run)/.test(path)) {
      unexpected.push(path);
    }
  });
  const ready = () => page.waitForFunction(() => window.__pdfReaderBridge?.itemsReady, null, { timeout: 30_000 });
  const chat = id => page.locator('#reader-chat' + (id ? '-' + id : ''));
  const question = chat('question');
  const agent = chat('agent'), model = chat('model'), effort = chat('effort');
  const official = '["deepseek-official","deepseek-flash"]';
  const account = '["deepseek-account","deepseek-flash"]';
  const plain = 'gemini-pro-orchestrator-neon';
  const lightsOff = async () => {
    assert.equal(await page.locator('.reader-chat-light:is(:not([hidden]), .breathing)').count(), 0);
  };
  await page.goto(url);
  await ready();
  assert.equal(orcaLoads, 0);
  assert.equal(calls().length, 0);
  const watchCopies = () => page.evaluate(() => {
    window.copies = 0;
    window.__pdfReaderBridge.copyText = async () => { window.copies++; return false; };
  });
  await watchCopies();
  const doc = await page.evaluate(async path => {
    const result = await window.sidecar.fetch('/api/open', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ path }),
    });
    if (!(await result.json()).ok) throw new Error('Could not register the second fixture');
    return window.__pdfReaderBridge.doc;
  }, other);
  const stored = () => page.evaluate(async doc => {
    const response = await window.sidecar.fetch('/api/doc', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ doc }),
    });
    const { ok, items, mdPath } = await response.json();
    return { ok, items, mdPath };
  }, doc.id);
  assert.deepEqual(await stored(), { ok: true, items: [], mdPath: '' });

  // A real text-layer selection. No discovery until the user chooses Orca.
  async function selectPassage() {
    await page.locator('.page[data-page-number="1"] .textLayer').getByText('EXCERPT-CANARY', { exact: true })
      .evaluate(el => {
        const range = document.createRange();
        range.selectNodeContents(el);
        getSelection().removeAllRanges();
        getSelection().addRange(range);
      });
    await page.locator('#sel-chat').click();
    await chat().waitFor();
    assert.match(await chat('quote').textContent(), /EXCERPT-CANARY/);
  }
  await selectPassage();
  assert.equal(requests.length, 0);
  assert.equal(calls().length, 0);
  await chat('channel').press('Enter');
  await chat('channel-popover').waitFor();
  assert.equal(requests.length, 0, 'only choosing Orca may discover installed agents');
  await page.keyboard.press('Escape');
  assert.ok(await chat('channel').evaluate(el => document.activeElement === el));
  assert.ok(await chat().isVisible());

  async function chooseAgent(id, first = false) {
    const discoveries = ops('agents').length;
    await chat('channel').click();
    await chat('channel-popover').waitFor();
    if (first) {
      assert.equal(ops('agents').length, discoveries);
      assert.ok(!await agent.isVisible() || await agent.isDisabled());
      await chat('orca').click();
    } else if (!await agent.isVisible() && await chat('orca').isVisible()) {
      await chat('orca').click();
    }
    // An already confirmed target can reopen with its catalog preselected.
    if (await agent.inputValue() !== id) await agent.selectOption(id);
  }
  async function readableTarget() {
    const text = await chat().evaluate(el => [el.innerText, ...Array.from(el.querySelectorAll('[title]'))
      .filter(node => node.getClientRects().length).map(node => node.title)].join('\n'));
    assert.doesNotMatch(text, /deepseek-(?:official|account|flash)/i, 'opaque IDs belong only in option values');
  }
  async function applyTarget(first = false) {
    await readableTarget();
    await lightsOff();
    if (first) {
      // A locator click can scroll an off-screen footer into view. Use the
      // unassisted hit target, after the picker has finished positioning.
      const { x, y, hit } = await chat('apply').evaluate(async button => {
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        const r = button.getBoundingClientRect();
        const x = r.left + r.width / 2, y = r.top + r.height / 2;
        return { x, y, hit: !button.disabled && button.contains(document.elementFromPoint(x, y)) };
      });
      assert.ok(hit, `Use this model must be directly clickable at (${x}, ${y})`);
      await page.mouse.click(x, y);
    } else await chat('apply').click();
    await chat('channel-popover').waitFor({ state: 'hidden' });
    assert.ok(await chat('channel').isVisible());
    assert.ok(await question.evaluate(el => document.activeElement === el));
    await readableTarget();
    await lightsOff();
  }
  await page.setViewportSize({ width: 320, height: 330 });
  await chooseAgent('dsh', true);
  assert.match(await chat('channel-popover').innerText(), /Test reader/);
  assert.ok(await agent.locator('option[value="claude-agent-teams"]').isDisabled());
  await model.selectOption(official);
  const options = await model.evaluate(el => Object.fromEntries([...el.options].map(o => [o.value, o.label])));
  assert.match(options[official], /API/);
  assert.match(options[account], /Account/);
  await effort.selectOption('off');
  await applyTarget(true);
  assert.match(await chat().innerText(), /API/);
  await page.setViewportSize({ width: 1180, height: 780 });
  assert.ok(calls('installed').length && calls('models').some(c => c.agent === 'dsh'), 'fixture discovery required');
  assert.ok(calls('models').every(c => c.agent && c.agent !== 'claude-agent-teams'));
  assert.equal(orcaLoads, 1);

  const checkTurnCount = n => {
    assert.equal(ops('issue').length, n);
    assert.equal(ops('prepare').length, n);
    assert.equal(ops('commit').length, n);
    assert.equal(calls('launch').length, n);
    assert.equal(calls('send').length, n);
  };
  async function answered(n, send, expected, selectedModel, level) {
    checkTurnCount(n - 1);
    await Promise.all([
      responseFor('ack'),
      page.locator('.reader-chat-answer').filter({ hasText: 'SYNTHETIC-ANSWER-' + n }).waitFor(),
      send(),
    ]);
    checkTurnCount(n);
    await lightsOff();
    const prepared = ops('prepare').at(-1), committed = ops('commit').at(-1);
    const issued = ops('issue').at(-1);
    assert.deepEqual(Object.keys(issued).sort(), ['doc', 'fp', 'op', 'proof', 'thread', 'turn']);
    assert.equal(issued.turn, prepared.turn);
    assert.match(prepared.ticket, /^[a-f0-9]{32}$/);
    assert.ok(!('ticket' in committed));
    assert.ok(!('question' in prepared) && !('excerpt' in prepared));
    assert.equal(prepared.doc, doc.id);
    assert.equal(prepared.fp, doc.fp);
    assert.ok(['turn', 'proof', 'thread', 'doc', 'fp'].every(key => prepared[key] && prepared[key] === committed[key]));
    const launch = calls('launch').at(-1), sent = calls('send').at(-1);
    assert.equal(launch.sessionId, sent.sessionId);
    assert.equal(launch.model, selectedModel);
    assert.equal(launch.effort, level);
    assert.equal(launch.agent, selectedModel === plain ? 'antigravity' : 'dsh');
    const { marker, ...payload } = JSON.parse(sent.text.split('\n').at(-1));
    assert.match(marker, /^[0-9a-f]{32}$/);
    assert.deepEqual(payload, { question: committed.question, excerpt: committed.excerpt });
    // PDF.js can insert line breaks between separate text runs.
    if (payload.excerpt) payload.excerpt.text = payload.excerpt.text.replace(/\s+/g, ' ');
    assert.deepEqual(payload, expected);
    assert.ok(!/Private-title-canary|PRIVATE-ANNOTATION|OTHER-PAGE-CANARY|SYNTHETIC-ANSWER-|rc_[0-9a-f]{64}/.test(sent.text));
    assert.ok(!sent.text.includes(root));
    assert.equal(await page.locator('#handoff-review').isVisible(), false);
  }

  await chat('explain').click();
  const draft = await question.inputValue();
  assert.ok(draft.trim());
  checkTurnCount(0);
  assert.ok(await chat('explain').isHidden());
  await question.fill('');
  await chat('explain').waitFor();
  await question.fill('FIRST-QUESTION-CANARY');
  const translate = chat('translate');
  if (await translate.isVisible() && await translate.isEnabled()) await translate.click();
  assert.equal(await question.inputValue(), 'FIRST-QUESTION-CANARY', 'quick actions preserve a draft');
  await question.dispatchEvent('keydown', { key: 'Enter', isComposing: true });
  await question.dispatchEvent('keydown', { key: 'Enter', repeat: true });
  await question.press('Shift+Enter');
  assert.ok((await question.inputValue()).includes('\n'));
  checkTurnCount(0);
  await question.fill('FIRST-QUESTION-CANARY');
  await answered(1, () => question.press('Enter'), {
    question: 'FIRST-QUESTION-CANARY',
    excerpt: { page: 1, lastPage: null, selected: true, text: 'EXCERPT-CANARY', truncated: false },
  }, official, 'off');

  const modifier = process.platform === 'darwin' ? 'Meta' : 'Control';
  const undo = modifier + '+z', redo = modifier + '+Shift+z';
  async function deleteQuote(keep, keys) {
    const quoted = await question.inputValue();
    assert.ok(quoted.startsWith(keep) && quoted.includes('SYNTHETIC-ANSWER-'));
    await question.evaluate((el, from) => {
      el.focus();
      el.setSelectionRange(from, el.value.length);
    }, keep.length);
    await question.press('Backspace');
    assert.equal(await question.inputValue(), keep);
    for (const key of keys) {
      await question.press(key);
      assert.equal(await question.inputValue(), key === undo ? quoted : keep);
    }
  }

  // The same model name on another DSH account must not inherit context,
  // even when native undo has just restored the entire inserted block.
  await question.fill('QUESTION-ONLY-CANARY');
  await chat('reference').click();
  assert.match(await question.inputValue(), /QUESTION-ONLY-CANARY/);
  assert.match(await question.inputValue(), /SYNTHETIC-ANSWER-1/);
  await deleteQuote('QUESTION-ONLY-CANARY', [undo]);
  checkTurnCount(1);
  await chooseAgent('dsh');
  await model.selectOption(account);
  await effort.selectOption('off');
  await applyTarget();
  assert.match(await chat().innerText(), /Account/);
  assert.equal((await question.inputValue()).trim(), 'QUESTION-ONLY-CANARY');
  assert.equal(await page.locator('.reader-chat-answer').count(), 0);
  assert.equal(await chat('reference').count(), 0);
  await answered(2, () => chat('send').click(), { question: 'QUESTION-ONLY-CANARY', excerpt: null }, account, 'off');
  assert.ok(!/FIRST-QUESTION-CANARY|EXCERPT-CANARY|PAGE-ONLY-CANARY/.test(calls('send')[1].text));

  // A quote without any hand-written text must leave an empty composer
  // when switching agents, so the new page shortcut is safe to use.
  await chat('reference').click();
  assert.match(await question.inputValue(), /SYNTHETIC-ANSWER-2/);
  // Losing the ticket response must leave a quote-only draft with its original account.
  const quoteOnly = await question.inputValue();
  await page.evaluate(() => {
    const send = window.sidecar.fetch;
    window.sidecar.fetch = async function(path, init) {
      if (path !== '/api/reader-orca' || JSON.parse(init.body).op !== 'issue') return send.call(this, path, init);
      window.sidecar.fetch = send;
      throw new Error('Lost ticket response');
    };
  });
  await chat('send').click();
  await chat('status').filter({ hasText: /Question not sent/ }).waitFor();
  assert.equal(await question.inputValue(), quoteOnly);
  assert.equal(await page.locator('.reader-chat-answer').count(), 1);
  assert.match(await chat().innerText(), /Account/);
  checkTurnCount(2);
  await page.setViewportSize({ width: 390, height: 760 });
  await chooseAgent('antigravity');
  await model.selectOption('gemini-4-neon');
  await effort.selectOption('xhigh');
  await model.selectOption(plain);
  assert.ok(!await effort.isVisible() || await effort.isDisabled(), 'no inherited effort');
  async function contained(locator) {
    const fits = await locator.evaluate(el => {
      const rect = el.getBoundingClientRect();
      return rect.left >= 0 && rect.right <= innerWidth && rect.top >= 0 && rect.bottom <= innerHeight
        && el.scrollWidth <= el.clientWidth;
    });
    assert.ok(fits, 'chat and destination controls must fit the narrow viewport');
  }
  await contained(chat('channel-popover'));
  await applyTarget();
  assert.equal((await question.inputValue()).trim(), '');
  await chat('summarize').click();
  await chat('quote').filter({ hasText: 'PAGE-ONLY-CANARY' }).waitFor();
  const summary = (await question.inputValue()).trim();
  assert.ok(summary);
  await contained(chat());
  await answered(3, () => chat('send').click(), {
    question: summary,
    excerpt: { page: 1, lastPage: null, selected: false, text: 'EXCERPT-CANARY PAGE-ONLY-CANARY', truncated: false },
  }, plain, null);
  assert.equal(new Set(ops('prepare').map(r => r.thread)).size, 3);
  assert.equal(new Set(calls('launch').map(c => c.sessionId)).size, 3);
  await page.setViewportSize({ width: 1180, height: 780 });

  // Delay only delivery of a real gateway response. Both cancellation and
  // book switching must take effect even if this request later succeeds.
  async function hold(status, text, extendReply = false) {
    await page.evaluate(({ status, extendReply }) => {
      const original = window.sidecar.fetch;
      window.sidecar.fetch = async function(path, init) {
        const response = await original.call(this, path, init);
        if (path !== '/api/reader-orca') return response;
        const data = await response.clone().json();
        if (data.status === status) {
          window.sidecar.fetch = original;
          await new Promise(resolve => { window.releaseTurn = resolve; });
          // Only the length of this synthetic answer changes. Exercise the
          // normal Markdown renderer, positioning and acknowledgement path.
          if (extendReply) return Response.json({ ...data, answer: data.answer + '\n\nMore explanation.'.repeat(40) });
        }
        return response;
      };
    }, { status, extendReply });
    if (text !== undefined) await question.fill(text);
    await chat('send').click();
    await page.waitForFunction(() => typeof window.releaseTurn === 'function');
  }
  const release = () => page.evaluate(async () => {
    window.releaseTurn();
    delete window.releaseTurn;
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
  async function checkWaiting(icon, rhythm, target) {
    await readableTarget();
    assert.match(await chat('status').innerText(), target);
    const mark = await chat('light').locator('svg.ab-svg-' + icon).elementHandle();
    async function motion(collapsed, reduced) {
      const state = await page.locator('.reader-chat-light').evaluateAll(lights => ({
        visible: lights.filter(el => el.getClientRects().length).map(el => el.dataset.agent),
        active: lights.filter(el => el.classList.contains('breathing')).map(el => !!el.closest('#reader-chat-open')),
        runs: lights.flatMap(el => el.getAnimations({ subtree: true }).map(a => a.animationName)),
      }));
      assert.deepEqual(state, { visible: [icon], active: [collapsed], runs: reduced ? [] : [rhythm] });
    }
    await motion(false, true);
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await motion(false, false);
    await chat('collapse').click();
    await motion(true, false);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await motion(true, true);
    await chat('open').click();
    await page.evaluate(() => {
      const reader = window.__pdfReaderM1;
      reader.onLangChanged(reader.state.lang);
    });
    await motion(false, true);
    assert.ok(await mark.evaluate(el => el.isConnected), 'reopening and refreshing must reuse the SVG');
    assert.ok(await chat('stop').evaluate(el => {
      const r = el.getBoundingClientRect();
      return !el.disabled && el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
    }), 'Stop must be immediately reachable');
  }
  await hold('ready', 'STOP-CANARY');
  await checkWaiting('antigravity', 'ab-ag-levitate', /Waiting for Orca.*Antigravity.*Orchestrator/);
  await Promise.all([responseFor('cancel'), chat('stop').click()]);
  await lightsOff();
  await release();
  assert.equal(await question.inputValue(), 'STOP-CANARY');
  assert.ok(await question.isEditable());
  assert.equal(await page.locator('.reader-chat-answer').filter({ hasText: 'SYNTHETIC-ANSWER-4' }).count(), 0);
  checkTurnCount(4);

  await chooseAgent('codex');
  await model.selectOption('fixture-astra');
  await effort.selectOption('high');
  await applyTarget();
  await hold('prepared', 'SWITCH-CANARY');
  await checkWaiting('openai', 'ab-openai-spin-breathe', /Preparing a new Orca chat.*Codex.*Fixture Astra/);
  await page.locator('#btn-library').click();
  await Promise.all([
    responseFor('cancel'),
    page.waitForFunction(() => window.__pdfReaderBridge.doc?.name === 'Second book.pdf'),
    page.locator('#library-list').getByRole('menuitem', { name: /Second book/ }).click(),
  ]);
  await release();
  await lightsOff();
  assert.equal(await question.inputValue(), '');
  assert.equal(await chat('log').textContent(), '');
  assert.equal(ops('commit').length, 4, 'a late preparation cannot commit after switching books');
  assert.equal(calls('send').length, 4);
  assert.equal(await page.evaluate(() => window.copies), 0);
  assert.deepEqual(await stored(), { ok: true, items: [], mdPath: '' });
  assert.equal(existsSync(join(env.PDF_READER_NOTES_DIR, '.pdfnotes', 'drafts', doc.id + '.md')), false);
  assert.ok(before.equals(readFileSync(pdf)));

  // Fresh first choice at phone width. A short follow-up quoting the last
  // answer used to leave the reply just below the bottom of the scroll area.
  await page.setViewportSize({ width: 390, height: 700 });
  await page.goto(url);
  await ready();
  await watchCopies();
  await selectPassage();
  await chat('explain').press('Enter');
  const explanation = await question.inputValue();
  assert.ok(explanation.trim());
  assert.equal(calls('send').length, 4);
  await chooseAgent('dsh', true);
  await model.selectOption(official);
  await effort.selectOption('off');
  await applyTarget(true);
  assert.equal(await question.inputValue(), explanation);
  assert.equal(calls('send').length, 4);
  const pdfPosition = () => page.locator('#viewer-container').evaluate(el =>
    [window.__pdfReaderBridge.page, el.scrollLeft, el.scrollTop]);
  const start = await pdfPosition();
  async function visibleAnswer(number, long = false) {
    // Never click, focus, or scroll the answer into view. Read the rendered
    // first line after the composer has resized and focus has been restored.
    const measured = await page.evaluate(async () => {
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const pane = document.getElementById('reader-chat');
      const scroll = document.getElementById('reader-chat-scroll');
      const answer = [...scroll.querySelectorAll('.reader-chat-answer')].at(-1);
      const walker = document.createTreeWalker(answer, NodeFilter.SHOW_TEXT);
      let node;
      do { node = walker.nextNode(); } while (node && !node.textContent.trim());
      const range = document.createRange();
      range.selectNodeContents(node);
      const line = range.getClientRects()[0];
      const viewport = window.visualViewport;
      const clip = {
        top: viewport.offsetTop, bottom: viewport.offsetTop + viewport.height,
        left: viewport.offsetLeft, right: viewport.offsetLeft + viewport.width,
      };
      for (const box of [scroll, pane]) {
        const r = box.getBoundingClientRect();
        clip.top = Math.max(clip.top, r.top + box.clientTop);
        clip.bottom = Math.min(clip.bottom, r.top + box.clientTop + box.clientHeight);
        clip.left = Math.max(clip.left, r.left + box.clientLeft);
        clip.right = Math.min(clip.right, r.left + box.clientLeft + box.clientWidth);
      }
      return {
        first: node.textContent.trim(), line: line.toJSON(), clip,
        hit: answer.contains(document.elementFromPoint(line.x + line.width / 2, line.y + line.height / 2)),
        overflow: answer.getBoundingClientRect().height > scroll.clientHeight,
      };
    });
    assert.equal(measured.first, 'SYNTHETIC-ANSWER-' + number);
    const { line, clip } = measured;
    assert.ok(line.height > 0 && line.width > 0 && line.top >= clip.top && line.bottom <= clip.bottom
      && line.left >= clip.left && line.right <= clip.right && measured.hit, JSON.stringify(measured));
    assert.equal(measured.overflow, long, 'long answers must exceed the visible transcript');
    assert.deepEqual(await pdfPosition(), start, 'revealing a reply must not move the PDF');
    assert.equal(calls('send').length, number);
  }
  await Promise.all([responseFor('ack'), question.press('Enter')]);
  await visibleAnswer(5);
  await question.fill('How was the result calculated?');
  await chat('reference').click();
  const quoted = await question.inputValue();
  assert.match(quoted, /How was the result calculated\?/);
  assert.match(quoted, /SYNTHETIC-ANSWER-5/);
  assert.equal(calls('send').length, 5);
  await Promise.all([responseFor('ack'), chat('send').click()]);
  await visibleAnswer(6);
  assert.equal(ops('commit').at(-1).question, quoted.trim());
  assert.equal(ops('commit').at(-1).excerpt, null);

  async function switchAfterDeletion(keep, nextModel, keys, sends) {
    await question.fill(keep);
    await chat('reference').click();
    await deleteQuote(keep, keys);
    await chooseAgent('dsh');
    await model.selectOption(nextModel);
    await effort.selectOption('off');
    await applyTarget();
    assert.equal(await question.inputValue(), keep);
    for (const key of [undo, redo]) {
      await question.press(key);
      assert.equal(await question.inputValue(), keep, 'native history must not cross DSH accounts');
    }
    assert.equal(calls('send').length, sends);
  }
  await switchAfterDeletion('Give more details', account, [], 6);
  for (const unread of [false, true]) {
    // Send the actual switched draft without refilling or sanitizing it.
    await hold('ready', unread ? 'Reply while collapsed' : undefined, true);
    if (!unread) {
      assert.equal(ops('commit').at(-1).question, 'Give more details');
      assert.equal(calls('launch').at(-1).model, account);
      const payload = JSON.parse(calls('send').at(-1).text.split('\n').at(-1));
      assert.equal(payload.question, 'Give more details');
      assert.equal(payload.excerpt, null);
      await checkWaiting('deepseek', 'ab-deepseek-bob', /Waiting for Orca.*DeepSeek Harness.*Account.*DeepSeek Flash/);
    }
    if (unread) await chat('collapse').click();
    await Promise.all([responseFor('ack'), release()]);
    await lightsOff();
    if (unread) {
      assert.ok(await chat().isHidden());
      await chat('open').click();
    }
    await visibleAnswer(unread ? 8 : 7, true);
  }
  await switchAfterDeletion('Keep this draft', official, [undo, redo, undo], 8);
  assert.equal(await page.evaluate(() => window.copies), 0);
  assert.deepEqual(await stored(), { ok: true, items: [], mdPath: '' });
  assert.ok(before.equals(readFileSync(pdf)));

  // Simulate a previous gateway which supports only the reviewed MCP path.
  await page.setViewportSize({ width: 1180, height: 780 });
  const count = requests.length;
  orcaLoads = 0;
  await page.route('**/api/health', async route => {
    const response = await route.fetch();
    const info = await response.json();
    delete info.reader_orca;
    await route.fulfill({ response, json: info });
  });
  await page.goto(url);
  await ready();
  await chat('open').click();
  await question.fill('Review without copying');
  await chat('send').click();
  await page.locator('#handoff-review[open]').waitFor();
  await page.locator('#handoff-cancel').click();
  assert.equal(requests.length, count);
  assert.equal(orcaLoads, 0);
  assert.deepEqual(unexpected, []);
  assert.deepEqual(errors, []);
  const privateValues = ['EXCERPT-CANARY', 'PAGE-ONLY-CANARY', 'SYNTHETIC-ANSWER-', 'orca_session_id:',
    ...ops('commit').map(r => r.question), ...ops('prepare').flatMap(r => [r.proof, r.ticket])];
  assert.ok(privateValues.every(value => !logs.includes(value)), 'gateway or browser logged private turn data');
  console.log('Orca fixture: model selection, scoped answers, cancellation, book isolation and legacy fallback passed.');
} finally {
  await browser?.close();
  if (gateway?.exitCode === null) {
    const exit = once(gateway, 'exit');
    gateway.kill();
    await exit;
  }
  rmSync(root, { recursive: true, force: true });
}
