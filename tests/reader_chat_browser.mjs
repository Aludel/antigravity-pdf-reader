// A real PDF.js viewer, reader gateway, SQLite and MCP stdio client/server.
// Only host message delivery and the human/Agent's answer are scripted.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';

const { chromium } = createRequire(import.meta.url)('playwright');
const rhythms = {
  claude: ['ab-claude-breathe', 2600], antigravity: ['ab-ag-levitate', 2200],
  gemini: ['ab-gemini-breathe', 2200], openai: ['ab-openai-spin-breathe', 5400],
  deepseek: ['ab-deepseek-bob', 2300], generic: ['ab-generic-breathe', 2200],
};
async function checkLight(page, icon, { collapsed = false, reduced = false } = {}) {
  const lamps = await page.locator('.reader-chat-light').evaluateAll(lights => lights.map(el => ({
    visible: Boolean(el.getClientRects().length),
    active: el.classList.contains('breathing'),
    collapsed: Boolean(el.closest('#reader-chat-open')),
    wrapper: getComputedStyle(el).animationName,
    runs: el.getAnimations({ subtree: true }).map(a =>
      [a.animationName, Math.round(a.effect.getTiming().duration), a.playState]),
    icon: el.querySelector('svg') ? el.dataset.agent : el.textContent,
  })));
  assert.equal(lamps.length, 2);
  for (const lamp of lamps) {
    const visible = Boolean(icon) && lamp.collapsed === collapsed;
    assert.equal(lamp.visible, visible);
    assert.equal(lamp.active, visible);
    assert.equal(lamp.wrapper, 'none');
    if (icon) assert.equal(lamp.icon, icon === 'generic' ? '…' : icon);
    assert.deepEqual(lamp.runs, visible && !reduced ? [[...rhythms[icon], 'running']] : []);
  }
  if (collapsed) {
    const surface = await page.locator('#reader-chat-open').evaluate(button => {
      const css = getComputedStyle(button);
      const r = button.getBoundingClientRect();
      return {
        background: css.backgroundColor, image: css.backgroundImage, border: css.borderColor,
        shadow: css.boxShadow, transition: css.transitionDuration,
        hit: r.width >= 34 && r.height >= 34 && button.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)),
      };
    });
    const clear = 'rgba(0, 0, 0, 0)';
    assert.deepEqual(surface, { background: clear, image: 'none', border: clear, shadow: 'none', transition: '0s', hit: true });
  }
}

// Standalone Chromium reports the preloaded theme colors in sRGB.
function contrast(ink, surface) {
  const luminance = color => {
    assert.match(color, /^rgb\(/, 'expected an opaque glyph or surface');
    const [r, g, b] = color.match(/\d+/g).map(n => Number(n) / 255)
      .map(c => c <= .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4);
    return .2126 * r + .7152 * g + .0722 * b + .05;
  };
  const a = luminance(ink), b = luminance(surface);
  return Math.max(a, b) / Math.min(a, b);
}

async function checkGutterInk(page, icon) {
  const launcher = page.locator('#reader-chat-open');
  await launcher.hover();
  await checkLight(page, icon, { collapsed: true, reduced: true });
  const result = await launcher.evaluate(button => {
    const light = button.querySelector('.reader-chat-light');
    const mark = light.firstElementChild;
    const css = getComputedStyle(mark), svg = mark instanceof SVGElement;
    const r = button.getBoundingClientRect();
    return {
      inGutter: r.top >= document.getElementById('viewer-container').getBoundingClientRect().bottom
        && r.right <= document.getElementById('drawer').getBoundingClientRect().left,
      clear: [light, mark].every(el => {
        const s = getComputedStyle(el);
        return s.backgroundColor === 'rgba(0, 0, 0, 0)' && s.backgroundImage === 'none'
          && s.boxShadow === 'none' && s.textShadow === 'none' && s.filter === 'none';
      }),
      ink: svg ? css.fill : css.color,
      gutter: getComputedStyle(button.closest('#stage')).backgroundColor,
      edge: svg ? css.stroke : css.webkitTextStrokeColor,
      edgeWidth: parseFloat(svg ? css.strokeWidth : css.webkitTextStrokeWidth),
    };
  });
  assert.ok(result.inGutter && result.clear, icon + ' must be transparent in the reserved gutter');
  assert.ok(contrast(result.ink, result.gutter) >= 3, icon + ' needs contrast against the gutter');
  assert.ok(contrast(result.ink, result.edge) >= 3 && result.edgeWidth > 0 && result.edgeWidth <= 1,
    icon + ' needs a thin reverse outline');
}

const root = mkdtempSync(join(tmpdir(), 'reader-chat-'));
const python = process.env.PDF_READER_PYTHON || 'python3';
const pdf = join(root, 'Optimization notes.pdf');
const other = join(root, 'other.pdf');
const env = { ...process.env, PDF_READER_PYTHON: python, PDF_READER_NOTES_DIR: join(root, 'notes'),
  PDF_READER_RUN_DIR: join(root, 'run'), PDF_READER_HOST: 'standalone', PDF_READER_HOST_AGENT: 'claude',
  PDF_READER_ORCA_WORKTREE: '', PDF_READER_ORCA_BIN: '', ORCA_CLI_COMMAND: '',
  PDF_READER_AI_PROVIDER: 'disabled', OPENAI_API_KEY: '', ANTHROPIC_API_KEY: '',
  GEMINI_API_KEY: '', DEEPSEEK_API_KEY: '' };
let gateway, browser, mcp;
try {
  execFileSync(python, ['-c', `
import pymupdf, sys
for name, heading in zip(sys.argv[1:], ["Gradient descent", "A different book"]):
    book = pymupdf.open()
    page = book.new_page()
    page.insert_text((66, 85), heading, fontsize=21)
    page.insert_text((66, 125), 'Minimize the loss by taking steps down the slope.')
    page.insert_text((66, 150), 'Step size is the learning rate.')
    page.insert_text((421, 118), 'Right-hand text', fontsize=16)
    page.add_text_annot((300, 210), 'Unshared annotation')
    book.new_page()
    book.save(name)
`, pdf, other]);
  const before = readFileSync(pdf);
  gateway = spawn(process.execPath, ['sidecars/reader/main.mjs', '--standalone'], {
    env, stdio: ['ignore', 'pipe', 'inherit'],
  });
  const [chunk] = await once(gateway.stdout, 'data', { signal: AbortSignal.timeout(15_000) });
  const url = String(chunk).match(/http:\/\/127\.0\.0\.1:\d+/)[0] + '/?file=' + encodeURIComponent(pdf);

  // Do not put tokens on a command line, in logs or in screenshot fixtures.
  mcp = spawn(python, ['-u', '-c', `
import asyncio, json, os, sys
from mcp import ClientSession, StdioServerParameters
from mcp.client.stdio import stdio_client

async def run():
    args = ['server/chatgpt_mcp.py', '--enable-chat-reply'] if '--chatgpt' in sys.argv else ['server/mcp_server.py']
    params = StdioServerParameters(command=sys.executable, args=args,
        env={key: val for key, val in os.environ.items() if key.startswith("PDF_READER_")})
    async with stdio_client(params) as streams, ClientSession(*streams) as client:
        await client.initialize()
        assert "pdf_chat_reply" in {tool.name for tool in (await client.list_tools()).tools}
        for line in sys.stdin:
            reply = await client.call_tool("pdf_chat_reply", json.loads(line))
            print("rejected" if reply.isError else "accepted")
asyncio.run(run())
`, ...process.argv.slice(2)], { env, stdio: ['pipe', 'pipe', 'inherit'] });
  const lines = createInterface({ input: mcp.stdout });
  const checkInstruction = (text, question, excerptKey) => {
    // Inspect the JSON payload without including the reply token in diagnostics.
    const parts = text.split('\n');
    let data;
    try { data = JSON.parse(parts.pop()); } catch { assert.fail('Expected a JSON question payload'); }
    const guidance = parts.join('\n');
    assert.equal(data.question, question);
    if (excerptKey) {
      assert.ok(data[excerptKey]);
      assert.ok(guidance.includes('Use the reviewed excerpt below as the only PDF evidence.'));
    } else {
      assert.deepEqual(data, { question });
      assert.ok(guidance.includes('Question only: no PDF excerpt is attached.'));
    }
    assert.ok(guidance.includes('ask the reader to select or attach the relevant text'));
    assert.ok(guidance.includes('Do not call pdf_current'));
    return data;
  };
  const reply = async (text, answer, expected = 'accepted') => {
    const token = text.match(/rc_[0-9a-f]{64}/)?.[0];
    assert.ok(token, 'host received a scoped reply turn');
    const result = once(lines, 'line', { signal: AbortSignal.timeout(20_000) });
    mcp.stdin.write(JSON.stringify({ token, answer }) + '\n');
    const [status] = await result;
    assert.equal(status, expected);
  };
  browser = await chromium.launch();
  const errors = [], requests = [], unexpected = [];
  const startPage = async options => {
    const context = await browser.newContext(options);
    const page = await context.newPage();
    page.setDefaultTimeout(9_000);
    page.on('pageerror', err => errors.push(err.message));
    page.on('request', req => {
      const path = new URL(req.url()).pathname;
      if (path === '/api/reader-chat') requests.push(req.postDataJSON());
      if (/^\/api\/(?:ai\/annotate|annot\/upsert|tray\/handoff|knowledge|graph\/run|notes\/my\/write)/.test(path)
          || req.url().startsWith('https://external.example/')) unexpected.push(path);
    });
    await page.goto(url);
    try {
      // Starting another PDF.js worker in a second browser context can be
      // slower than a dialog interaction on busy hosted Chromium runners.
      await page.waitForFunction(() => window.__pdfReaderBridge?.itemsReady, null, { timeout: 30_000 });
    } catch (error) {
      const ready = await page.evaluate(() => ({
        bridge: Boolean(window.__pdfReaderBridge),
        hasDocument: Boolean(window.__pdfReaderBridge?.doc),
        loading: !document.getElementById('loading')?.classList.contains('hidden'),
      }));
      throw new Error(`Reader did not finish loading the synthetic PDF: ${JSON.stringify(ready)}`, { cause: error });
    }
    return page;
  };
  const legacy = await browser.newPage();
  const legacyChat = [];
  legacy.on('request', req => {
    if (new URL(req.url()).pathname.includes('reader-chat')) legacyChat.push('unexpected');
  });
  await legacy.route('**/api/health', async route => {
    const response = await route.fetch();
    const info = await response.json();
    delete info.reader_chat;
    await route.fulfill({ response, json: info });
  });
  await legacy.goto(url);
  await legacy.waitForFunction(() => window.__pdfReaderBridge?.itemsReady);
  await selectPDF(legacy, 'Gradient descent');
  await legacy.locator('#sel-annotate').waitFor();
  assert.equal(await legacy.locator('#reader-chat-open').isVisible(), false);
  assert.equal(await legacy.locator('#sel-chat').isVisible(), false);
  assert.deepEqual(legacyChat, [], 'a previous gateway must still boot without a chat asset or route');
  await legacy.close();

  async function selectPDF(p, text, mouse = true) {
    const span = p.locator('.page[data-page-number="1"] .textLayer').getByText(text, { exact: true });
    await span.waitFor();
    if (mouse) {
      const box = await span.boundingBox();
      await p.mouse.move(box.x + 1, box.y + box.height / 2);
      await p.mouse.down();
      await p.mouse.move(box.x + box.width - 1, box.y + box.height / 2, { steps: 10 });
      await p.mouse.up();
    } else {
      // Chromium's native mobile text selection handles aren't scriptable.
      // Select actual PDF.js text with the native DOM Selection, then tap.
      await span.evaluate(node => {
        const range = document.createRange();
        range.selectNodeContents(node);
        const selection = window.getSelection();
        selection.removeAllRanges();
        selection.addRange(range);
      });
    }
    await p.waitForFunction(() => Boolean(window.getSelection()?.toString().trim()));
    return span.boundingBox();
  }
  const anchored = await startPage({ viewport: { width: 1180, height: 800 }, locale: 'en-US' });
  const launcher = anchored.locator('#reader-chat-open');
  assert.notEqual(await launcher.evaluate(el => getComputedStyle(el).backgroundColor), 'rgba(0, 0, 0, 0)');
  await anchored.evaluate(() => {
    window.agentMessages = [];
    window.sidecar.conversationId = 'independent-agent';
    window.sidecar.agent = { sendMessage: async (text, id) => window.agentMessages.push({ text, id }) };
    window.__pdfReaderM1.refreshQuestionDestinations();
  });
  const callCount = requests.length;
  const leftText = await selectPDF(anchored, 'Gradient descent');
  const toolbar = anchored.locator('#sel-toolbar');
  await toolbar.getByRole('button', { name: 'Chat here', exact: true }).waitFor();
  await toolbar.getByRole('button', { name: /Add to chat/ }).waitFor();
  await toolbar.getByRole('button', { name: 'Ask & annotate' }).waitFor();
  assert.equal(await anchored.locator('#reader-chat').isVisible(), false, 'selecting text alone does not open or send');
  await toolbar.getByRole('button', { name: 'Chat here', exact: true }).click();
  const pinned = anchored.locator('#reader-chat');
  await pinned.waitFor();
  const initialBox = await pinned.boundingBox();
  assert.ok(initialBox.x >= leftText.x + leftText.width, 'pane opens beside left selection');
  assert.ok(initialBox.height < 190 && initialBox.y >= 36, 'first composer is compact and outside main toolbar');
  assert.equal(await anchored.locator('#reader-chat-log').isVisible(), false);
  assert.equal(await anchored.locator('#reader-chat-light').isVisible(), false);
  assert.equal(await anchored.locator('#reader-chat-quote').textContent(), 'Gradient descent');
  assert.match(await anchored.locator('#reader-chat-page').getAttribute('aria-label'), /Selected text/);
  assert.equal(await anchored.evaluate(() => CSS.highlights.has('reader-chat-source')), true);
  assert.equal(requests.length, callCount);
  assert.equal(await anchored.evaluate(() => window.agentMessages.length), 0);
  if (process.env.PDF_READER_CHAT_SHOTS) await anchored.screenshot({ path: join(process.env.PDF_READER_CHAT_SHOTS, 'selection-composer.png') });
  await anchored.locator('#viewer-container').evaluate(el => { el.scrollTop += 55; });
  await anchored.waitForFunction(y => document.getElementById('reader-chat').getBoundingClientRect().top < y - 25, initialBox.y);
  await anchored.locator('#btn-zoom-in').click();
  await anchored.waitForFunction(() => {
    const box = document.getElementById('reader-chat').getBoundingClientRect();
    const view = document.getElementById('viewer-shell').getBoundingClientRect();
    return box.left >= view.left && box.right <= view.right && box.top >= view.top && box.bottom <= view.bottom;
  });
  const selectedQuestion = 'Explain the selected phrase';
  await anchored.locator('#reader-chat-question').fill(selectedQuestion);
  await anchored.locator('#reader-chat-question').press('Enter');
  assert.match(await anchored.locator('#reader-chat-preview').textContent(), /Selected text.*\nGradient descent/);
  assert.doesNotMatch(await anchored.locator('#reader-chat-preview').textContent(), /Step size|Minimize the loss/);
  assert.equal(await anchored.locator('#reader-chat-light').isVisible(), false);
  await checkLight(anchored);
  await anchored.locator('#handoff-confirm').click();
  await anchored.locator('#reader-chat-light:not([hidden])').waitFor();
  await checkLight(anchored, 'claude');
  await anchored.locator('#reader-chat-light svg.ab-svg-claude').waitFor();
  async function nightPaper(enabled) {
    await anchored.locator('#btn-settings').click();
    await anchored.locator('#settings-night').setChecked(enabled);
    await anchored.locator('#settings-done').click();
    await anchored.locator('#reader-settings').waitFor({ state: 'hidden' });
    assert.equal(await anchored.locator('body').evaluate(el => el.classList.contains('night-pages')), enabled);
  }
  // Exercise the same waiting turn with each host hint and verify the
  // expanded and collapsed indicators both use a local SVG, including in dark mode.
  for (const [host, icon] of [['dsh', 'deepseek'], ['antigravity', 'antigravity'], ['gemini', 'gemini'],
    ['chatgpt', 'openai'], ['codex', 'openai'], ['unknown', 'generic'], ['claude-desktop', 'claude']]) {
    await anchored.evaluate(host => {
      const reader = window.__pdfReaderM1;
      reader.state.aiConfig.hostAgent = host;
      reader.onLangChanged(reader.state.lang);
    }, host);
    const colorScheme = ['antigravity', 'chatgpt', 'codex', 'unknown'].includes(host) ? 'dark' : 'light';
    await anchored.emulateMedia({ colorScheme, reducedMotion: 'no-preference' });
    await checkLight(anchored, icon);
    await anchored.mouse.move(0, 0);
    await anchored.locator('#reader-chat-collapse').press('Enter');
    await checkLight(anchored, icon, { collapsed: true });
    assert.ok(await launcher.evaluate(el => el.matches(':focus-visible') && getComputedStyle(el).outlineStyle !== 'none'));
    await launcher.hover();
    assert.ok(await launcher.evaluate(el => el.matches(':hover')));
    await checkLight(anchored, icon, { collapsed: true });
    await anchored.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
    await checkLight(anchored, icon, { collapsed: true, reduced: true });
    if (icon === 'openai' || icon === 'generic') {
      // A dark UI does not invert the white PDF. Check the actual glyph ink
      // without relying on glow or a background plate for contrast.
      await anchored.waitForFunction(() => document.documentElement.dataset.theme === 'dark');
      const fill = await launcher.locator('.reader-chat-light > *').evaluate(mark =>
        mark instanceof SVGElement ? getComputedStyle(mark).fill : getComputedStyle(mark).color);
      assert.ok(contrast(fill, 'rgb(255, 255, 255)') >= 3, icon + ' needs contrast on white paper');
    }
    await launcher.click();
    if (host === 'codex' || host === 'unknown') {
      const size = anchored.viewportSize();
      await anchored.setViewportSize({ width: 390, height: 660 });
      await anchored.locator('#btn-drawer').press('Enter');
      await checkGutterInk(anchored, icon);
      await nightPaper(true);
      await anchored.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
      await anchored.waitForFunction(() => document.documentElement.dataset.theme === 'light');
      await checkGutterInk(anchored, icon);
      await nightPaper(false);
      await launcher.click();
      await anchored.setViewportSize(size);
    }
    await anchored.emulateMedia({ colorScheme, reducedMotion: 'no-preference' });
    if (icon === 'generic') {
      assert.ok(await anchored.locator('#reader-chat-light').evaluate(el => {
        const mark = el.firstElementChild;
        const reader = window.__pdfReaderM1;
        reader.onLangChanged(reader.state.lang);
        return mark && el.firstElementChild === mark;
      }), 'refreshing the same unknown host must reuse its ellipsis');
      await anchored.emulateMedia({ reducedMotion: 'reduce' });
      await checkLight(anchored, icon, { reduced: true });
      await anchored.emulateMedia({ reducedMotion: 'no-preference' });
      continue;
    }
    const mark = anchored.locator('#reader-chat-light svg.ab-svg-' + icon);
    await mark.waitFor();
    if (icon === 'openai') assert.equal(await anchored.locator('#reader-chat-light').getAttribute('title'), 'OpenAI');
    assert.equal(await anchored.locator('#reader-chat-open svg.ab-svg-' + icon).count(), 1);
    assert.ok(await mark.evaluate(svg => svg.getBBox().width > 12 && svg.getBBox().height > 12));
    if (process.env.PDF_READER_CHAT_SHOTS) await pinned.screenshot({ path: join(process.env.PDF_READER_CHAT_SHOTS, host + '.png') });
  }
  const selectedInstruction = await anchored.evaluate(() => window.agentMessages.at(-1));
  assert.equal(selectedInstruction.id, 'independent-agent');
  const selected = checkInstruction(selectedInstruction.text, selectedQuestion, 'selected_excerpt');
  assert.equal(selected.selected_excerpt, 'Gradient descent');
  assert.doesNotMatch(selectedInstruction.text, /Step size|Minimize the loss/);
  await anchored.emulateMedia({ reducedMotion: 'reduce' });
  assert.equal(await anchored.locator('#reader-chat-light').evaluate(el => getComputedStyle(el).animationName), 'none');
  await checkLight(anchored, 'claude', { reduced: true });
  await anchored.locator('#reader-chat-status').filter({ hasText: /Waiting for the Agent/ }).waitFor();
  await anchored.emulateMedia({ reducedMotion: 'no-preference' });
  if (process.env.PDF_READER_CHAT_SHOTS) await anchored.screenshot({ path: join(process.env.PDF_READER_CHAT_SHOTS, 'selection-waiting.png') });
  await reply(selectedInstruction.text, 'An iterative method for minimizing a function.');
  await anchored.locator('.reader-chat-answer').waitFor();
  assert.equal(await anchored.locator('#reader-chat-light').isVisible(), false);
  await checkLight(anchored);
  if (process.env.PDF_READER_CHAT_SHOTS) await anchored.screenshot({ path: join(process.env.PDF_READER_CHAT_SHOTS, 'reply.png') });
  await anchored.locator('#reader-chat-question').press('Escape');
  await pinned.waitFor({ state: 'hidden' });
  assert.equal(await anchored.evaluate(() => CSS.highlights.has('reader-chat-source')), false);
  await anchored.locator('#btn-zoom-mode').click();
  await anchored.locator('#viewer-container').evaluate(el => { el.scrollTop = 0; el.scrollLeft = 0; });
  const rightText = await selectPDF(anchored, 'Right-hand text');
  await toolbar.getByRole('button', { name: 'Chat here', exact: true }).press('Enter');
  await anchored.locator('#reader-chat[data-anchor="left"]').waitFor();
  const rightBox = await pinned.boundingBox();
  assert.ok(rightBox.x + rightBox.width < rightText.x, 'pane opens on left of the right selection');
  assert.equal(await anchored.locator('#reader-chat-log').isVisible(), false, 'previous answer stays out of the compact new-selection composer');
  // Cancel a fresh selection after an earlier answer, then retry both with
  // and without its excerpt. Neither retry belongs to the previous passage.
  const nextQuestion = 'Explain this paragraph.';
  const nextInput = anchored.locator('#reader-chat-question');
  await nextInput.fill(nextQuestion);
  for (const n of [2, 3, 4]) {
    const detached = n === 4;
    if (detached) await anchored.locator('#reader-chat-page').click();
    assert.equal(await nextInput.inputValue(), nextQuestion);
    await nextInput.press('Enter');
    if (detached) assert.match(await anchored.locator('#handoff-title').textContent(), /No PDF text attached/);
    await anchored.locator('#handoff-confirm').click();
    await anchored.waitForFunction(count => window.agentMessages.length === count, n);
    const text = await anchored.evaluate(() => window.agentMessages.at(-1).text);
    const data = checkInstruction(text, nextQuestion, detached ? undefined : 'selected_excerpt');
    if (!detached) assert.equal(data.selected_excerpt, 'Right-hand text');
    assert.ok(text.includes('Use this message only. Do not use previous turns.'));
    if (!detached) await anchored.locator('#reader-chat-stop').click();
    else await reply(text, 'Please select the passage or attach its text.');
  }
  await anchored.locator('.reader-chat-answer').nth(1).waitFor();
  await anchored.close();
  requests.length = 0;

  const mobileSelection = await startPage({
    viewport: { width: 390, height: 750 }, locale: 'zh-CN', hasTouch: true, isMobile: true, colorScheme: 'dark',
  });
  await mobileSelection.evaluate(() => window.__pdfReaderM1.onLangChanged('zh'));
  const narrowText = await selectPDF(mobileSelection, 'Gradient descent', false);
  const touchEntry = mobileSelection.getByRole('button', { name: '就地对话', exact: true });
  await touchEntry.waitFor();
  const touchBox = await touchEntry.boundingBox();
  const point = { x: touchBox.x + touchBox.width / 2, y: touchBox.y + touchBox.height / 2 };
  assert.equal(await mobileSelection.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.closest('button')?.id, point), 'sel-chat');
  await mobileSelection.touchscreen.tap(point.x, point.y);
  await mobileSelection.locator('#reader-chat[data-anchor="below"]').waitFor();
  const mobileBox = await mobileSelection.locator('#reader-chat').boundingBox();
  assert.ok(mobileBox.y > narrowText.y + narrowText.height && mobileBox.y + mobileBox.height <= 750);
  assert.ok(mobileBox.height < 190 && mobileBox.x >= 0 && mobileBox.x + mobileBox.width <= 390);
  if (process.env.PDF_READER_CHAT_SHOTS) await mobileSelection.screenshot({ path: join(process.env.PDF_READER_CHAT_SHOTS, 'selection-narrow.png') });
  await mobileSelection.close();

  const page = await startPage({ viewport: { width: 1180, height: 800 }, locale: 'en-US' });
  await page.evaluate(() => {
    window.messages = [];
    window.sidecar.conversationId = 'host-reader';
    window.sidecar.agent = { model: 'host-model-a', async sendMessage(text, id, ...options) {
      if (window.decline) return new Promise(resolve => { window.rejectSend = () => resolve({ ok: false }); });
      window.messages.push({ text, id, model: this.model, options });
      return { text: 'Not an MCP reply' };
    } };
    window.__pdfReaderM1.refreshQuestionDestinations();
  });
  const q = page.locator('#reader-chat-question');
  const submit = async (question, count) => {
    await q.fill(question);
    await q.press('Enter');
    await page.locator('#handoff-confirm').click();
    await page.waitForFunction(n => window.messages.length === n, count);
    return page.evaluate(() => window.messages.at(-1).text);
  };
  const checkFit = async p => {
    const metrics = await p.locator('#reader-chat').evaluate(el => {
      const outer = el.parentElement.getBoundingClientRect();
      const box = el.getBoundingClientRect();
      return { contained: box.left >= outer.left && box.top >= outer.top && box.bottom <= outer.bottom
        && box.right <= outer.right, overflow: el.scrollWidth - el.clientWidth, width: box.width, height: box.height };
    });
    assert.ok(metrics.contained, JSON.stringify(metrics));
    assert.ok(metrics.width <= 370 && metrics.width >= 270, JSON.stringify(metrics));
    assert.ok(metrics.height >= 48 && metrics.height <= 465, JSON.stringify(metrics));
    assert.equal(metrics.overflow, 0);
  };
  // Module fetch is lazy. The main PDF survives an optional asset failure.
  await page.route('**/modules/reader-chat.js*', route => route.fulfill({ status: 503, body: 'missing' }), { times: 1 });
  await page.locator('#reader-chat-open').click();
  await page.locator('#toast:visible').filter({ hasText: 'Could not open chat' }).waitFor();
  assert.equal(await page.evaluate(() => window.__pdfReaderBridge.itemsReady), true);
  await page.locator('#reader-chat-open').click();
  await page.locator('#reader-chat').waitFor();
  await checkFit(page);
  assert.equal(await q.getAttribute('aria-describedby'), 'reader-chat-help');
  assert.equal(await page.locator('#reader-chat-help').evaluate(el => !!el.getClientRects().length), true);
  await q.fill('Explain the learning rate.');
  await q.dispatchEvent('keydown', { key: 'Enter', isComposing: true });
  await q.dispatchEvent('keydown', { key: 'Enter', repeat: true });
  assert.equal(await page.locator('#handoff-review').isVisible(), false);
  await q.press('Shift+Enter');
  assert.ok((await q.inputValue()).includes('\n'));
  await q.press('Enter');
  assert.equal(await page.locator('#reader-chat-preview').textContent(), 'Explain the learning rate.');
  await page.locator('#handoff-cancel').click();
  assert.equal(requests.length, 0);
  assert.equal(await page.evaluate(() => window.messages.length), 0);

  const first = await submit('Explain the learning rate.', 1);
  assert.equal(await page.evaluate(() => window.messages[0].id), 'host-reader');
  assert.ok(!/Gradient descent|Optimization notes|Unshared annotation|Minimize the loss/.test(first));
  checkInstruction(first, 'Explain the learning rate.');
  assert.ok(first.includes('Use this message only. Do not use previous turns.'));
  assert.ok(!JSON.stringify(requests).includes('learning rate'), 'no question sent to local slot storage');
  assert.equal(await page.locator('.reader-chat-answer').count(), 0);
  await page.locator('#reader-chat-collapse').click();
  await page.locator('#reader-chat-open .reader-chat-light svg.ab-svg-claude').waitFor();
  await checkLight(page, 'claude', { collapsed: true });
  // Lose the first response AFTER the server has staged the answer. The next
  // read must recover the same turn without a second host message.
  await page.evaluate(() => {
    const fetch = window.sidecar.fetch;
    window.sidecar.fetch = async (path, init) => {
      const response = await fetch(path, init);
      if (path === '/api/reader-chat' && JSON.parse(init.body).op === 'status'
          && (await response.clone().json()).status === 'ready') {
        window.sidecar.fetch = fetch;
        window.lostRead = true;
        throw new Error('lost local response');
      }
      return response;
    };
  });
  await reply(first, 'The **learning rate** controls the step size. $x^2$');
  await page.locator('#reader-chat-open.unread').waitFor({ timeout: 16_000 });
  await checkLight(page);
  assert.notEqual(await page.locator('#reader-chat-open').evaluate(el => getComputedStyle(el).backgroundColor), 'rgba(0, 0, 0, 0)');
  assert.ok(await page.evaluate(() => window.lostRead && window.messages.length === 1));
  await page.locator('#reader-chat-open').click();
  assert.equal(await page.locator('.reader-chat-answer strong').textContent(), 'learning rate');
  await page.locator('.reader-chat-answer .katex').first().waitFor();
  assert.equal(await page.locator('#reader-chat-log').getByText('Not an MCP reply').count(), 0);

  // The user switches the model in the host without changing conversations.
  await page.evaluate(() => { window.sidecar.agent.model = 'host-model-b'; });
  await page.locator('#reader-chat-page').click();
  await page.locator('#reader-chat-page[aria-pressed="true"]').waitFor();
  await q.fill('What happens if it is too large?');
  await q.press('Enter');
  const preview = await page.locator('#reader-chat-preview').textContent();
  assert.match(preview, /Minimize the loss/);
  assert.doesNotMatch(preview, /Unshared annotation/);
  await page.locator('#handoff-confirm').click();
  await page.waitForFunction(() => window.messages.length === 2);
  assert.deepEqual(await page.evaluate(() => window.messages.map(({ id, model, options }) => [id, model, options])),
    [['host-reader', 'host-model-a', []], ['host-reader', 'host-model-b', []]]);
  const second = await page.evaluate(() => window.messages[1].text);
  assert.ok(!/host-model-[ab]/.test(first + second), 'no model selection embedded in the prompts');
  const withPage = checkInstruction(second, 'What happens if it is too large?', 'page_excerpt');
  assert.match(withPage.page_excerpt, /Gradient descent/);
  assert.ok(second.includes('For a clear follow-up, use the last in-page answer here only to clarify meaning, never as PDF evidence.'));
  assert.ok(!/Unshared annotation|Explain the learning rate|Optimization notes/.test(second));
  await page.evaluate(() => {
    const fetch = window.sidecar.fetch;
    window.ackAttempts = 0;
    window.sidecar.fetch = async (path, init) => {
      const response = await fetch(path, init);
      if (path === '/api/reader-chat' && JSON.parse(init.body).op === 'ack') {
        if (++window.ackAttempts === 1) throw new Error('server accepted but ACK response was lost');
        window.sidecar.fetch = fetch;
      }
      return response;
    };
  });
  await reply(second, 'It can overshoot the minimum. Try a smaller step first.');
  await page.locator('.reader-chat-answer').nth(1).waitFor();
  await page.waitForFunction(() => window.ackAttempts === 2);
  await checkFit(page);
  if (process.env.PDF_READER_CHAT_SHOTS) await page.screenshot({ path: join(process.env.PDF_READER_CHAT_SHOTS, 'desktop.png') });
  await q.press('Escape');
  await page.locator('#reader-chat-open').click();
  assert.equal(await page.locator('.reader-chat-answer').count(), 2);

  const stopped = await submit('Please explain it again.', 3);
  await page.locator('#reader-chat-light:not([hidden])').waitFor();
  await page.evaluate(() => {
    const fetch = window.sidecar.fetch;
    window.sidecar.fetch = async (path, init) => {
      if (path === '/api/reader-chat' && JSON.parse(init.body).op === 'cancel') {
        window.sidecar.fetch = fetch;
        window.lostCancellation = true;
        throw new Error('dropped cancellation');
      }
      return fetch(path, init);
    };
  });
  const canceled = page.waitForResponse(r => r.url().endsWith('/api/reader-chat') && r.request().postDataJSON().op === 'cancel');
  await page.locator('#reader-chat-stop').click();
  await canceled;
  assert.equal(await page.locator('#reader-chat-light').isVisible(), false);
  await checkLight(page);
  assert.equal(await page.evaluate(() => window.lostCancellation), true);
  await reply(stopped, 'Too late', 'rejected');
  assert.equal(await q.inputValue(), 'Please explain it again.');
  const retry = await submit('Please explain it again.', 4);
  assert.ok(stopped !== retry, 'deliberate retry creates a fresh turn');
  await reply(retry, 'Smaller steps move more slowly. <img src="https://external.example/a" onerror="alert(1)">');
  await page.locator('.reader-chat-answer').nth(2).waitFor();
  assert.equal(await page.locator('.reader-chat-answer img').count(), 0);

  await q.fill('Must not move to a different chat');
  await q.press('Enter');
  await page.evaluate(() => {
    window.sidecar.conversationId = 'different-host';
    window.__pdfReaderM1.refreshQuestionDestinations();
  });
  await page.locator('#handoff-review').waitFor({ state: 'hidden' });
  assert.equal(await q.inputValue(), '');
  assert.equal(await page.locator('#reader-chat-log').textContent(), '');
  assert.equal(await page.evaluate(() => window.messages.length), 4);

  // Switch the reviewed destination after confirmation, with the grant in flight.
  await page.evaluate(() => {
    const fetch = window.sidecar.fetch;
    window.sidecar.fetch = async (path, init) => {
      const response = await fetch(path, init);
      if (path === '/api/reader-chat' && JSON.parse(init.body).op === 'begin') {
        window.sidecar.fetch = fetch;
        await new Promise(resolve => { window.releaseGrant = resolve; });
      }
      return response;
    };
  });
  await q.fill('Do not re-route my question');
  await q.press('Enter');
  // A queued close event from the previous review must not resolve this one.
  await page.locator('#handoff-review[open]').dispatchEvent('close');
  assert.equal(await page.locator('#reader-chat-preview').isVisible(), true);
  await page.locator('#handoff-confirm').click();
  await page.waitForFunction(() => Boolean(window.releaseGrant));
  const revoked = page.waitForResponse(r => r.url().endsWith('/api/reader-chat') && r.request().postDataJSON().op === 'cancel');
  await page.evaluate(() => {
    window.sidecar.conversationId = 'third-agent';
    window.__pdfReaderM1.refreshQuestionDestinations();
    window.releaseGrant();
  });
  await revoked;
  assert.equal(await page.evaluate(() => window.messages.length), 4);
  assert.equal(await q.inputValue(), '');

  await page.evaluate(() => { window.decline = true; });
  await q.fill('Declined question');
  await q.press('Enter');
  await page.locator('#handoff-confirm').click();
  await page.locator('#reader-chat-status').filter({ hasText: 'Delivery unconfirmed' }).waitFor({ timeout: 20000 });
  await checkLight(page);
  await page.evaluate(() => window.rejectSend());
  await page.locator('#reader-chat-status').filter({ hasText: 'declined' }).waitFor();
  await checkLight(page);
  assert.equal(await q.inputValue(), 'Declined question');
  assert.equal(await q.isEditable(), true);
  await page.evaluate(() => { window.decline = false; });

  const switching = await submit('Clear on book switch', 5);
  // A real versioned open request is consumed by the running viewer's poll.
  execFileSync(python, ['-c', `
import sys, time
sys.path.insert(0, "server")
import mcp_server, pdf_store
doc = pdf_store.register_doc(sys.argv[1])
pdf_store.write_json_atomic(mcp_server.STANDALONE_OPEN_REQUEST_FILE,
                            {"doc_id": doc["id"], "seq": int(time.time() * 1000), "page": 1})
`, other], { env });
  await page.waitForFunction(() => window.__pdfReaderBridge.doc.name === 'other.pdf');
  assert.equal(await page.locator('#reader-chat-log').textContent(), '');
  await checkLight(page);
  await reply(switching, 'Wrong PDF', 'rejected');

  const narrow = await startPage({ viewport: { width: 390, height: 750 }, locale: 'zh-CN', hasTouch: true, isMobile: true, colorScheme: 'dark' });
  await narrow.evaluate(() => {
    window.__pdfReaderBridge.copyText = async () => false;
    window.__pdfReaderM1.onLangChanged('zh');
  });
  await narrow.locator('#reader-chat-open').tap();
  await narrow.locator('#reader-chat').waitFor();
  await checkFit(narrow);
  assert.equal(await narrow.locator('#reader-chat-send').textContent(), '复制提问指令');
  await narrow.locator('#reader-chat-question').fill('什么是学习率？');
  await narrow.locator('#reader-chat-send').tap();
  await narrow.locator('#handoff-confirm').tap();
  await narrow.locator('#prompt-copy[open]').waitFor();
  const copied = await narrow.locator('#prompt-copy-text').inputValue();
  assert.ok(copied.includes('什么是学习率'));
  await narrow.locator('#prompt-copy-close').tap();
  await narrow.waitForFunction(() => !document.getElementById('prompt-copy-text').value);
  assert.equal(await narrow.locator('#reader-chat-light').isVisible(), true);
  assert.match(await narrow.locator('#reader-chat-status').textContent(), /粘贴/);
  await checkLight(narrow, 'claude');
  await narrow.locator('#reader-chat-recopy').tap();
  await narrow.locator('#prompt-copy[open]').waitFor();
  assert.equal(await narrow.locator('#prompt-copy-text').inputValue(), copied);
  await narrow.locator('#prompt-copy-close').tap();
  await reply(copied, '学习率决定每次沿梯度方向更新参数时的步长。');
  await narrow.locator('.reader-chat-answer').waitFor();
  await checkFit(narrow);
  if (process.env.PDF_READER_CHAT_SHOTS) await narrow.screenshot({ path: join(process.env.PDF_READER_CHAT_SHOTS, 'narrow.png') });
  // Clipboard success is still not proof of delivery. A pending copied
  // message must not be used as the answer or resubmitted automatically.
  await narrow.evaluate(() => {
    window.__pdfReaderBridge.copyText = async text => { window.copied = text; return true; };
  });
  await narrow.locator('#reader-chat-question').fill('第二个问题');
  await narrow.locator('#reader-chat-send').tap();
  await narrow.locator('#handoff-confirm').tap();
  await narrow.waitForFunction(() => Boolean(window.copied));
  assert.equal(await narrow.locator('.reader-chat-answer').count(), 1);
  assert.equal(await narrow.locator('#prompt-copy').isVisible(), false);
  assert.match(await narrow.locator('#reader-chat-status').innerText(), /粘贴/);
  await narrow.locator('#reader-chat-collapse').tap();
  await checkLight(narrow, 'claude', { collapsed: true });
  await narrow.getByRole('button', { name: '查看对话', exact: true }).tap();
  await narrow.locator('#reader-chat-stop').tap();
  await checkLight(narrow);
  await narrow.reload();
  await narrow.waitForFunction(() => window.__pdfReaderBridge?.itemsReady);
  await narrow.locator('#reader-chat-open').tap();
  assert.equal(await narrow.locator('#reader-chat-log').textContent(), '');
  assert.deepEqual(unexpected, []);
  assert.deepEqual(errors, []);
  assert.ok(before.equals(readFileSync(pdf)));
  console.log('Reader conversation: browser + gateway + MCP stdio acceptance passed');
} finally {
  mcp?.stdin.end();
  await browser?.close();
  if (mcp && mcp.exitCode === null) await once(mcp, 'exit', { signal: AbortSignal.timeout(10_000) });
  if (gateway && gateway.exitCode === null) {
    const exited = once(gateway, 'exit');
    gateway.kill();
    await exited;
  }
  rmSync(root, { recursive: true, force: true });
}
