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
  var READER_PROTOCOL = 4;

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
    'menus.js',
    'i18n.js',
    'prefs.js',
    'geometry.js',
    'quotes.js',
    'pdf-export.js',
    'main.js',
  ];
  var GRAPH_MODULE_ORDER = [
    'knowledge-links.js', 'graph-ai.js',
    'knowledge-mastery.js', 'knowledge-link-ai.js',
    'book-index.js', 'knowledge.js',
  ];
  var GRAPH_LOAD_TIMEOUT_MS = 12000;

  function fetchFn() {
    return window.sidecar && window.sidecar.fetch
      ? window.sidecar.fetch.bind(window.sidecar)
      : window.fetch.bind(window);
  }

  function get(path, signal, assertCurrent) {
    var opts = { method: 'GET' };
    if (signal) opts.signal = signal;
    return fetchFn()(path, opts).then(function (res) {
      if (assertCurrent) assertCurrent();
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
    var style = document.createElement('link');
    style.rel = 'stylesheet';
    style.media = 'not all'; // Load, but don't paint until the same attempt succeeds.
    style.href = href;
    var cancel;
    var ready = new Promise(function (resolve, reject) {
      cancel = function (err) {
        style.onload = style.onerror = null;
        style.remove();
        reject(err);
      };
      style.onload = function () {
        style.onload = style.onerror = null;
        resolve(style);
      };
      style.onerror = function () {
        cancel(new Error('Could not load ' + href));
      };
      document.head.appendChild(style);
    });
    return { ready: ready, cancel: cancel };
  }

  function loadGraphPack(blobMap, query) {
    // The local preload forwards RequestInit to browser fetch. Don't pass a
    // native AbortSignal to an embedded bridge that may serialize options.
    var nativeFetch = window.__PDF_READER_STANDALONE__ || !(window.sidecar && window.sidecar.fetch);
    var controller = nativeFetch && typeof AbortController === 'function' ? new AbortController() : null;
    var graphBlobs = new Map(blobMap);
    var timeout = new Error('Loading the knowledge map timed out.');
    var until = performance.now() + GRAPH_LOAD_TIMEOUT_MS;
    var timer, failure, stylesheet;

    function assertCurrent() {
      if (failure) throw failure;
      if (performance.now() >= until) throw timeout;
    }

    // Some host bridges ignore AbortSignal or never deliver a CSS load/error.
    // The deadline settles the attempt independently of those promises.
    var deadline = new Promise(function (_, reject) {
      timer = setTimeout(function () {
        failure = timeout;
        reject(timeout);
      }, GRAPH_LOAD_TIMEOUT_MS);
    });
    var loading = Promise.resolve().then(function () {
      assertCurrent();
      stylesheet = loadStyle('/knowledge.css' + query);
      var modules = GRAPH_MODULE_ORDER.map(function (name) {
        return Promise.resolve().then(function () {
          assertCurrent();
          return get('/modules/' + name + query, controller && controller.signal, assertCurrent);
        });
      });
      return Promise.all([stylesheet.ready, Promise.all(modules)]);
    }).then(function (assets) {
      assertCurrent();
      for (var i = 0; i < GRAPH_MODULE_ORDER.length; i++) {
        graphBlobs.set(GRAPH_MODULE_ORDER[i], blobUrl(rewriteImports(assets[1][i], graphBlobs)));
      }
      return import(graphBlobs.get('knowledge.js')).then(function (module) {
        return { module: module, sheet: assets[0] };
      });
    });
    return Promise.race([loading, deadline]).then(function (result) {
      assertCurrent();
      result.sheet.media = 'all';
      return result.module;
    }).catch(function (err) {
      failure = err;
      if (controller) controller.abort();
      if (stylesheet) stylesheet.cancel(err);
      stylesheet = null;
      throw err;
    }).finally(function () {
      clearTimeout(timer);
      // The loaded module instances don't need the source blobs after import.
      for (var name of GRAPH_MODULE_ORDER) {
        if (graphBlobs.has(name)) URL.revokeObjectURL(graphBlobs.get(name));
      }
      graphBlobs.clear();
    });
  }

  function rewriteImports(code, blobMap) {
    // app.js imports ./modules/name.js. The flat modules import ./name.js.
    return code.replace(/((?:from|import)\s+['"])\.\/(?:modules\/)?([A-Za-z0-9_.-]+\.js)(['"])/g,
      function (m, pre, file, post) {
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
    var zh = /^zh(?:-|$)/i.test(navigator.language || '');
    var h = document.createElement('h2');
    h.textContent = zh ? 'PDF 阅读器加载失败' : 'PDF Reader failed to load';
    var p = document.createElement('p');
    p.textContent = msg;
    var b = document.createElement('button');
    b.className = 'primary-btn';
    b.textContent = zh ? '重新加载' : 'Reload';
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

  var chatSupported = false;
  var orcaSupported = false;
  var defaultsSupported = false;
  function verifyGateway() {
    return fetchFn()('/api/health', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
    }).then(function (res) {
      if (!res.ok) throw new Error('/api/health → HTTP ' + res.status);
      return res.json();
    }).then(function (info) {
      if (info && info.ok === true && info.gateway_protocol === READER_PROTOCOL) {
        // A running gateway may serve updated assets without the new route.
        chatSupported = info.reader_chat === 1;
        orcaSupported = info.reader_orca === 1 && window.__PDF_READER_STANDALONE__ === true && window.top === window;
        defaultsSupported = orcaSupported && info.reader_orca_defaults === 1;
        return;
      }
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

      // Settings can read the local default without loading the selector.
      // The editor and chat share one adapter instance, including retries.
      function lazyModule(name) {
        var ready, attempt = 0;
        return function () {
          if (ready) return ready;
          var timer;
          var query = ++attempt === 1 ? q : q + (q ? '&' : '?') + 'chat_attempt=' + attempt;
          var timeout = new Promise(function (_, reject) {
            timer = setTimeout(function () { reject(new Error('Module load timed out')); }, 12000);
          });
          var load = get('/modules/' + name + query).then(function (code) {
            var url = blobUrl(rewriteImports(code, blobMap));
            return import(url).finally(function () { URL.revokeObjectURL(url); });
          });
          ready = Promise.race([load, timeout]).catch(function (error) {
            ready = null;
            throw error;
          }).finally(function () { clearTimeout(timer); });
          return ready;
        };
      }

      if (chatSupported) {
        var loadChat = lazyModule('reader-chat.js');
        if (orcaSupported) window.__pdfReaderLoadOrca = lazyModule('reader-orca.js');
        if (defaultsSupported) window.__pdfReaderLoadDefaults = lazyModule('reader-defaults.js');
        window.__pdfReaderLoadChat = function () {
          var host = window.sidecar && window.sidecar.conversationId && window.sidecar.agent
            && typeof window.sidecar.agent.sendMessage === 'function';
          var defaults = !host && defaultsSupported ? window.__pdfReaderLoadDefaults() : null;
          var orca = !host && orcaSupported ? window.__pdfReaderLoadOrca() : null;
          // Keep the old gateway's reviewed-copy fallback. A missing default
          // adapter must never silently route a configured question to MCP.
          if (orca && !defaults) orca = orca.catch(function () { return null; });
          return Promise.all([loadChat(), orca, defaults]);
        };
      }

      var graphReady, graphAttempt = 0;
      window.__pdfReaderLoadKnowledge = function () {
        if (!graphReady) {
          // A removed link can still have an HTTP request in progress. A
          // fresh URL lets an explicit retry bypass that hung connection.
          var query = ++graphAttempt === 1 ? q : q + (q ? '&' : '?') + 'graph_attempt=' + graphAttempt;
          graphReady = loadGraphPack(blobMap, query).catch(function (err) {
            graphReady = null;
            throw err;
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
        return import(blobUrl(rewriteImports(appSrc, blobMap)));
      });
    });
  }).catch(showFatal);
})();
