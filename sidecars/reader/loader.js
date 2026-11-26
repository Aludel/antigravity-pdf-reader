/*
 * Classic-script loader for the reader.
 *
 * Inside Antigravity the pane is served through the plugin:// proxy and a per-sidecar
 * gateway. The gateway authenticates with a cookie or the pane token, and the proxy
 * drops the cookie for requests that carry an Origin header, which module-script
 * requests always do: `<script type="module">` / `import()` of our files get 401 and
 * the pane stays blank. So fetch the ES module sources with the pane token and import
 * them from blob: URLs, which never touch the network.
 */
(function () {
  'use strict';

  var version = '';
  try {
    version = new URL(document.currentScript.src).searchParams.get('v') || '';
  } catch (e) {}

  function get(path) {
    var f = window.sidecar && window.sidecar.fetch ? window.sidecar.fetch.bind(window.sidecar) : window.fetch.bind(window);
    return f(path, { method: 'GET' }).then(function (res) {
      if (!res.ok) throw new Error(path + ' → HTTP ' + res.status);
      return res.text();
    });
  }

  function blobUrl(code) {
    return URL.createObjectURL(new Blob([code], { type: 'text/javascript' }));
  }

  function report(level, message, stack) {
    try {
      var f = window.sidecar && window.sidecar.fetch ? window.sidecar.fetch.bind(window.sidecar) : window.fetch.bind(window);
      f('/api/client-log', {
        method: 'POST',
        body: JSON.stringify({ level: level, message: String(message).slice(0, 2000), stack: String(stack || '').slice(0, 4000), href: location.href.replace(/token=[^&]+/, 'token=…') }),
      }).catch(function () {});
    } catch (e) {}
  }
  window.__pdfReaderReport = report;

  function showFatal(err) {
    var msg = err && err.message ? err.message : String(err);
    report('error', 'loader: ' + msg, err && err.stack);
    var box = document.getElementById('empty');
    if (!box) return;
    box.classList.remove('hidden');
    box.innerHTML = '';
    var card = document.createElement('div');
    card.className = 'empty-card';
    var h = document.createElement('h2');
    h.textContent = 'PDF Reader failed to load';
    var p = document.createElement('p');
    p.textContent = msg;
    var b = document.createElement('button');
    b.className = 'primary-btn';
    b.textContent = 'Reload';
    b.onclick = function () { location.reload(); };
    card.appendChild(h);
    card.appendChild(p);
    card.appendChild(b);
    box.appendChild(card);
  }

  window.addEventListener('error', function (e) {
    report('error', e.message || 'error', e.error && e.error.stack);
  });
  window.addEventListener('unhandledrejection', function (e) {
    var r = e.reason;
    report('error', 'unhandledrejection: ' + (r && r.message ? r.message : String(r)), r && r.stack);
  });

  Promise.all([
    get('/vendor/pdfjs/build/pdf.min.mjs'),
    get('/vendor/pdfjs/web/pdf_viewer.mjs'),
    get('/vendor/pdfjs/build/pdf.worker.min.mjs'),
    get('/app.js?v=' + encodeURIComponent(version)),
  ]).then(function (src) {
    return import(blobUrl(src[0])).then(function (lib) {
      globalThis.pdfjsLib = lib;
      return import(blobUrl(src[1]));
    }).then(function (viewer) {
      globalThis.pdfjsViewer = viewer;
      globalThis.__pdfReaderWorkerUrl = blobUrl(src[2]);
      return import(blobUrl(src[3]));
    });
  }).catch(showFatal);
})();
