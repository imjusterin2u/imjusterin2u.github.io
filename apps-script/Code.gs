/**
 * Ms. Wold's Arcade — Apps Script hub
 *
 * Serves the Arcade and every game from imjusterin2u.github.io through Google,
 * so they still work when the school network blocks github.io.
 *
 * How it works: when someone opens a page, Google's servers fetch it from
 * GitHub Pages, build every script and stylesheet into one page, fix the links
 * between pages, and keep the result for 10 minutes. Edit your games on GitHub
 * as usual; changes show up here within 10 minutes (add ?refresh=1 to see them
 * right away).
 *
 * Links:   …/exec                    → the Arcade
 *          …/exec/Mychessboard       → a game (use the repo name)
 *          …/exec/WRSWordDNALab/versus.html?room=1234 → any page of a game
 */

var SITE = 'https://imjusterin2u.github.io/';
var CACHE_SECONDS = 600;
var BUILD_VERSION = 'v1';

function doGet(e) {
  e = e || {};
  var params = e.parameter || {};
  var path = String(e.pathInfo || '').replace(/^\/+|\/+$/g, '');
  var segs = path ? path.split('/') : [];
  var repo = '', page = 'index.html';
  if (segs.length && segs[0].indexOf('.') === -1) { repo = segs.shift(); }
  if (segs.length) page = segs.join('/');
  if (!/\.[a-z0-9]+$/i.test(page)) page = page.replace(/\/?$/, '/') + 'index.html';
  page = page.replace(/^\/+/, '');

  var pageUrl = SITE + (repo ? repo + '/' : '') + page;
  var exec = ScriptApp.getService().getUrl();
  var query = stripRefresh_(e.queryString || '');

  var built;
  try {
    built = getBuilt_(pageUrl, exec, params.refresh === '1');
  } catch (err) {
    return errorPage_(repo, page, err);
  }

  var app = {
    exec: exec, site: SITE, repo: repo, page: page, query: query,
    self: exec + '/' + (repo ? repo + '/' : '') + page
  };
  var html = built.html.replace('<!--APP-SHIM-->', shim_(app));
  return HtmlService.createHtmlOutput(html)
    .setTitle(built.title || "Ms. Wold's Arcade")
    .addMetaTag('viewport', 'width=device-width, initial-scale=1, viewport-fit=cover')
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);
}

/* ---------------- Caching ---------------- */

function getBuilt_(pageUrl, exec, refresh) {
  var cache = CacheService.getScriptCache();
  var key = BUILD_VERSION + '|' + pageUrl;
  if (!refresh) {
    var hit = cacheGet_(cache, key);
    if (hit) return JSON.parse(hit);
  }
  var built = buildPage_(pageUrl, exec);
  try { cachePut_(cache, key, JSON.stringify(built)); } catch (err) {}
  return built;
}

// Cache values are limited to 100 KB, so long pages are stored in 25,000-character pieces.
function cachePut_(cache, key, value) {
  var size = 25000, parts = {}, n = Math.ceil(value.length / size);
  for (var i = 0; i < n; i++) parts[key + '#' + i] = value.substr(i * size, size);
  parts[key] = String(n);
  cache.putAll(parts, CACHE_SECONDS);
}
function cacheGet_(cache, key) {
  var n = cache.get(key);
  if (!n) return null;
  var keys = [];
  for (var i = 0; i < Number(n); i++) keys.push(key + '#' + i);
  var got = cache.getAll(keys), out = '';
  for (var j = 0; j < keys.length; j++) { if (got[keys[j]] == null) return null; out += got[keys[j]]; }
  return out;
}

/* ---------------- Fetching ---------------- */

function fetchText_(url) {
  var res = UrlFetchApp.fetch(url, { muteHttpExceptions: true, followRedirects: true });
  if (res.getResponseCode() !== 200) throw new Error('Could not load ' + url + ' (' + res.getResponseCode() + ')');
  return res.getContentText('UTF-8');
}
function fetchAllText_(urls) {
  if (!urls.length) return [];
  var reqs = urls.map(function (u) { return { url: u, muteHttpExceptions: true, followRedirects: true }; });
  return UrlFetchApp.fetchAll(reqs).map(function (res, i) {
    if (res.getResponseCode() !== 200) throw new Error('Could not load ' + urls[i] + ' (' + res.getResponseCode() + ')');
    return res.getContentText('UTF-8');
  });
}
function isLocal_(ref) {
  return ref && !/^(?:[a-z][a-z0-9+.-]*:|\/\/|#)/i.test(ref);
}
function isLocalImport_(spec) { return /^\.{0,2}\//.test(spec); }
function resolve_(ref, base) {
  if (/^https?:\/\//i.test(ref)) return ref;
  var origin = base.match(/^https?:\/\/[^\/]+/)[0];
  var dir = ref.charAt(0) === '/' ? '' : base.replace(/[?#].*$/, '').replace(/[^\/]*$/, '');
  var path = (ref.charAt(0) === '/' ? ref : dir.replace(origin, '') + ref);
  var query = '';
  var q = path.search(/[?#]/);
  if (q !== -1) { query = path.slice(q); path = path.slice(0, q); }
  var out = [];
  path.split('/').forEach(function (s, i, a) {
    if (s === '..') out.pop();
    else if (s !== '.' && (s !== '' || i === 0 || i === a.length - 1)) out.push(s);
  });
  return origin + out.join('/') + query;
}
function noQuery_(url) { return url.replace(/[?#].*$/, ''); }

/* ---------------- Building ---------------- */

function buildPage_(pageUrl, exec) {
  var html = fetchText_(pageUrl);
  var title = ((html.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1] || '').trim();

  // 1. Stylesheets
  var cssRe = /<link\b[^>]*\brel=["']?stylesheet["']?[^>]*>/gi;
  var cssTags = (html.match(cssRe) || []).filter(function (t) { return isLocal_(attr_(t, 'href')); });
  var cssUrls = cssTags.map(function (t) { return noQuery_(resolve_(attr_(t, 'href'), pageUrl)); });
  var cssText = fetchAllText_(cssUrls);
  cssTags.forEach(function (t, i) { html = html.split(t).join('<style>\n' + cssText[i] + '\n</style>'); });

  // 2. Classic scripts with a local src
  var srcRe = /<script\b[^>]*\bsrc=["']?[^"'\s>]+["']?[^>]*>\s*<\/script>/gi;
  var srcTags = (html.match(srcRe) || []).filter(function (t) { return isLocal_(attr_(t, 'src')); });
  var srcUrls = srcTags.map(function (t) { return noQuery_(resolve_(attr_(t, 'src'), pageUrl)); });
  var srcText = fetchAllText_(srcUrls);
  var modules = {};
  srcTags.forEach(function (t, i) {
    var isModule = /\btype=["']?module/i.test(t);
    var code = srcText[i];
    if (isModule) code = rewriteImports_(code, srcUrls[i], modules);
    else code = inlineWorkers_(code, pageUrl);
    var open = isModule ? '<script type="module">' : '<script>';
    html = html.split(t).join(open + '\n' + safeScript_(code) + '\n</script>');
  });

  // 3. Inline module scripts: their local imports
  html = html.replace(/(<script\b[^>]*\btype=["']?module["']?[^>]*>)([\s\S]*?)(<\/script>)/gi, function (m, open, code, close) {
    return open + rewriteImports_(code, pageUrl, modules) + close;
  });
  // ...and workers in inline classic scripts
  html = html.replace(/(<script\b(?![^>]*\btype=["']?(?:module|importmap|text\/plain))[^>]*>)([\s\S]*?)(<\/script>)/gi, function (m, open, code, close) {
    return open + inlineWorkers_(code, pageUrl) + close;
  });

  // 4. Import map for local modules, before the first module script
  var keys = Object.keys(modules);
  if (keys.length) {
    var imports = {};
    keys.forEach(function (k) {
      imports[k] = 'data:text/javascript;base64,' + Utilities.base64Encode(fixPaths_(modules[k], exec), Utilities.Charset.UTF_8);
    });
    var map = '<script type="importmap">' + JSON.stringify({ imports: imports }) + '</script>';
    var first = html.search(/<script\b[^>]*\btype=["']?module/i);
    html = html.slice(0, first) + map + '\n' + html.slice(first);
  }

  // 5. Links between pages
  html = fixPaths_(html, exec);

  // 6. Room for the per-request helper, first thing in <head>
  if (/<head\b[^>]*>/i.test(html)) html = html.replace(/<head\b[^>]*>/i, function (h) { return h + '<!--APP-SHIM-->'; });
  else html = '<!--APP-SHIM-->' + html;

  return { html: html, title: title };
}

function attr_(tag, name) {
  var m = tag.match(new RegExp('\\b' + name + '\\s*=\\s*(?:"([^"]*)"|\'([^\']*)\'|([^\\s>]+))', 'i'));
  return m ? (m[1] || m[2] || m[3] || '') : '';
}
function safeScript_(code) { return code.replace(/<\/script/gi, '<\\/script'); }

// import x from './a.js'  →  import x from '@app/https://…/a.js', with the files saved for the import map
function rewriteImports_(code, baseUrl, modules) {
  var re = /(\bimport\s*(?:[\w*{}\s,$]+?\s*from\s*)?|\bexport\s*(?:\*|\{[^}]*\})\s*from\s*|\bimport\s*\(\s*)(['"])([^'"]+)\2/g;
  var found = [];
  code.replace(re, function (m, pre, q, spec) { if (isLocalImport_(spec)) found.push(noQuery_(resolve_(spec, baseUrl))); return m; });
  var todo = found.filter(function (u, i) { return found.indexOf(u) === i && !modules['@app/' + u]; });
  var texts = fetchAllText_(todo);
  todo.forEach(function (u) { modules['@app/' + u] = ''; });
  todo.forEach(function (u, i) { modules['@app/' + u] = rewriteImports_(texts[i], u, modules); });
  return code.replace(re, function (m, pre, q, spec) {
    return isLocalImport_(spec) ? pre + q + '@app/' + noQuery_(resolve_(spec, baseUrl)) + q : m;
  });
}

// new Worker('engine-worker.js') → a worker built from the file's text
function inlineWorkers_(code, baseUrl) {
  return code.replace(/new\s+Worker\(\s*(['"])([^'"]+)\1\s*\)/g, function (m, q, ref) {
    if (!isLocal_(ref)) return m;
    var url = noQuery_(resolve_(ref, baseUrl));
    var src = fetchText_(url).replace(/importScripts\(([^)]*)\);?/g, function (im, args) {
      var parts = args.match(/(['"])([^'"]+)\1/g) || [];
      return parts.map(function (p) {
        var r = p.slice(1, -1);
        return isLocal_(r) ? fetchText_(noQuery_(resolve_(r, url))) : 'importScripts(' + p + ');';
      }).join('\n');
    });
    return 'new Worker(URL.createObjectURL(new Blob([' + JSON.stringify(src).replace(/<\/script/gi, '<\\/script') + '],{type:"text/javascript"})))';
  });
}

// Point links at this web app instead of github.io, and send page changes through the helper.
function fixPaths_(text, exec) {
  return text
    .split(SITE).join(exec + '/')
    .replace(/\$\{\s*(?:window\.)?location\.origin\s*\}\s*\$\{\s*(?:window\.)?location\.pathname\s*\}/g, '${__APP.self}')
    .replace(/(?<![\w$.])(?:window\.)?location\.origin\s*\+\s*(?:window\.)?location\.pathname/g, '__APP.self')
    .replace(/(?<![\w$.])(?:window\.|document\.)?location\.href\s*=(?!=)/g, '__APP.go=')
    .replace(/(?<![\w$.])(?:window\.|document\.)?location\.(?:replace|assign)\s*\(/g, '__APP.nav(')
    .replace(/(?<![\w$.])(?:window\.|document\.)?location\.reload\s*\(/g, '__APP.reload(')
    .replace(/(?<![\\]|\b(?:href|src|action)\s*=\s*)(['"`])((?:\.\/)?[\w-]+\.html(?:[?#][^'"`\n]*)?)\1/g, '__APP.u($1$2$1)');
}

/* ---------------- Per-request helper (runs first on every page) ---------------- */

function shim_(app) {
  var js = function (APP) {
    var fake = APP.site + (APP.repo ? APP.repo + '/' : '') + APP.page;
    function toExec(abs) {
      if (abs.indexOf(APP.site) === 0) return APP.exec + '/' + abs.slice(APP.site.length);
      return abs;
    }
    function u(ref) {
      ref = String(ref);
      if (ref.indexOf(APP.exec) === 0) return ref;
      try { return toExec(new URL(ref, fake).href); } catch (e) { return ref; }
    }
    function top(url) {
      try { window.top.location.href = url; } catch (e) { window.open(url, '_top'); }
    }
    APP.u = u;
    APP.nav = function (url) { top(u(url)); };
    APP.reload = function () { top(APP.self + location.search + location.hash); };
    Object.defineProperty(APP, 'go', { set: function (v) { APP.nav(v); }, get: function () { return location.href; } });
    window.__APP = APP;

    // The game sees its own ?query, as it would on GitHub Pages
    try { history.replaceState(history.state, '', location.pathname + (APP.query ? '?' + APP.query : '')); } catch (e) {}

    // Links to other pages open in the whole tab, not inside this frame
    document.addEventListener('click', function (ev) {
      var a = ev.target && ev.target.closest && ev.target.closest('a[href]');
      if (!a || ev.defaultPrevented) return;
      var raw = a.getAttribute('href') || '';
      if (!raw || raw.charAt(0) === '#' || /^(?:javascript|mailto|tel|blob|data):/i.test(raw)) return;
      var dest = u(raw);
      if (dest.indexOf(APP.exec) !== 0 && a.target !== '_blank') { a.target = '_top'; return; }
      ev.preventDefault();
      if (a.target === '_blank') window.open(dest, '_blank'); else top(dest);
    }, true);

    var open = window.open;
    window.open = function (url, name, feat) {
      return open.call(window, url ? u(url) : url, name, feat);
    };

    // "Back to Arcade" button on every game page.
    // Tap it to go back; drag it if it covers something (its spot is remembered per game).
    if (APP.repo) {
      var addButton = function () {
        if (document.getElementById('__arcadeBtn')) return;
        var key = '__arcadeBtnPos:' + APP.repo, pos = null;
        try { pos = JSON.parse(localStorage.getItem(key) || 'null'); } catch (e) {}
        var b = document.createElement('button');
        b.id = '__arcadeBtn';
        b.type = 'button';
        b.title = 'Back to the Arcade (drag to move)';
        b.setAttribute('aria-label', 'Back to the Arcade');
        b.textContent = '🕹️';
        b.style.cssText = 'position:fixed;z-index:2147483647;width:44px;height:44px;padding:0;display:flex;' +
          'align-items:center;justify-content:center;font-size:22px;line-height:1;border:2px solid rgba(255,255,255,.9);' +
          'border-radius:50%;background:rgba(20,24,48,.85);color:#fff;cursor:grab;box-shadow:0 2px 10px rgba(0,0,0,.35);' +
          'opacity:.85;touch-action:none;user-select:none;-webkit-user-select:none;-webkit-tap-highlight-color:transparent';
        function place(x, y) {
          x = Math.max(4, Math.min(window.innerWidth - 48, x));
          y = Math.max(4, Math.min(window.innerHeight - 48, y));
          b.style.left = x + 'px'; b.style.top = y + 'px';
        }
        function home() { return pos ? [pos.x * window.innerWidth, pos.y * window.innerHeight] : [12, window.innerHeight - 56]; }
        place.apply(null, home());
        window.addEventListener('resize', function () { place.apply(null, home()); });

        var drag = null;
        b.addEventListener('pointerdown', function (ev) {
          ev.stopPropagation(); ev.preventDefault();
          var r = b.getBoundingClientRect();
          drag = { id: ev.pointerId, sx: ev.clientX, sy: ev.clientY, ox: r.left, oy: r.top, moved: false };
          try { b.setPointerCapture(ev.pointerId); } catch (e) {}
        }, true);
        b.addEventListener('pointermove', function (ev) {
          if (!drag || ev.pointerId !== drag.id) return;
          ev.stopPropagation();
          var dx = ev.clientX - drag.sx, dy = ev.clientY - drag.sy;
          if (!drag.moved && Math.abs(dx) + Math.abs(dy) < 8) return;
          drag.moved = true; b.style.cursor = 'grabbing';
          place(drag.ox + dx, drag.oy + dy);
        }, true);
        b.addEventListener('pointerup', function (ev) {
          if (!drag || ev.pointerId !== drag.id) return;
          ev.stopPropagation();
          var moved = drag.moved; drag = null; b.style.cursor = 'grab';
          if (moved) {
            var r = b.getBoundingClientRect();
            pos = { x: r.left / window.innerWidth, y: r.top / window.innerHeight };
            try { localStorage.setItem(key, JSON.stringify(pos)); } catch (e) {}
          } else {
            top(APP.exec);
          }
        }, true);
        b.addEventListener('pointercancel', function () { drag = null; }, true);
        ['mousedown', 'touchstart', 'click', 'keydown'].forEach(function (t) {
          b.addEventListener(t, function (ev) { ev.stopPropagation(); }, true);
        });
        b.addEventListener('keydown', function (ev) { if (ev.key === 'Enter' || ev.key === ' ') top(APP.exec); });
        document.body.appendChild(b);
      };
      if (document.body) addButton(); else document.addEventListener('DOMContentLoaded', addButton);
    }
  };
  return '<script>(' + js.toString() + ')(' + JSON.stringify(app).replace(/</g, '\\u003c') + ');</script>';
}

/* ---------------- Helpers ---------------- */

function stripRefresh_(qs) {
  return String(qs).split('&').filter(function (p) { return p && p.indexOf('refresh=') !== 0; }).join('&');
}

function errorPage_(repo, page, err) {
  var esc = function (s) { return String(s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); };
  var exec = ScriptApp.getService().getUrl();
  return HtmlService.createHtmlOutput(
    '<div style="font:18px system-ui;max-width:560px;margin:60px auto;padding:0 16px;text-align:center">' +
    '<h1>Couldn’t open that page</h1><p>' + esc((repo ? repo + '/' : '') + page) + '</p>' +
    '<p style="color:#666;font-size:15px">' + esc(err && err.message || err) + '</p>' +
    '<p><a href="' + esc(exec) + '" target="_top">Back to the Arcade</a></p></div>'
  ).setTitle('Not found').setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);
}
