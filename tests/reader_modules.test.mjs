import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { setImmediate as tick, setTimeout as delay } from 'node:timers/promises';
import { I18N } from '../sidecars/reader/modules/i18n.js';
import { quarterTurnRect, mergeRects, selectionRect, unionRects } from '../sidecars/reader/modules/geometry.js';
import { cleanQuote, matchQuote } from '../sidecars/reader/modules/quotes.js';
import { createReaderPreferences } from '../sidecars/reader/modules/prefs.js';

test('both languages expose the same labels and accept the same format arguments', () => {
  const html = readFileSync(new URL('../sidecars/reader/index.html', import.meta.url), 'utf8');
  const { zh, en } = I18N;
  assert.deepEqual(Object.keys(zh).sort(), Object.keys(en).sort());
  assert.deepEqual(Object.keys(zh.settingsLabels).sort(), Object.keys(en.settingsLabels).sort());
  for (const id of Object.keys(en.settingsLabels)) assert.ok(html.includes('id="' + id + '"'), id);
  const initialLabels = {
    'empty-title': 'emptyTitle',
    'empty-desc': 'emptyDesc',
    'empty-hint': 'emptyHint',
    'btn-empty-open': 'openLocalPdf',
  };
  for (const [id, key] of Object.entries(initialLabels)) {
    const text = html.match(new RegExp(`\\sid="${id}"[^>]*>([^<]*)</`))?.[1];
    assert.equal(text, en[key], `Initial #${id} should match en.${key}`);
  }
  for (const key of Object.keys(en)) {
    assert.equal(typeof zh[key], typeof en[key], key);
    if (typeof en[key] === 'function') assert.equal(zh[key].length, en[key].length, key);
  }
  for (const t of [zh, en]) {
    for (const label of Object.values({ ...t, ...t.settingsLabels })) {
      if (label === t.settingsLabels) continue;
      const text = typeof label === 'function' ? label(17, 'iv') : label;
      assert.ok(text.trim() && !/undefined|NaN/.test(text), text);
    }
    assert.match(t.pageLabel(17, 'iv'), /iv.*17/);
    assert.match(t.pageLabel(17, '17'), /17/);
    assert.match(t.backTitle(17), /17.*⌘\[/);
    assert.doesNotMatch(t.backTitle(17, false), /⌘/);
    assert.doesNotMatch(t.fwdTitle(17, false), /⌘/);
    assert.match(t.menuTip(true), /\bK\b/);
    assert.doesNotMatch(t.menuTip(false), /\bK\b/);
  }
});

test('reader quarter turns preserve the normalized PDF anchor and have an inverse', () => {
  const rect = [0.125, 0.25, 0.5, 0.125];
  assert.deepEqual(quarterTurnRect(rect, 90), [0.625, 0.125, 0.125, 0.5]);
  assert.deepEqual(quarterTurnRect(rect, -90), [0.25, 0.375, 0.125, 0.5]);
  let turned = rect;
  for (const angle of [90, 180, 270, 360]) {
    turned = quarterTurnRect(turned, 90);
    assert.deepEqual(quarterTurnRect(turned, -angle), rect);
  }
  assert.deepEqual(turned, rect);
});

test('selection clips to its own page before reversing the reader rotation', () => {
  const page = { left: 40, top: 100, width: 400, height: 800 };
  const fragment = { left: 20, right: 140, top: 200, bottom: 300, width: 120, height: 100 };
  assert.deepEqual(selectionRect(fragment, page, 90), [0.125, 0.75, 0.125, 0.25]);
  assert.equal(selectionRect({ ...fragment, right: 35, width: 15 }, page, 0), null);
  assert.equal(selectionRect({ ...fragment, width: 0.4 }, page, 0), null);
  assert.equal(selectionRect({ ...fragment, right: 400, bottom: 800, width: 380, height: 600 }, page, 0), null);
});

test('merge only neighboring fragments on the same line and bound the whole quote', () => {
  assert.deepEqual(mergeRects([]), []);
  assert.equal(unionRects([]), null);
  const input = Object.freeze([
    [0.1, 0.4, 0.15, 0.04], [0.6, 0.2, 0.1, 0.04],
    [0.205, 0.2, 0.1, 0.04], [0.1, 0.2, 0.1, 0.04],
  ]);
  const lines = mergeRects(input);
  assert.deepEqual(lines, [[0.1, 0.2, 0.205, 0.04], [0.6, 0.2, 0.1, 0.04], [0.1, 0.4, 0.15, 0.04]]);
  assert.deepEqual(unionRects(lines), [0.1, 0.2, 0.6, 0.24]);
  assert.deepEqual(unionRects([[0.75, 0.75, 0.5, 0.5]]), [0.75, 0.75, 0.25, 0.25]);
});

test('quote cleanup and matching map normalized text back to native UTF-16 offsets', () => {
  assert.equal(cleanQuote(' \n\r\n'), '');
  assert.equal(cleanQuote('Near-\nshore\t  waves\r\nand tides'), 'Nearshore waves and tides');
  assert.equal(cleanQuote('海岸\n波浪\n与潮汐'), '海岸波浪与潮汐');
  const longQuote = 'HEAD' + 'ab'.repeat(2000) + 'TAIL';
  const cleaned = cleanQuote(longQuote);
  assert.equal(cleaned.length, 4000);
  assert.equal(cleaned, longQuote.slice(0, 4000));
  assert.equal(matchQuote(['waves'], ' - '), null);
  assert.equal(matchQuote([], 'waves'), null);
  assert.deepEqual(matchQuote(['🌊  ﬁeld-', 'no\u00adtes, 2'], 'FIELD notes'), {
    startNode: 0, startOffset: 4, endNode: 1, endOffset: 6,
  });
  const quote = 'abcdef123456uvwxyz';
  assert.deepEqual(matchQuote(['  abcdef', 'OCR', 'uvwxyz!'], quote), {
    startNode: 0, startOffset: 2, endNode: 2, endOffset: 6,
  });
  assert.equal(matchQuote(['abcdef', 'X'.repeat(40), 'uvwxyz'], quote), null);
});

const legacy = 'pdf-reader-prefs';
const prefix = legacy + ':v2:';
function cache(values = {}) {
  const data = new Map(Object.entries(values).map(([k, v]) => [k, JSON.stringify(v)]));
  return {
    get length() { return data.size; },
    key: i => [...data.keys()][i],
    getItem: k => data.get(k) ?? null,
    setItem: (k, v) => data.set(k, v),
    removeItem: k => data.delete(k),
  };
}

function pending() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

test('legacy migration seeds only valid choices and survives an older tab rewriting the aggregate', async () => {
  const storage = cache({ [legacy]: { color: 'green', zoomMode: 'page-fit', night: 'false', knowledgeEnabled: false,
    docZoom: { book: { mode: 'custom', scale: 1.75 } } }, [prefix + 'color']: 'red' });
  let seed;
  const pane = createReaderPreferences({ storage, language: 'zh-CN', api: async (path, payload) => {
    seed = payload.seed;
    throw new Error('older gateway');
  } });
  await pane.restore();
  assert.deepEqual(seed, { color: 'red', defaultZoom: 'page-fit', knowledgeEnabled: false });
  assert.equal(pane.initial.lang, 'zh');
  assert.equal(pane.initial.night, false);
  assert.deepEqual(pane.loadDocZoom('book'), { mode: 'custom', scale: 1.75 });
  storage.setItem(legacy, '{}');
  const next = createReaderPreferences({ storage });
  assert.equal(next.initial.knowledgeEnabled, false);
  assert.deepEqual(next.loadDocZoom('book'), { mode: 'custom', scale: 1.75 });
});

test('a valid library preference can repair a malformed cache entry', async () => {
  const storage = cache({ [prefix + 'night']: { invalid: true } });
  const pane = createReaderPreferences({
    storage, api: async () => ({ preferences: { night: true } }), onChange() {},
  });
  assert.equal(pane.initial.night, false);
  await pane.restore();
  assert.equal(createReaderPreferences({ storage }).initial.night, true);
});

test('a late library restore fills untouched fields without overriding local or peer actions', async () => {
  const read = pending();
  const storage = cache({ [prefix + 'night']: false });
  const updates = {};
  const pane = createReaderPreferences({
    storage, restoreTimeout: 0, api: async (_, body) => body.seed ? read.promise : {},
    onChange: (key, value) => { updates[key] = value; },
  });
  await pane.restore(); // The book can open before the library responds.
  pane.save('lang', 'zh');
  await pane.flush();
  const peer = createReaderPreferences({ storage, api: async () => ({}) });
  peer.save('night', true);
  peer.save('night', false);
  pane.handleStorage({ key: prefix + 'night', newValue: 'true', storageArea: storage });
  assert.equal(updates.night, false, 'use the latest value even when an earlier event arrives late');
  peer.save('knowledgeEnabled', false); // Its storage event is still queued.
  read.resolve({ preferences: { lang: 'en', night: true, knowledgeEnabled: true, autoHideBar: true, color: 'purple' } });
  await tick();
  assert.deepEqual(updates, { night: false, autoHideBar: true });
  assert.equal(JSON.parse(storage.getItem(prefix + 'lang')), 'zh');
  assert.equal(JSON.parse(storage.getItem(prefix + 'knowledgeEnabled')), false);
});

test('a stalled or failed write cannot block or report over a newer choice', async () => {
  const requests = [], failures = [];
  const pane = createReaderPreferences({
    storage: null, onWriteError: key => failures.push(key),
    api: (path, payload, options) => {
      const request = pending();
      requests.push({ path, payload, options, ...request });
      return request.promise;
    },
  });
  assert.equal(pane.save('night', 'yes'), false);
  pane.save('night', true);
  pane.save('night', false);
  assert.equal(requests.length, 2);
  const [first, last] = requests;
  assert.ok(first.payload.revision < last.payload.revision);
  assert.equal(last.path, '/api/preferences');
  assert.equal(last.payload.value, false);
  assert.equal(last.options.keepalive, true);
  last.resolve({});
  await pane.flush();
  first.reject(new Error('late failure'));
  await tick();
  assert.deepEqual(failures, []);
  pane.save('lang', 'zh');
  requests[2].reject(new Error('offline'));
  await pane.flush();
  assert.deepEqual(failures, ['lang']);
});

test('per-book zoom keeps the newest 60 books in shared or unavailable storage', async () => {
  for (const storage of [cache(), null]) {
    const pane = createReaderPreferences({ storage });
    const peer = storage ? createReaderPreferences({ storage }) : pane;
    for (let n = 0; n < 61; n++) pane.saveDocZoom('book:' + n, { mode: 'page-fit' });
    peer.saveDocZoom('book:1', { mode: 'custom', scale: 1.25 });
    await delay(0);
    assert.equal(pane.loadDocZoom('book:0'), null);
    assert.deepEqual(pane.loadDocZoom('book:1'), { mode: 'custom', scale: 1.25 });
    assert.deepEqual(peer.loadDocZoom('book:60'), { mode: 'page-fit' });
    if (storage) assert.equal(storage.length, 60);
  }
});
