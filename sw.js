/* راحة القلوب — service worker: app shell + offline audio */
var SHELL = 'rq-shell-v11';  // bump on every deploy so returning visitors get the new files
var AUDIO = 'rq-audio-v1';
var SHELL_FILES = [
  './',
  'index.html',
  'styles.css',
  'app.js',
  'catalog.json',
  'manifest.webmanifest',
  'fonts/amiri-400.woff2',
  'fonts/amiri-700.woff2',
  'fonts/cairo.woff2',
  'icons/icon-192.png',
  'icons/icon-512.png',
  'icons/apple-touch-icon.png'
];

self.addEventListener('install', function (e) {
  e.waitUntil(
    caches.open(SHELL).then(function (c) {
      // add one by one: a single failed file must never block the whole worker
      return Promise.all(SHELL_FILES.map(function (u) {
        return c.add(new Request(u, { cache: 'reload' })).catch(function () { return null; });
      }));
    }).then(function () { return self.skipWaiting(); })
  );
});

self.addEventListener('activate', function (e) {
  e.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(keys.map(function (k) {
        if (k !== SHELL && k !== AUDIO) return caches.delete(k);
      }));
    }).then(function () { return self.clients.claim(); })
  );
});

self.addEventListener('fetch', function (e) {
  var req = e.request;
  if (req.method !== 'GET') return;
  var url = new URL(req.url);

  // audio from Wikimedia Commons (or any media the page requests)
  if (url.hostname === 'upload.wikimedia.org' || req.destination === 'audio') {
    e.respondWith(audioResponse(req));
    return;
  }

  if (url.origin !== self.location.origin) return;

  if (req.mode === 'navigate') {
    // Launch must never wait on the network: an installed app that waits for a
    // hanging request is exactly what makes Android say "can't open app".
    // Serve the stored shell immediately, refresh it in the background.
    e.respondWith(
      caches.open(SHELL).then(function (c) {
        return c.match('index.html').then(function (hit) {
          var net = fetch(req).then(function (res) {
            if (res && res.ok && res.type === 'basic') c.put('index.html', res.clone());
            return res;
          }).catch(function () { return null; });
          return hit || net || offlinePage();
        });
      })
    );
    return;
  }

  e.respondWith(
    caches.match(req, { ignoreSearch: true }).then(function (hit) {
      if (hit) return hit;
      return fetch(req).then(function (res) {
        if (res.ok && res.type === 'basic') {
          var copy = res.clone();
          caches.open(SHELL).then(function (c) { c.put(req, copy); });
        }
        return res;
      });
    })
  );
});

/* Serve a saved surah from the audio cache, honouring Range requests so
   seeking works offline. Blob slices are lazy, so big files stay cheap. */
async function audioResponse(req) {
  var cache = await caches.open(AUDIO);
  var cached = await cache.match(req.url);
  if (!cached) return fetch(req);

  // A copy stored from a host without CORS is opaque: no headers to slice,
  // so hand the whole thing back and let the browser buffer it.
  if (cached.type === 'opaque' || cached.status === 0) return cached;

  var range = req.headers.get('range');
  if (!range) return cached;

  var blob = await cached.blob();
  var size = blob.size;
  var m = /bytes=(\d*)-(\d*)/.exec(range);
  var start = 0, end = size - 1;
  if (m) {
    if (m[1] === '' && m[2] !== '') {
      start = Math.max(0, size - parseInt(m[2], 10));
    } else {
      start = m[1] ? parseInt(m[1], 10) : 0;
      end = m[2] ? parseInt(m[2], 10) : size - 1;
    }
  }
  if (start > end || start >= size) {
    return new Response(null, { status: 416, headers: { 'Content-Range': 'bytes */' + size } });
  }
  end = Math.min(end, size - 1);
  var slice = blob.slice(start, end + 1, cached.headers.get('Content-Type') || 'audio/mpeg');
  return new Response(slice, {
    status: 206,
    statusText: 'Partial Content',
    headers: {
      'Content-Type': cached.headers.get('Content-Type') || 'audio/mpeg',
      'Content-Length': String(slice.size),
      'Content-Range': 'bytes ' + start + '-' + end + '/' + size,
      'Accept-Ranges': 'bytes'
    }
  });
}

/* Shown only if the app shell was never stored (for example the app was
   installed and opened before it ever finished loading once). */
function offlinePage() {
  var html = '<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<title>راحة القلوب</title><style>body{margin:0;min-height:100vh;display:grid;place-items:center;' +
    'background:#0B1512;color:#F2ECDD;font-family:system-ui,sans-serif;text-align:center;padding:24px}' +
    'h1{font-size:22px;color:#E4C983;margin:0 0 10px}p{color:#93A69B;line-height:1.8;font-size:14px;margin:0}' +
    '</style></head><body><div><h1>راحة القلوب</h1>' +
    '<p>لم يكتمل تحميل التطبيق بعد.<br>افتح التطبيق مرة واحدة مع اتصال بالإنترنت،<br>وسيعمل بعدها دون إنترنت.</p>' +
    '</div></body></html>';
  return new Response(html, { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8' } });
}
