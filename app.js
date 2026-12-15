/* راحة القلوب — Quran listening app (multi-reciter) */
(function () {
  'use strict';

  var AUDIO_CACHE = 'rq-audio-v1';
  var AUTO_CACHE_MAX = 40 * 1024 * 1024;
  var AR = '٠١٢٣٤٥٦٧٨٩';

  var $ = function (s) { return document.querySelector(s); };
  var audio = $('#audio');
  var listEl = $('#list');
  var playerEl = $('#player');
  var seekEl = $('#seek');

  var reciters = [];
  var rid = null;          // selected reciter id
  var catalog = [];        // surahs of the selected reciter
  var rows = {};           // n -> {li, dl, badge}
  var cachedKeys = new Set();   // "reciterId:surahNumber"
  var inflight = {};
  var cur = { rid: null, i: -1 };  // what is loaded in the player
  var lastSave = 0;

  function ar(n) { return String(n).replace(/\d/g, function (d) { return AR[+d]; }); }
  function pad(n) { return n < 10 ? '0' + n : String(n); }
  function fmt(s) {
    if (!isFinite(s) || s < 0) s = 0;
    return ar(Math.floor(s / 60)) + ':' + ar(pad(Math.floor(s % 60)));
  }
  function norm(s) {
    return s.replace(/[\u064B-\u0652\u0670\u0640]/g, '')
      .replace(/[\u0623\u0625\u0622\u0671]/g, '\u0627')
      .replace(/\u0649/g, '\u064A').replace(/\u0629/g, '\u0647')
      .replace(/[\u0624\u0626]/g, '\u0648').trim();
  }
  function toast(msg) {
    var t = $('#toast');
    t.textContent = msg;
    t.classList.add('on');
    clearTimeout(toast._t);
    toast._t = setTimeout(function () { t.classList.remove('on'); }, 2800);
  }
  function reciterById(id) {
    for (var i = 0; i < reciters.length; i++) if (reciters[i].id === id) return reciters[i];
    return null;
  }

  /* ---------------- reciter picker ---------------- */
  function buildPicker() {
    var box = $('#reciters');
    box.innerHTML = '';
    reciters.forEach(function (r) {
      var b = document.createElement('button');
      b.type = 'button';
      b.className = 'rec';
      b.dataset.r = r.id;
      b.setAttribute('role', 'tab');
      b.innerHTML = '<span class="rec-name">' + (r.short || r.name) + '</span><span class="rec-tag">' + r.tag + '</span>';
      box.appendChild(b);
    });
    box.addEventListener('click', function (e) {
      var b = e.target.closest('[data-r]');
      if (b && b.dataset.r !== rid) setReciter(b.dataset.r);
    });
  }

  function paintPicker() {
    [].forEach.call(document.querySelectorAll('.rec'), function (b) {
      var on = b.dataset.r === rid;
      b.classList.toggle('active', on);
      b.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    var r = reciterById(rid);
    $('#recNote').textContent = r ? r.note : '';
    var sub = $('#brandSub');
    if (sub && r) sub.textContent = 'تلاوات هادئة · ' + r.name;
    var missing = r && !r.surahs.some(function (s) { return s.n === 28; });
    var note = $('#missingNote');
    note.hidden = !missing;
    if (missing) note.textContent = 'سورة القصص غير متوفرة بصوت ' + r.name + '.';
  }

  function setReciter(id, silent) {
    rid = id;
    var r = reciterById(id);
    if (!r) return;
    catalog = r.surahs;
    try { localStorage.setItem('rq.rec', id); } catch (e) {}
    paintPicker();
    render(filter($('#q').value));
    updateBulk();
    if (!silent) toast(r.name);
  }

  /* ---------------- list ---------------- */
  function rowHTML(item) {
    var sub = (item.place === 'madinah' ? 'مدنية' : 'مكية') + ' · ' + ar(item.ayat) + ' آية';
    return '<button class="row" type="button" data-n="' + item.n + '">' +
      '<span class="num">' + ar(item.n) + '</span>' +
      '<span class="meta"><span class="name">' + item.ar + '</span>' +
      '<span class="sub"><span>' + sub + '</span><span class="badge-offline" hidden>' +
      '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 6 9 17l-5-5" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/></svg>' +
      'محفوظة</span></span></span></button>' +
      '<button class="dl" type="button" data-dl="' + item.n + '" aria-label="تحميل سورة ' + item.ar + '"></button>';
  }

  var DL_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3v11m0 0 4.2-4.2M12 14 7.8 9.8" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/><path d="M4.5 17.5v1.2A1.8 1.8 0 0 0 6.3 20.5h11.4a1.8 1.8 0 0 0 1.8-1.8v-1.2" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>';
  var DONE_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 6 9 17l-5-5" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>';

  function render(items) {
    var frag = document.createDocumentFragment();
    rows = {};
    items.forEach(function (item) {
      var li = document.createElement('li');
      li.className = 'item';
      li.innerHTML = rowHTML(item);
      var btn = li.querySelector('.dl');
      btn.innerHTML = DL_ICON;
      rows[item.n] = { li: li, dl: btn, badge: li.querySelector('.badge-offline') };
      frag.appendChild(li);
    });
    listEl.innerHTML = '';
    listEl.appendChild(frag);
    $('#empty').hidden = items.length > 0;
    Object.keys(rows).forEach(function (n) { paint(+n); });
  }

  function paint(n) {
    var r = rows[n];
    if (!r) return;
    var isCached = cachedKeys.has(rid + ':' + n);
    r.badge.hidden = !isCached;
    r.dl.classList.toggle('done', isCached);
    if (!r.dl.dataset.busy) r.dl.innerHTML = isCached ? DONE_ICON : DL_ICON;
    var isCur = cur.rid === rid && !!cur.item && cur.item.n === n;
    r.li.querySelector('.row').classList.toggle('playing', isCur && !audio.paused);
  }

  function filter(q) {
    q = norm(q || '');
    if (!q) return catalog;
    return catalog.filter(function (it) {
      return norm(it.ar).indexOf(q) > -1 || norm(it.en).toLowerCase().indexOf(q) > -1 || String(it.n) === q;
    });
  }

  /* ---------------- playback ---------------- */
  function indexOfN(n) {
    for (var i = 0; i < catalog.length; i++) if (catalog[i].n === n) return i;
    return -1;
  }

  function load(i, autoplay, rId) {
    var useRid = rId || rid;
    var list = reciterById(useRid).surahs;
    if (i < 0 || i >= list.length) return;
    var item = list[i];
    var r = reciterById(useRid);
    cur = { rid: useRid, i: i, list: list, item: item };
    playerEl.hidden = false;
    document.body.classList.add('player-on');
    requestAnimationFrame(function () { playerEl.classList.add('on'); });
    $('#pName').textContent = item.ar;
    $('#pSub').textContent = r.name + ' · ' + ar(item.n) + ' · ' + (item.place === 'madinah' ? 'مدنية' : 'مكية');
    seekEl.value = 0;
    seekEl.style.setProperty('--p', '0%');
    $('#tCur').textContent = fmt(0);
    $('#tDur').textContent = fmt(0);
    audio.src = item.url;
    audio.load();
    var saved = savedPos(useRid, item.n);
    if (saved > 10) {
      audio.addEventListener('loadedmetadata', function once() {
        audio.removeEventListener('loadedmetadata', once);
        if (saved < audio.duration - 12) { audio.currentTime = saved; toast('تم الرجوع إلى ' + fmt(saved)); }
      });
    }
    if (autoplay) play();
    setMediaSession(item, r);
    paintPlayerCache();
    paintAll();
    saveLast(true);
  }

  function play() {
    var p = audio.play();
    if (p && p.catch) p.catch(function () { toast('تعذّر التشغيل، تحقّق من الاتصال'); setPlayIcon(false); });
  }

  function setPlayIcon(playing) {
    $('#playIcon').innerHTML = playing
      ? '<rect x="7" y="5" width="3.6" height="14" rx="1.2" fill="currentColor"/><rect x="13.4" y="5" width="3.6" height="14" rx="1.2" fill="currentColor"/>'
      : '<path d="M8 5.5v13l11-6.5-11-6.5z" fill="currentColor"/>';
    $('#play').setAttribute('aria-label', playing ? 'إيقاف مؤقت' : 'تشغيل');
  }

  function paintAll() { Object.keys(rows).forEach(function (n) { paint(+n); }); }

  function posKey(r, n) { return r + ':' + n; }
  function savedPos(r, n) {
    try { return (JSON.parse(localStorage.getItem('rq.pos') || '{}'))[posKey(r, n)] || 0; }
    catch (e) { return 0; }
  }
  function saveLast(force) {
    if (cur.i < 0) return;
    var now = Date.now();
    if (!force && now - lastSave < 4000) return;
    lastSave = now;
    try {
      var all = JSON.parse(localStorage.getItem('rq.pos') || '{}');
      all[posKey(cur.rid, cur.item.n)] = Math.floor(audio.currentTime);
      localStorage.setItem('rq.pos', JSON.stringify(all));
      localStorage.setItem('rq.last', JSON.stringify({
        rid: cur.rid, n: cur.item.n, t: Math.floor(audio.currentTime), at: now
      }));
    } catch (e) {}
  }

  function setMediaSession(item, r) {
    if (!('mediaSession' in navigator)) return;
    try {
      navigator.mediaSession.metadata = new MediaMetadata({
        title: 'سورة ' + item.ar, artist: r.name, album: 'راحة القلوب'
      });
      navigator.mediaSession.setActionHandler('play', function () { play(); });
      navigator.mediaSession.setActionHandler('pause', function () { audio.pause(); });
      navigator.mediaSession.setActionHandler('previoustrack', function () { load(Math.max(cur.i - 1, 0), true, cur.rid); });
      navigator.mediaSession.setActionHandler('nexttrack', function () { load(Math.min(cur.i + 1, cur.list.length - 1), true, cur.rid); });
    } catch (e) {}
  }

  /* ---------------- offline cache ---------------- */
  function markCached(key, n) {
    cachedKeys.add(key);
    if (key.indexOf(rid + ':') === 0) paint(n);
    if (typeof updateBulk === 'function') updateBulk();
  }

  function cacheSurah(item, reciterId, onProgress) {
    var key = reciterId + ':' + item.n;
    if (cachedKeys.has(key)) return Promise.resolve(true);
    if (inflight[key]) return inflight[key];
    var p = (async function () {
      var cache = await caches.open(AUDIO_CACHE);
      if (await cache.match(item.url)) { markCached(key, item.n); return true; }
      if (navigator.storage && navigator.storage.estimate && item.bytes) {
        var est = await navigator.storage.estimate();
        if (est.quota && est.usage != null && (est.quota - est.usage) < item.bytes * 1.2) {
          throw new Error('المساحة غير كافية');
        }
      }
      var host = '';
      try { host = new URL(item.url).hostname; } catch (e) {}
      if (/islamic\.network$/.test(host)) {
        // this CDN sends no CORS header, so store an opaque copy instead
        await cache.put(item.url, await fetch(item.url, { mode: 'no-cors' }));
        markCached(key, item.n);
        return true;
      }
      var res;
      try {
        res = await fetch(item.url, { mode: 'cors' });
        if (!res.ok) throw new Error('http ' + res.status);
      } catch (e) {
        // no CORS header on this host: store an opaque copy, still plays offline
        res = await fetch(item.url, { mode: 'no-cors' });
        await cache.put(item.url, res);
        markCached(key, item.n);
        return true;
      }
      var total = Number(res.headers.get('Content-Length')) || item.bytes;
      var body = res.body, got = 0;
      if (body && typeof TransformStream !== 'undefined' && onProgress) {
        body = body.pipeThrough(new TransformStream({
          transform: function (chunk, ctrl) {
            got += chunk.length;
            onProgress(Math.min(1, got / total));
            ctrl.enqueue(chunk);
          }
        }));
      }
      var headers = new Headers();
      headers.set('Content-Type', res.headers.get('Content-Type') || 'audio/mpeg');
      headers.set('Content-Length', String(total));
      try {
        await cache.put(item.url, new Response(body, { status: 200, statusText: 'OK', headers: headers }));
      } catch (err) {
        await cache.add(item.url);
      }
      markCached(key, item.n);
      return true;
    })().then(function (v) { delete inflight[key]; return v; },
            function (e) { delete inflight[key]; throw e; });
    inflight[key] = p;
    return p;
  }

  function download(n, fromPlayer) {
    var reciterId = fromPlayer ? cur.rid : rid;
    var list = reciterById(reciterId).surahs;
    var item = null;
    for (var i = 0; i < list.length; i++) if (list[i].n === n) item = list[i];
    if (!item) return;
    var key = reciterId + ':' + n;
    var btn = fromPlayer ? $('#pCache') : (rows[n] && rows[n].dl);

    if (cachedKeys.has(key)) {
      if (confirm('حذف «' + item.ar + '» من التلاوات المحفوظة؟')) {
        caches.open(AUDIO_CACHE).then(function (c) { return c.delete(item.url); }).then(function () {
          cachedKeys.delete(key);
          if (reciterId === rid) paint(n);
          paintPlayerCache();
          toast('تم حذف التلاوة المحفوظة');
        });
      }
      return;
    }
    if (btn) { btn.dataset.busy = '1'; btn.innerHTML = '<span class="prog">…</span>'; }
    cacheSurah(item, reciterId, function (f) {
      if (btn) btn.innerHTML = '<span class="prog">' + ar(Math.round(f * 100)) + '٪</span>';
    }).then(function () {
      if (btn) delete btn.dataset.busy;
      if (reciterId === rid) paint(n);
      paintPlayerCache();
      toast('تم حفظ «' + item.ar + '» للاستماع دون إنترنت');
    }).catch(function (e) {
      if (btn) delete btn.dataset.busy;
      if (reciterId === rid) paint(n);
      paintPlayerCache();
      toast(e.message === 'المساحة غير كافية' ? 'لا توجد مساحة كافية على الجهاز' : 'تعذّر حفظ التلاوة');
    });
  }

  function paintPlayerCache() {
    if (cur.i < 0) return;
    var b = $('#pCache');
    var isCached = cachedKeys.has(cur.rid + ':' + cur.item.n);
    b.innerHTML = isCached ? DONE_ICON : DL_ICON;
    b.classList.toggle('done', isCached);
    b.setAttribute('aria-label', isCached ? 'السورة محفوظة للاستماع دون إنترنت' : 'تحميل السورة للاستماع دون إنترنت');
  }

  async function scanCache() {
    if (!('caches' in window)) return;
    var cache = await caches.open(AUDIO_CACHE);
    var jobs = [];
    reciters.forEach(function (r) {
      r.surahs.forEach(function (s) { jobs.push({ key: r.id + ':' + s.n, url: s.url, n: s.n, r: r.id }); });
    });
    async function worker() {
      while (jobs.length) {
        var j = jobs.shift();
        if (await cache.match(j.url)) cachedKeys.add(j.key);
      }
    }
    await Promise.all([worker(), worker(), worker(), worker(), worker(), worker()]);
    paintAll();
    paintPlayerCache();
  }



  /* ---------------- analytics (GoatCounter) ----------------
     No cookies, no personal data, no cross-site tracking.
     One pageview per app open, plus one play event per surah per session. */
  var GC_CODE = 'rahat-alqulub';
  function analyticsOn() {
    if (!GC_CODE) return false;
    if (navigator.doNotTrack === '1' || window.doNotTrack === '1' || navigator.msDoNotTrack === '1') return false;
    return true;
  }
  function analyticsInit() {
    if (!analyticsOn()) return;
    var s = document.createElement('script');
    s.async = true;
    s.src = 'https://gc.zgo.at/count.js';
    s.setAttribute('data-goatcounter', 'https://' + GC_CODE + '.goatcounter.com/count');
    document.head.appendChild(s);
  }
  function track(name) {
    if (!analyticsOn()) return;
    try { if (window.goatcounter && window.goatcounter.count) window.goatcounter.count({ path: name, event: true }); } catch (e) {}
  }
  function trackPlayOnce() {
    if (!cur || !cur.item) return;
    var n = cur.item.n;
    var key = 'rq.p.' + n;
    try { if (sessionStorage.getItem(key)) return; sessionStorage.setItem(key, '1'); } catch (e) { return; }
    var slug = String(cur.item.en || '').replace(/[^A-Za-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
    track('play/' + n + (slug ? '-' + slug : ''));
  }

  /* ---------------- offline queue ---------------- */
  var AUTO_BUDGET = 300 * 1024 * 1024;   // how much automatic saving may use
  var q = { items: [], busy: false, cancel: false, done: 0, total: 0 };

  function fmtSize(bytes) {
    if (!bytes) return '';
    var mb = bytes / 1048576;
    return mb >= 1024 ? ar((mb / 1024).toFixed(1)) + ' جيجا' : ar(Math.round(mb)) + ' ميجا';
  }
  function autoEnabled() {
    try { return localStorage.getItem('rq.auto') !== '0'; } catch (e) { return true; }
  }
  function netLooksFree() {
    var c = navigator.connection || navigator.mozConnection || navigator.webkitConnection;
    if (!c) return true;
    if (c.saveData) return false;
    if (c.type && c.type !== 'wifi' && c.type !== 'ethernet' && c.type !== 'unknown') return false;
    if (c.effectiveType && /^(slow-)?2g$/.test(c.effectiveType)) return false;
    return true;
  }
  async function freeSpace() {
    if (!navigator.storage || !navigator.storage.estimate) return AUTO_BUDGET;
    try {
      var est = await navigator.storage.estimate();
      if (!est.quota) return AUTO_BUDGET;
      return Math.max(0, (est.quota - (est.usage || 0)) * 0.5);
    } catch (e) { return AUTO_BUDGET; }
  }
  function missingSurahs() {
    return catalog.filter(function (s) { return !cachedKeys.has(rid + ':' + s.n); });
  }
  function updateBulk() {
    var miss = missingSurahs();
    var bytes = miss.reduce(function (a, s) { return a + (s.bytes || 0); }, 0);
    var btn = $('#bulkBtn'), note = $('#bulkSize');
    if (!miss.length) {
      btn.hidden = true;
      note.textContent = 'كل سور هذا القارئ محفوظة على الجهاز';
      return;
    }
    btn.hidden = false;
    btn.textContent = 'نزّل السور كلها';
    note.textContent = fmtSize(bytes) + ' · ' + ar(miss.length) + ' سورة غير محفوظة';
  }

  function paintBar(fileFrac) {
    var overall = q.total ? (q.done + (fileFrac || 0)) / q.total : 0;
    $('#dlFill').style.width = Math.round(overall * 100) + '%';
    $('#dlText').textContent = 'جارٍ الحفظ للاستماع دون إنترنت · ' + ar(Math.min(q.done + 1, q.total)) +
      ' / ' + ar(q.total) + ' · ' + ar(Math.round(overall * 100)) + '٪';
  }

  async function runQueue() {
    if (q.busy || !q.items.length) return;
    q.busy = true;
    q.cancel = false;
    q.done = 0;
    q.total = q.items.length;
    $('#dlbar').hidden = false;
    paintBar(0);
    for (var i = 0; i < q.items.length; i++) {
      if (q.cancel) break;
      var job = q.items[i];
      if (!navigator.onLine) { toast('انقطع الاتصال — توقّف الحفظ'); break; }
      try {
        await cacheSurah(job.surah, job.rid, function (f) { paintBar(f); });
      } catch (e) {
        toast(e.message === 'المساحة غير كافية' ? 'لا توجد مساحة كافية على الجهاز' : 'توقّف الحفظ');
        break;
      }
      q.done++;
      paintBar(0);
      if (job.rid === rid) paint(job.n);
    }
    q.busy = false;
    $('#dlbar').hidden = true;
    updateBulk();
    paintPlayerCache();
    if (!q.cancel && q.done === q.total && q.total > 0) toast('تم حفظ السور — تعمل الآن دون إنترنت');
  }

  async function startBulk(manual) {
    if (q.busy) { toast('هناك حفظ جارٍ بالفعل'); return; }
    var miss = missingSurahs();
    if (!miss.length) { toast('كل السور محفوظة بالفعل'); return; }
    var bytes = miss.reduce(function (a, s) { return a + (s.bytes || 0); }, 0);
    var space = await freeSpace();
    if (manual) {
      var msg = 'سيتم حفظ ' + ar(miss.length) + ' سورة بحجم ' + fmtSize(bytes) + ' على هذا الجهاز.';
      if (bytes > space) msg += '\nالمساحة المتاحة قد لا تكفي؛ سيُحفظ ما يكفي فقط.';
      msg += '\nهل تريد المتابعة؟';
      if (!confirm(msg)) return;
    } else {
      if (!netLooksFree()) return;
      var budget = Math.min(AUTO_BUDGET, space);
      var bySize = miss.slice().sort(function (a, b) { return (a.bytes || 0) - (b.bytes || 0); });
      var picked = [], acc = 0;
      for (var i = 0; i < bySize.length; i++) {
        if (acc + (bySize[i].bytes || 0) > budget) break;
        picked.push(bySize[i]);
        acc += bySize[i].bytes || 0;
      }
      if (!picked.length) return;
      q.items = picked.map(function (s) { return { rid: rid, n: s.n, surah: s }; });
      runQueue();
      return;
    }
    q.items = miss.map(function (s) { return { rid: rid, n: s.n, surah: s }; });
    runQueue();
  }

  function askedBefore() {
    try { return localStorage.getItem('rq.offlineAsked'); } catch (e) { return 'yes'; }
  }
  function askAboutOffline() {
    if (askedBefore()) return;
    if (q.busy) return;
    var miss = missingSurahs();
    if (!miss.length) return;
    // show exactly what one tap would fetch: smallest first, within the budget
    var bySize = miss.slice().sort(function (a, b) { return (a.bytes || 0) - (b.bytes || 0); });
    var picked = [], acc = 0;
    for (var i = 0; i < bySize.length; i++) {
      if (acc + (bySize[i].bytes || 0) > AUTO_BUDGET) break;
      picked.push(bySize[i]);
      acc += bySize[i].bytes || 0;
    }
    if (!picked.length) return;
    $('#askSub').textContent = 'سيُحمَّل ' + ar(picked.length) + ' سورة بحجم ' + fmtSize(acc) +
      '، ثم تكمل بقية السور وقتما تشاء. لن يبدأ أي تحميل قبل موافقتك.';
    $('#askCard').hidden = false;
  }

  /* ---------------- events ---------------- */
  listEl.addEventListener('click', function (e) {
    var dl = e.target.closest('[data-dl]');
    if (dl) { e.stopPropagation(); download(+dl.dataset.dl, false); return; }
    var row = e.target.closest('[data-n]');
    if (!row) return;
    var i = indexOfN(+row.dataset.n);
    if (i < 0) return;
    if (cur.rid === rid && i === cur.i) {
      if (audio.paused) play(); else audio.pause();
      return;
    }
    load(i, true);
  });

  $('#play').addEventListener('click', function () {
    if (cur.i < 0) { load(0, true); return; }
    if (audio.paused) play(); else audio.pause();
  });
  $('#next').addEventListener('click', function () {
    if (cur.i < 0) { load(0, true); return; }
    load(Math.min(cur.i + 1, cur.list.length - 1), true, cur.rid);
  });
  $('#prev').addEventListener('click', function () {
    if (audio.currentTime > 5) { audio.currentTime = 0; return; }
    load(Math.max(cur.i - 1, 0), true, cur.rid);
  });
  $('#pCache').addEventListener('click', function () { if (cur.item) download(cur.item.n, true); });

  audio.addEventListener('play', function () { setPlayIcon(true); paintAll(); });
  audio.addEventListener('pause', function () { setPlayIcon(false); paintAll(); saveLast(true); });
  audio.addEventListener('timeupdate', function () {
    if (audio.duration) {
      var p = (audio.currentTime / audio.duration) * 100;
      seekEl.value = Math.round(p * 10);
      seekEl.style.setProperty('--p', p + '%');
      $('#tCur').textContent = fmt(audio.currentTime);
      $('#tDur').textContent = fmt(audio.duration);
    }
    saveLast(false);
  });
  audio.addEventListener('playing', function () {
    $('#play').classList.remove('loading');
    trackPlayOnce();
    if (!cur.item) return;
    var item = cur.item;
    if (!cachedKeys.has(cur.rid + ':' + item.n) && item.bytes <= AUTO_CACHE_MAX && 'caches' in window) {
      cacheSurah(item, cur.rid, null).then(paintPlayerCache).catch(function () {});
    }
  });
  audio.addEventListener('waiting', function () { $('#play').classList.add('loading'); });
  audio.addEventListener('canplay', function () { $('#play').classList.remove('loading'); });
  audio.addEventListener('ended', function () {
    if (cur.i < cur.list.length - 1) load(cur.i + 1, true, cur.rid);
    else { setPlayIcon(false); paintAll(); }
  });
  audio.addEventListener('error', function () {
    $('#play').classList.remove('loading');
    if (audio.src) toast(navigator.onLine ? 'تعذّر تحميل التلاوة' : 'هذه السورة غير محفوظة على الجهاز');
  });

  seekEl.addEventListener('input', function () {
    if (audio.duration) {
      $('#tCur').textContent = fmt((seekEl.value / 1000) * audio.duration);
      seekEl.style.setProperty('--p', (seekEl.value / 10) + '%');
    }
  });
  seekEl.addEventListener('change', function () {
    if (audio.duration) audio.currentTime = (seekEl.value / 1000) * audio.duration;
  });

  $('#bulkBtn').addEventListener('click', function () { startBulk(true); });
  $('#askYes').addEventListener('click', function () {
    try { localStorage.setItem('rq.offlineAsked', 'yes'); } catch (e) {}
    $('#askCard').hidden = true;
    startBulk(false);
  });
  $('#askNo').addEventListener('click', function () {
    try { localStorage.setItem('rq.offlineAsked', 'no'); } catch (e) {}
    $('#askCard').hidden = true;
    toast('لن يُحمَّل شيء. يمكنك التحميل لاحقًا من زر «نزّل السور كلها»');
  });
  $('#dlCancel').addEventListener('click', function () { q.cancel = true; toast('تم إيقاف الحفظ'); });

  $('#q').addEventListener('input', function (e) {
    render(filter(e.target.value));
    if (cur.i > -1) paintAll();
  });

  window.addEventListener('pagehide', function () { saveLast(true); });
  document.addEventListener('visibilitychange', function () { if (document.hidden) saveLast(true); });
  window.addEventListener('online', function () { toast('عاد الاتصال'); });
  window.addEventListener('offline', function () { toast('أنت غير متصل — السور المحفوظة تعمل'); });

  /* ---------------- dialogs ---------------- */
  var about = $('#about');
  var sources = $('#sources');
  $('#aboutBtn').addEventListener('click', function () { about.showModal(); });
  $('#closeAbout').addEventListener('click', function () { about.close(); });
  $('#sourcesBtn').addEventListener('click', function () {
    var box = $('#sourcesList');
    if (!box.dataset.done) {
      box.innerHTML = reciters.map(function (r) {
        return '<div class="src"><h3>' + r.name + ' <span class="src-tag">' + r.tag + '</span></h3>' +
          '<p class="small">' + r.note + '</p>' +
          '<p class="small muted">المصدر: <a href="' + r.sourceUrl + '" target="_blank" rel="noopener">' + r.source + '</a></p></div>';
      }).join('');
      box.dataset.done = '1';
    }
    sources.showModal();
  });
  $('#closeSources').addEventListener('click', function () { sources.close(); });

  var c = navigator.connection || {};
  $('#autoNote').textContent = c.saveData
    ? 'وضع توفير البيانات مفعّل على جهازك؛ التحميل لا يبدأ إلا بضغطك.'
    : 'الحجم الكامل كبير، ولذلك يُقترح في البداية أصغر السور أولًا.';

  var deferred = null;
  window.addEventListener('beforeinstallprompt', function (e) {
    e.preventDefault();
    deferred = e;
    $('#installBtn').hidden = false;
    $('#installHelp').textContent = 'ثبّت التطبيق ليظهر كأيقونة على شاشتك الرئيسية.';
  });
  $('#installBtn').addEventListener('click', function () {
    if (!deferred) return;
    deferred.prompt();
    deferred.userChoice.then(function () { deferred = null; $('#installBtn').hidden = true; });
  });
  var standalone = window.matchMedia('(display-mode: standalone)').matches || navigator.standalone;
  if (standalone) {
    $('#installHelp').textContent = 'التطبيق مثبّت على جهازك.';
    $('#installBtn').hidden = true;
  } else if (/iphone|ipad|ipod/i.test(navigator.userAgent)) {
    $('#installHelp').textContent = 'من سفاري: زر المشاركة ⤴ ثم «إضافة إلى الشاشة الرئيسية».';
  } else if (/android/i.test(navigator.userAgent)) {
    $('#installHelp').textContent = 'من كروم: قائمة ⋮ ثم «إضافة إلى الشاشة الرئيسية» أو «تثبيت التطبيق».';
  }

  /* ---------------- boot ---------------- */
  function showResume() {
    try {
      var last = JSON.parse(localStorage.getItem('rq.last') || 'null');
      if (!last || !last.t || last.t < 15) return;
      var r = reciterById(last.rid);
      if (!r) return;
      var item = null;
      for (var i = 0; i < r.surahs.length; i++) if (r.surahs[i].n === last.n) item = r.surahs[i];
      if (!item) return;
      $('#resumeName').textContent = 'سورة ' + item.ar + ' · ' + r.name + ' · ' + fmt(last.t);
      $('#resume').hidden = false;
      $('#resumeBtn').addEventListener('click', function () {
        $('#resume').hidden = true;
        if (last.rid !== rid) setReciter(last.rid, true);
        load(indexOfN(last.n), true, last.rid);
      });
    } catch (e) {}
  }

  analyticsInit();

  fetch('catalog.json').then(function (r) { return r.json(); }).then(function (data) {
    reciters = data.reciters;
    buildPicker();
    var saved = null;
    try { saved = localStorage.getItem('rq.rec'); } catch (e) {}
    var fallback = reciters[0].id;
    for (var i = 0; i < reciters.length; i++) if (reciters[i]["default"]) fallback = reciters[i].id;
    setReciter(saved && reciterById(saved) ? saved : fallback, true);
    showResume();
    scanCache().then(function () { updateBulk(); setTimeout(askAboutOffline, 1200); });
    if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(function () {});
  }).catch(function () { toast('تعذّر تحميل قائمة السور'); });

  if ('serviceWorker' in navigator) {
    window.addEventListener('load', function () {
      navigator.serviceWorker.register('sw.js').catch(function () {});
    });
  }
})();
