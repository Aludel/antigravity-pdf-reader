/*
 * Classic-script topological blob: URL loader for the reader.
 *
 * Inside Antigravity the pane is served through the plugin:// proxy and a per-sidecar
 * gateway. The gateway authenticates with a cookie or the pane token, and the proxy
 * drops the cookie for requests that carry an Origin header, which module-script
 * requests always do: `<script type="module">` / `import()` of our files get 401 and
 * the pane stays blank. So fetch ES module sources with the pane token, rewrite
 * relative `./xxx.js` imports in topological order to blob: URLs, and import
 * them from blob: URLs. The optional graph pack uses the same path on demand.
 */
(function () {
  'use strict';

  var version = '';
  try {
    version = new URL(document.currentScript.src).searchParams.get('v') || '';
  } catch (e) {}

  // Keep in sync with main.mjs and server/mcp_server.py.
  var READER_PROTOCOL = 3;

  var MODULE_ORDER = [
    'bus.js',
    'state.js',
    'api.js',
    'md-math.js',
    'agent-beacon.js',
    'question-delivery.js',
    'tray.js',
    'ai-annot.js',
    'question.js',
    'notes-split.js',
    'page-groups.js',
    'pdf-export.js',
    'main.js',
  ];
  var GRAPH_MODULE_ORDER = [
    'knowledge-links.js', 'graph-ai.js',
    'knowledge-mastery.js', 'knowledge-link-ai.js',
    'book-index.js', 'knowledge.js',
  ];

  function fetchFn() {
    return window.sidecar && window.sidecar.fetch
      ? window.sidecar.fetch.bind(window.sidecar)
      : window.fetch.bind(window);
  }

  function get(path) {
    return fetchFn()(path, { method: 'GET' }).then(function (res) {
      if (!res.ok) throw new Error(path + ' → HTTP ' + res.status);
      return res.text();
    });
  }

  function getOptional(path) {
    return fetchFn()(path, { method: 'GET' }).then(function (res) {
      if (!res.ok) return null;
      return res.text();
    }).catch(function () {
      return null;
    });
  }

  function blobUrl(code) {
    return URL.createObjectURL(new Blob([code], { type: 'text/javascript' }));
  }

  function loadClassicScript(code) {
    return new Promise(function (resolve, reject) {
      var s = document.createElement('script');
      var u = blobUrl(code);
      s.src = u;
      s.onload = function () { URL.revokeObjectURL(u); resolve(); };
      s.onerror = function (err) { URL.revokeObjectURL(u); reject(err); };
      document.head.appendChild(s);
    });
  }

  function loadStyle(href) {
    return new Promise(function (resolve, reject) {
      var style = document.createElement('link');
      style.rel = 'stylesheet';
      style.href = href;
      style.onload = resolve;
      style.onerror = function () {
        style.remove();
        reject(new Error('Could not load ' + href));
      };
      document.head.appendChild(style);
    });
  }

  function rewriteImports(code, blobMap) {
    return code
      .replace(/(from\s+['"])\.\/([A-Za-z0-9_.-]+\.js)(['"])/g, function (m, pre, file, post) {
        var mapped = blobMap.get(file);
        return mapped ? pre + mapped + post : m;
      })
      .replace(/(import\s+['"])\.\/([A-Za-z0-9_.-]+\.js)(['"])/g, function (m, pre, file, post) {
        var mapped = blobMap.get(file);
        return mapped ? pre + mapped + post : m;
      });
  }

  function report(level, message, stack) {
    try {
      fetchFn()('/api/client-log', {
        method: 'POST',
        body: JSON.stringify({
          level: level,
          message: String(message).slice(0, 2000),
          stack: String(stack || '').slice(0, 4000),
          href: location.href.replace(/token=[^&]+/, 'token=…'),
        }),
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

  function verifyGateway() {
    return fetchFn()('/api/health', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
    }).then(function (res) {
      if (!res.ok) throw new Error('/api/health → HTTP ' + res.status);
      return res.json();
    }).then(function (info) {
      if (info && info.ok === true && info.gateway_protocol === READER_PROTOCOL) return;
      var zh = /^zh(?:-|$)/i.test(navigator.language || '');
      var standalone = window.__PDF_READER_STANDALONE__;
      throw new Error(standalone
        ? (zh ? '此标签页连接的是旧版阅读器。请先保存其他旧标签页中的编辑，再通过新版 Agent 重新打开 PDF。'
          : 'This tab is connected to an older reader. Save edits in any other old tabs, then reopen the PDF through the updated agent.')
        : (zh ? '阅读器和宿主版本不一致。请先保存其他窗口的编辑，再重启宿主并重新打开 PDF。'
          : 'The reader and host are running different versions. Save edits in other windows, restart the host, and reopen the PDF.'));
    });
  }

  var q = version ? ('?v=' + encodeURIComponent(version)) : '';
  verifyGateway().then(function () {
    return Promise.all([
      get('/vendor/pdfjs/build/pdf.min.mjs'),
      get('/vendor/pdfjs/web/pdf_viewer.mjs'),
      get('/vendor/pdfjs/build/pdf.worker.min.mjs'),
      get('/app.js' + q),
      getOptional('/vendor/katex/katex.min.js'),
    ].concat(MODULE_ORDER.map(function (name) {
      return get('/modules/' + name + q);
    })));
  }).then(function (src) {
    var pdfLibSrc = src[0];
    var pdfViewerSrc = src[1];
    var pdfWorkerSrc = src[2];
    var appSrc = src[3];
    var katexSrc = src[4];
    var modSources = src.slice(5);

    var katexReady = katexSrc ? loadClassicScript(katexSrc).catch(function () {}) : Promise.resolve();

    return katexReady.then(function () {
      var blobMap = new Map();
      for (var i = 0; i < MODULE_ORDER.length; i++) {
        var name = MODULE_ORDER[i];
        var rewritten = rewriteImports(modSources[i], blobMap);
        blobMap.set(name, blobUrl(rewritten));
      }

      var graphReady, graphStyle;
      window.__pdfReaderLoadKnowledge = function () {
        if (!graphReady) {
          var graphBlobs = new Map(blobMap);
          if (!graphStyle) {
            graphStyle = loadStyle('/knowledge.css' + q).catch(function (err) {
              graphStyle = null;
              throw err;
            });
          }
          graphReady = Promise.all([
            graphStyle,
            Promise.all(GRAPH_MODULE_ORDER.map(function (name) { return get('/modules/' + name + q); })),
          ]).then(function (assets) {
            for (var i = 0; i < GRAPH_MODULE_ORDER.length; i++) {
              graphBlobs.set(GRAPH_MODULE_ORDER[i], blobUrl(rewriteImports(assets[1][i], graphBlobs)));
            }
            return import(graphBlobs.get('knowledge.js'));
          }).catch(function (err) {
            graphReady = null;
            throw err;
          }).finally(function () {
            // Import creates module instances, so their source blobs aren't
            // needed after loading (or on a failed load that can be retried).
            for (var name of GRAPH_MODULE_ORDER) {
              if (graphBlobs.has(name)) URL.revokeObjectURL(graphBlobs.get(name));
            }
          });
        }
        return graphReady;
      };

      return import(blobUrl(pdfLibSrc)).then(function (lib) {
        globalThis.pdfjsLib = lib;
        return import(blobUrl(pdfViewerSrc));
      }).then(function (viewer) {
        globalThis.pdfjsViewer = viewer;
        globalThis.__pdfReaderWorkerUrl = blobUrl(pdfWorkerSrc);
        return import(blobMap.get('main.js'));
      }).then(function () {
        return import(blobUrl(appSrc));
      });
    });
  }).catch(showFatal);
})();
