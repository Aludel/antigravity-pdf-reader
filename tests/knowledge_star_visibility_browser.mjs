// Real standalone reader: names, one-hop preview, and touch/keyboard parity.
import assert from 'node:assert/strict';
import {execFileSync, spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdtempSync, rmSync} from 'node:fs';
import {createRequire} from 'node:module';
import {join} from 'node:path';
import {tmpdir} from 'node:os';

const {chromium} = createRequire(import.meta.url)('playwright');
const root = mkdtempSync(join(tmpdir(), 'reader-star-names-'));
const pdf = join(root, 'Algebra.pdf');
const python = process.env.PDF_READER_PYTHON || 'python3';
let reader, browser;
try {
  execFileSync(python, ['-c', `
import pymupdf,sys
book = pymupdf.open()
book.new_page().insert_text((72, 72), "Study notes: basic linear algebra.")
book.save(sys.argv[1])
`, pdf]);
  reader = spawn(process.execPath, ['sidecars/reader/main.mjs', '--standalone'], {
    env: { ...process.env, PDF_READER_PYTHON: python, PDF_READER_NOTES_DIR: join(root, 'notes'),
      PDF_READER_RUN_DIR: join(root, 'run'), PDF_READER_HOST: 'standalone', PDF_READER_AI_PROVIDER: 'disabled',
      OPENAI_API_KEY: '', ANTHROPIC_API_KEY: '', GEMINI_API_KEY: '', DEEPSEEK_API_KEY: '' },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  const [chunk] = await once(reader.stdout, 'data', {signal: AbortSignal.timeout(10_000)});
  const url = String(chunk).match(/http:\/\/127\.0\.0\.1:\d+/)[0] + '/?file=' + encodeURIComponent(pdf);
  browser = await chromium.launch();
  async function start(options) {
    const p = await browser.newPage({ ...options, locale: 'en-US', reducedMotion: 'reduce' });
    p.setDefaultTimeout(10_000);
    await p.goto(url);
    await p.waitForFunction(() => window.__pdfReaderBridge?.itemsReady);
    return p;
  }
  const page = await start({viewport:{width:1280,height:820}});
  const rpc = (op, fields = {}) => page.evaluate(async ({op, fields}) => {
    const {id, fp} = window.__pdfReaderBridge.doc;
    const response = await window.sidecar.fetch('/api/knowledge', { method: 'POST', headers: {'Content-Type':'application/json'},
      body: JSON.stringify({doc:id, fp, op, ...fields}) });
    return response.json();
  }, {op, fields});
  let graph = await rpc('read');
  const names = ['Matrix', 'Vector', 'An intentionally long label for Linear maps', 'Identity'];
  for (const name of names) {
    graph = await rpc('add', {name, page:1, origin:'concept', summary: 'Study: ' + name, revision:graph.revision});
    assert.ok(graph.ok, JSON.stringify(graph));
  }
  const id = name => graph.nodes.find(n => n.name === name).id;
  for (const [source, target, relation] of [[names[0], names[1], 'requires'], [names[1], names[2], 'related']]) {
    graph = await rpc('link', {source:id(source), target:id(target), relation, weight:2, revision:graph.revision});
    assert.ok(graph.ok, JSON.stringify(graph));
  }
  const revision = graph.revision;
  const map = page.locator('#knowledge-map');
  const star = name => map.getByRole('button', {name, exact:true});
  const label = name => star(name).locator('.kg-node-label');
  const links = map.locator('.kg-edge');
  const hoverStar = name => star(name).locator('.kg-star-svg').hover();
  async function setMode(name) {
    await map.locator('.kg-view-tools > summary').click();
    await map.getByRole('group',{name:'Star names'}).getByRole('button',{name, exact:true}).click();
  }
  await page.click('#btn-knowledge');
  await star(names[0]).waitFor();
  assert.equal(await label(names[0]).isVisible(), true);
  // A previously selected unrelated star must also be dimmed during hover.
  await star(names[3]).click();
  await map.locator('.kg-editor[open]').waitFor();
  await page.keyboard.press('Escape');
  const toggle = map.locator('.kg-star-names-toggle');
  assert.equal(await toggle.innerText(), 'Hide names');
  await toggle.click();
  assert.equal(await toggle.innerText(), 'Show names');
  assert.equal(await label(names[0]).isVisible(), false);
  assert.equal(await star(names[0]).getAttribute('title'), null);
  await hoverStar(names[0]);
  assert.equal(await label(names[0]).isVisible(), false);
  const peek = map.locator('.kg-star-peek');
  await peek.waitFor();
  assert.match(await peek.innerText(), /Matrix[\s\S]*Unstudied[\s\S]*p\.1[\s\S]*Study: Matrix/);
  assert.ok(await peek.evaluate(el => {
    const box = el.getBoundingClientRect(), frame = el.parentElement.getBoundingClientRect();
    return box.x >= frame.x && box.right <= frame.right && box.y >= frame.y && box.bottom <= frame.bottom;
  }), 'preview stays inside the canvas');
  await page.waitForFunction(() => document.querySelectorAll('.kg-graph.kg-has-hover .kg-node.is-lit').length === 2);
  assert.equal(await star(names[0]).evaluate(n => n.classList.contains('is-peeked')), true);
  assert.equal(await star(names[1]).evaluate(n => n.classList.contains('is-lit')), true);
  assert.equal(await star(names[2]).evaluate(n => n.classList.contains('is-lit')), false);
  assert.equal(await star(names[3]).getAttribute('aria-pressed'), 'true');
  await page.waitForFunction(id => +getComputedStyle(document.querySelector('.kg-node[data-id="'+id+'"]')).opacity < .35,id(names[3]));
  assert.equal(await links.filter({has: page.locator('title')}).count(), 2);
  assert.equal(await map.locator('.kg-edge.is-lit').count(), 1);
  assert.equal(await map.locator('.kg-edge.is-lit').getAttribute('data-source'), id(names[0]));
  await map.locator('.kg-add').hover();
  await map.locator('.kg-graph.kg-has-hover').waitFor({state:'detached'});
  await peek.waitFor({state:'hidden'});
  await toggle.click();
  assert.equal(await label(names[0]).isVisible(), true);
  assert.equal(await (await rpc('read')).revision, revision, 'preview made no writes');

  await setMode('Show on hover');
  assert.equal(await label(names[2]).isVisible(), false);
  await hoverStar(names[2]);
  assert.equal(await label(names[2]).isVisible(), true);
  assert.equal(await label(names[2]).textContent(), names[2]);
  assert.equal(await label(names[1]).isVisible(), false, 'neighbor lights up without revealing its name');
  await map.locator('.kg-add').hover();
  await label(names[2]).waitFor({state:'hidden'});
  assert.equal(await star(names[2]).getAttribute('title'), null);

  // Tab-generated focus uses the same neighborhood preview, without a mouse.
  await page.keyboard.press('Tab');
  await star(names[0]).focus();
  await page.waitForFunction(id => document.querySelector('.kg-node[data-id="'+id+'"]').classList.contains('is-peeked'), id(names[0]));
  assert.equal(await label(names[0]).isVisible(), true);
  assert.match(await peek.innerText(), /Study: Matrix/);
  assert.equal(await map.locator('.kg-edge.is-lit').count(), 1);

  await page.reload();
  await page.waitForFunction(() => window.__pdfReaderBridge?.itemsReady);
  await page.click('#btn-knowledge');
  await star(names[0]).waitFor();
  assert.equal(await label(names[0]).isVisible(), false, 'preference survives reload');
  await map.locator('.kg-mode-route').click();
  assert.equal(await label(names[0]).isVisible(), true, 'route cards keep readable names');
  assert.equal((await rpc('read')).revision, revision);

  const phone = await start({viewport:{width:390,height:720}, isMobile:true, hasTouch:true});
  await phone.tap('#btn-knowledge');
  const narrow = phone.locator('#knowledge-map');
  await narrow.locator('.kg-view-tools > summary').tap();
  await narrow.getByRole('button',{name:'Show on hover',exact:true}).tap();
  const phoneStar = narrow.getByRole('button',{name:names[1],exact:true});
  const phoneLabel = phoneStar.locator('.kg-node-label');
  assert.equal(await phoneLabel.isVisible(), false);
  await phoneStar.locator('.kg-star-svg').tap();
  await narrow.locator('.kg-editor[open]').waitFor();
  assert.equal(await narrow.locator('.kg-edit-form [name=name]').inputValue(), names[1]);
  await narrow.locator('.kg-editor-footer').getByRole('button', { name: 'Close', exact: true }).tap();
  assert.equal(await phoneLabel.isVisible(), true);
  assert.equal(await narrow.locator('.kg-graph.kg-has-hover').count(), 0, 'tap must not create a stuck mouse preview');
  console.log('Star name modes and direct-neighbor preview browser acceptance passed');
} finally {
  await browser?.close();
  if (reader?.exitCode === null) {
    const stopped = once(reader,'exit');
    reader.kill();
    await stopped;
  }
  rmSync(root,{recursive:true,force:true});
}
