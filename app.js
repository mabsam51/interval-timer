/* Circuit Timer – UI, Zustandsautomat, Scheduler, Wake Lock */
(function () {
  'use strict';

  var T = window.CT.Timeline, A = window.CT.Audio;
  var $ = function (id) { return document.getElementById(id); };

  var LOOKAHEAD_MS = 3000;  // so weit voraus werden Signale auf der Audio-Uhr eingeplant
  var LATE_TOLERANCE_MS = 150; // Signale, die länger als das überfällig sind, werden verworfen

  /* ---------- Speicher ---------- */
  function load(k, d) { try { var v = localStorage.getItem(k); return v === null ? d : v; } catch (e) { return d; } }
  function save(k, v) { try { localStorage.setItem(k, String(v)); } catch (e) { /* Private Mode o. Ä. */ } }

  /* ---------- Elemente & Einstellungen ---------- */
  var workEl = $('work'), restEl = $('rest');

  function clampInt(v, fallback) {
    var raw = String(v).trim();
    if (raw === '') return fallback;
    var n = Math.round(Number(raw));
    if (!isFinite(n)) return fallback;
    return Math.min(600, Math.max(1, n));
  }
  var cfg = { work: clampInt(load('work', 20), 20), rest: clampInt(load('rest', 10), 10) };
  workEl.value = cfg.work; restEl.value = cfg.rest;

  function commitFields() {
    cfg.work = clampInt(workEl.value, cfg.work);
    cfg.rest = clampInt(restEl.value, cfg.rest);
    workEl.value = cfg.work; restEl.value = cfg.rest;
    save('work', cfg.work); save('rest', cfg.rest);
  }

  /* ---------- Zustand ---------- */
  var state = 'idle';        // idle | running | paused | stopped
  var tl = null;             // Zeitachse des aktuellen Durchlaufs
  var baseElapsed = 0;       // ms, die vor dem aktuellen Lauf-Segment verstrichen sind
  var segStart = 0;          // Date.now() zu Beginn des aktuellen Lauf-Segments
  var cursor = null;         // nächstes einzuplanendes Signal
  var startToneDue = false;
  var muted = load('mute', 'false') === 'true';
  var raf = 0;

  // Date.now() statt performance.now(): Letzteres steht auf iOS/Android still, solange das
  // Gerät schläft. Mit Date.now() stimmt die Zeit nach Display-Sperre/App-Wechsel sofort wieder.
  function elapsed() {
    return state === 'running' ? baseElapsed + Math.max(0, Date.now() - segStart) : baseElapsed;
  }

  /* ---------- Signal-Scheduler ---------- */
  function seek(nowE) {
    var p = tl.phaseAt(nowE);
    cursor = { n: p.n, list: tl.events(p.n), i: 0 };
    while (cursor.i < cursor.list.length && cursor.list[cursor.i].t < nowE - LATE_TOLERANCE_MS) cursor.i++;
  }
  function peek() {
    while (cursor.i >= cursor.list.length) {
      cursor.n++; cursor.list = tl.events(cursor.n); cursor.i = 0;
    }
    return cursor.list[cursor.i];
  }

  function pump() {
    if (state !== 'running' || !tl) return;
    if (!A.isRunning()) { A.resume(); return; }   // Kontext schläft -> aufwecken, Signale erst danach planen
    var nowE = elapsed();

    if (startToneDue) { startToneDue = false; A.play(tl.kind(0), 0); }

    var horizon = nowE + LOOKAHEAD_MS;
    for (var guard = 0; guard < 50; guard++) {
      var ev = peek();
      if (ev.t > horizon) break;
      cursor.i++;
      if (ev.t < nowE - LATE_TOLERANCE_MS) continue;               // verpasst (z. B. App im Hintergrund)
      A.play(ev.type === 'count' ? 'count' : ev.kind, Math.max(0, (ev.t - nowE) / 1000));
    }
  }

  /* ---------- Wake Lock ---------- */
  var lock = null, lockPending = false;
  function wakeNote(t) { $('wake').textContent = t; }

  async function wake() {
    if (state !== 'running' || document.hidden || lock || lockPending) return;
    if (!('wakeLock' in navigator)) {
      wakeNote('Display-Wachhalten wird hier nicht unterstützt – bitte Auto-Sperre in den Geräte-Einstellungen verlängern.');
      return;
    }
    lockPending = true;
    try {
      var l = await navigator.wakeLock.request('screen');
      if (state !== 'running' || document.hidden) { await l.release(); return; }
      lock = l;
      wakeNote('Display bleibt aktiv.');
      l.addEventListener('release', function () {
        if (lock === l) { lock = null; if (state === 'running') wakeNote('Display-Wachhalten wurde vom System beendet.'); }
      });
    } catch (e) {
      wakeNote('Display-Wachhalten derzeit nicht verfügbar.');
    } finally { lockPending = false; }
  }
  function releaseWake() {
    var l = lock; lock = null;
    if (l) l.release().catch(function () {});
    wakeNote('');
  }

  /* ---------- Anzeige ---------- */
  function snapshot() {
    if (!tl || state === 'idle') return { kind: 'rest', ms: clampInt(restEl.value, cfg.rest) * 1000, n: 0 };
    var p = tl.phaseAt(elapsed());
    return { kind: p.kind, ms: p.remaining, n: p.n };
  }

  var lastKey = '', lastN = null, lastSec = null;
  var STATUS = { idle: 'Bereit', running: 'Läuft', paused: 'Angehalten', stopped: 'Gestoppt' };

  function vibrate(p) { if (!muted && navigator.vibrate) { try { navigator.vibrate(p); } catch (e) { /* ignore */ } } }

  function render() {
    var s = snapshot(), secs = Math.ceil(s.ms / 1000);
    var warn = state === 'running' && secs >= 1 && secs <= T.COUNTDOWN_SECONDS;
    var running = state === 'running' || state === 'paused';
    var audioLost = state === 'running' && A.supported() && !A.isRunning();
    var hint = !A.supported() ? 'Kein Audio verfügbar – nur Anzeige/Vibration.'
      : audioLost ? 'Ton ist unterbrochen – bitte kurz auf den Bildschirm tippen.' : '';

    var key = [state, s.kind, secs, warn, muted, hint, cfg.work, cfg.rest].join('|');
    if (key !== lastKey) {
      lastKey = key;
      $('time').textContent = String(Math.floor(secs / 60)).padStart(2, '0') + ':' + String(secs % 60).padStart(2, '0');
      $('phase').textContent = s.kind === 'work' ? 'TRAINING' : 'PAUSE';
      $('display').className = s.kind + (warn ? ' warn' : '');
      $('status').textContent = STATUS[state];
      $('start').textContent = state === 'running' ? 'PAUSE' : state === 'paused' ? 'FORTSETZEN' : 'START';
      $('stop').disabled = !running;
      workEl.disabled = restEl.disabled = running;
      $('mute').setAttribute('aria-pressed', String(muted));
      $('mute').textContent = muted ? 'TON AUS' : 'MUTE';
      $('audiohint').textContent = hint;
    }

    // Vibration als zusätzliches Signal (Android; iOS unterstützt das nicht)
    if (state === 'running') {
      if (lastN !== null && s.n !== lastN) vibrate([150, 80, 150]);
      else if (lastSec !== null && secs !== lastSec && warn) vibrate(40);
      lastN = s.n; lastSec = secs;
    } else { lastN = lastSec = null; }
  }

  function frame() {
    render();
    raf = state === 'running' ? requestAnimationFrame(frame) : 0;
  }
  function startFrames() { if (!raf) raf = requestAnimationFrame(frame); }

  /* ---------- Aktionen ---------- */
  function begin() {
    commitFields();
    tl = T.create(cfg.rest * 1000, cfg.work * 1000, 'rest');   // beginnt mit PAUSE/Vorbereitung
    baseElapsed = 0; segStart = Date.now();
    state = 'running'; startToneDue = true;
    seek(0);
    A.startKeepAlive();
    wake(); startFrames(); render();
  }

  function pause() {
    baseElapsed = elapsed(); state = 'paused';
    A.cancel(); A.stopKeepAlive(); releaseWake(); render();
  }

  function resumeRun() {
    segStart = Date.now(); state = 'running';
    seek(baseElapsed);
    A.startKeepAlive();
    wake(); startFrames(); render();
  }

  function stop() {
    baseElapsed = elapsed(); state = 'stopped';
    A.cancel(); A.stopKeepAlive(); releaseWake(); render();
  }

  function reset() {
    state = 'idle'; tl = null; baseElapsed = 0; cursor = null; startToneDue = false;
    A.cancel(); A.stopKeepAlive(); releaseWake(); lastKey = ''; render();
  }

  $('start').addEventListener('click', function () {
    var unlocked = A.unlock();                 // synchron im Tap -> iOS/Android geben Audio frei
    if (state === 'running') pause();
    else if (state === 'paused') resumeRun();
    else begin();
    unlocked.then(pump);                       // sobald der Kontext läuft: erste Signale einplanen
  });
  $('stop').addEventListener('click', stop);
  $('reset').addEventListener('click', reset);

  $('mute').addEventListener('click', function () {
    muted = !muted; save('mute', muted);
    A.setMuted(muted);
    if (!muted) A.unlock().then(function () { if (state === 'running') { seek(elapsed()); pump(); } });
    render();
  });

  function onFieldChange() {
    commitFields();
    if (state === 'stopped') reset();
    else if (state === 'idle') { lastKey = ''; render(); }
  }
  workEl.addEventListener('change', onFieldChange);
  restEl.addEventListener('change', onFieldChange);
  restEl.addEventListener('input', function () { if (state === 'idle') render(); });

  /* ---------- Theme ---------- */
  function applyTheme(v, persist) {
    document.documentElement.classList.toggle('light', v === 'light');
    var m = document.querySelector('meta[name="theme-color"]');
    if (m) m.setAttribute('content', v === 'light' ? '#eef2f7' : '#101722');
    if (persist) save('theme', v);
  }
  var savedTheme = load('theme', '');
  applyTheme(savedTheme || (window.matchMedia && matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark'), false);
  $('theme').addEventListener('click', function () {
    applyTheme(document.documentElement.classList.contains('light') ? 'dark' : 'light', true);
  });

  /* ---------- Ton-Einstellungen ---------- */
  var volEl = $('volume'), modeEl = $('audiomode');
  volEl.value = clampInt(load('volume', 100), 100);
  modeEl.value = load('audiomode', 'mix') === 'priority' ? 'priority' : 'mix';
  A.setVolume(Number(volEl.value) / 100);
  A.setMode(modeEl.value);
  A.setMuted(muted);

  volEl.addEventListener('input', function () { A.setVolume(Number(volEl.value) / 100); });
  volEl.addEventListener('change', function () { save('volume', volEl.value); });
  modeEl.addEventListener('change', function () { A.setMode(modeEl.value); save('audiomode', modeEl.value); });

  var testMsgTimer = 0;
  $('test').addEventListener('click', function () {
    var msg = $('testmsg');
    clearTimeout(testMsgTimer);
    if (muted) { msg.textContent = 'Stumm ist aktiv – bitte zuerst „TON AUS“ deaktivieren.'; }
    else {
      msg.textContent = 'Signale: Countdown, Training, Pause …';
      A.unlock().then(function (ok) {
        if (!ok || !A.test()) msg.textContent = 'Kein Ton möglich – Stumm-Schalter / Lautstärke prüfen.';
      });
    }
    testMsgTimer = setTimeout(function () { msg.textContent = ''; }, 5000);
  });

  var isIOS = /iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  if (isIOS) $('iostip').hidden = false;

  /* ---------- Lebenszyklus: Rückkehr in die App, Unterbrechungen ---------- */
  function revive() {
    if (document.hidden) return;
    A.resume().then(pump);
    pump(); render(); wake();
    if (state === 'running') startFrames();
  }
  document.addEventListener('visibilitychange', revive);
  window.addEventListener('pageshow', revive);
  window.addEventListener('focus', revive);

  // Falls iOS den AudioContext nach Anruf/Siri/Musik-Wechsel auf 'interrupted' gesetzt hat und
  // resume() ohne Geste scheitert: jeder Tap auf den Bildschirm weckt ihn wieder auf.
  ['pointerdown', 'touchend', 'keydown'].forEach(function (ev) {
    document.addEventListener(ev, function () {
      if (state === 'running' && A.exists() && !A.isRunning()) A.unlock().then(pump);
    }, { passive: true });
  });
  A.onChange(function () { render(); if (state === 'running') pump(); });

  setInterval(pump, 200);
  applyTheme(document.documentElement.classList.contains('light') ? 'light' : 'dark', false);
  render();

  /* ---------- Service Worker ---------- */
  if ('serviceWorker' in navigator) {
    window.addEventListener('load', function () {
      navigator.serviceWorker.register('./sw.js').catch(function () {});
    });
  }
})();
