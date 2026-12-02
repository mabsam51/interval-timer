/*
 * Circuit Timer – Audio-Engine (Web Audio API)
 *
 * Ziele:
 *  - Signale werden auf der Audio-Uhr (ctx.currentTime) vorausgeplant, nicht aus einem
 *    ungenauen setInterval heraus abgefeuert.
 *  - Der AudioContext wird beim ersten Tap entsperrt und bei Rückkehr in die App /
 *    nach Unterbrechungen (Anruf, Siri, anderer Audio-Stream) wieder aufgeweckt.
 *  - Signalformen liegen bei ca. 1–2,5 kHz (dort ist das Ohr empfindlich und Musik hat
 *    weniger Energie als im Bassbereich), sind obertonreich und laufen durch einen Limiter.
 *
 * Wichtig zu Apple Music / iOS:
 *  - Echtes Ducking (fremde Musik leiser machen) ist im Web nicht möglich. Safari kennt
 *    nur "audioSession.type"; auf iOS landet 'transient' in der Praxis bei der Kategorie
 *    "Ambient" = mischt mit der Musik, wird aber vom Stumm-Schalter stummgeschaltet.
 *  - 'playback' ignoriert den Stumm-Schalter, ist aber exklusiv und kann Apple Music pausieren.
 */
(function (root) {
  'use strict';

  var ctx = null, master = null, limiter = null, bus = null, keep = null;
  var muted = false, volume = 1, mode = 'mix';
  var listeners = [];

  // Signalformen: f = Frequenz (Hz), at = Startversatz (s), d = Dauer (s)
  var SIGNALS = {
    // Countdown 3-2-1: ein kurzer, heller Piep
    count: [{ f: 1760, at: 0, d: 0.16 }],
    // Wechsel zu TRAINING: aufsteigende Dreiklang-Figur ("Los!")
    work: [
      { f: 1319, at: 0.00, d: 0.14 },
      { f: 1760, at: 0.17, d: 0.14 },
      { f: 2349, at: 0.34, d: 0.38 }
    ],
    // Wechsel zu PAUSE: zwei absteigende, längere Töne ("Stopp")
    rest: [
      { f: 1568, at: 0.00, d: 0.28 },
      { f: 1047, at: 0.32, d: 0.46 }
    ]
  };

  function emit() {
    var running = isRunning();
    listeners.forEach(function (fn) { try { fn(running, ctx && ctx.state); } catch (e) { /* ignore */ } });
  }

  // Audio-Session-Typ (Safari/iOS 16.4+). In anderen Browsern gibt es das nicht -> no-op.
  function applySessionType() {
    try {
      if (navigator.audioSession) {
        navigator.audioSession.type = mode === 'priority' ? 'playback' : 'transient';
      }
    } catch (e) { /* ignore */ }
  }

  function newBus() {
    bus = ctx.createGain();
    bus.gain.value = 1;
    bus.connect(master);
  }

  function ensure() {
    if (ctx) return ctx;
    var AC = root.AudioContext || root.webkitAudioContext;
    if (!AC) return null;
    try { ctx = new AC({ latencyHint: 'interactive' }); } catch (e) { ctx = new AC(); }

    master = ctx.createGain();
    master.gain.value = volume;

    // Limiter: erlaubt hohe Pegel (laut!) ohne Übersteuerung/Knacksen
    limiter = ctx.createDynamicsCompressor();
    limiter.threshold.value = -4;
    limiter.knee.value = 0;
    limiter.ratio.value = 20;
    limiter.attack.value = 0.002;
    limiter.release.value = 0.08;

    master.connect(limiter);
    limiter.connect(ctx.destination);
    newBus();

    ctx.onstatechange = emit;
    return ctx;
  }

  function isRunning() { return !!ctx && ctx.state === 'running'; }

  // MUSS synchron innerhalb eines Tap/Klick-Handlers aufgerufen werden (iOS-Autoplay-Regel).
  function unlock() {
    applySessionType();
    if (!ensure()) return Promise.resolve(false);
    var p = ctx.resume();
    try { // 1 Sample Stille: schaltet iOS' Audio-Ausgabe zuverlässig frei
      var b = ctx.createBuffer(1, 1, 22050), s = ctx.createBufferSource();
      s.buffer = b; s.connect(ctx.destination); s.start(0);
    } catch (e) { /* ignore */ }
    return Promise.resolve(p).then(function () { emit(); return isRunning(); }, function () { return false; });
  }

  // Auch ohne Geste aufrufbar (Visibility/Focus). iOS meldet nach Unterbrechungen 'interrupted'.
  function resume() {
    if (!ctx || ctx.state === 'running' || ctx.state === 'closed') return Promise.resolve(isRunning());
    return Promise.resolve(ctx.resume()).then(function () { emit(); return isRunning(); }, function () { return false; });
  }

  // Quasi-stilles Dauersignal: hält Ausgabepfad (z. B. Bluetooth) wach, damit der Anfang
  // des ersten Signals nicht "verschluckt" wird. Pegel ca. -66 dB, nicht hörbar.
  function startKeepAlive() {
    if (!ctx || keep) return;
    try {
      var o = ctx.createOscillator(), g = ctx.createGain();
      o.type = 'sine'; o.frequency.value = 30; g.gain.value = 0.0005;
      o.connect(g); g.connect(ctx.destination); o.start();
      keep = { o: o, g: g };
    } catch (e) { keep = null; }
  }
  function stopKeepAlive() {
    if (!keep) return;
    try { keep.o.stop(); keep.o.disconnect(); keep.g.disconnect(); } catch (e) { /* ignore */ }
    keep = null;
  }

  function note(when, n) {
    var t0 = when + n.at, t1 = t0 + n.d;
    var env = ctx.createGain(), lp = ctx.createBiquadFilter();
    var sq = ctx.createOscillator(), si = ctx.createOscillator();
    var gSq = ctx.createGain(), gSi = ctx.createGain();

    sq.type = 'square'; sq.frequency.value = n.f; gSq.gain.value = 0.30;   // Obertöne -> Durchsetzung
    si.type = 'sine';   si.frequency.value = n.f; gSi.gain.value = 0.60;   // Körper
    lp.type = 'lowpass'; lp.frequency.value = 6500; lp.Q.value = 0.5;      // Schärfe zähmen

    var peak = 0.9;
    env.gain.setValueAtTime(0.0001, t0);
    env.gain.linearRampToValueAtTime(peak, t0 + 0.006);                    // kein Klick am Anfang
    env.gain.setValueAtTime(peak, Math.max(t0 + 0.007, t1 - 0.05));
    env.gain.exponentialRampToValueAtTime(0.0001, t1);                     // kein Klick am Ende

    sq.connect(gSq); si.connect(gSi); gSq.connect(env); gSi.connect(env);
    env.connect(lp); lp.connect(bus);

    sq.start(t0); si.start(t0);
    sq.stop(t1 + 0.03); si.stop(t1 + 0.03);
  }

  // Signal 'count' | 'work' | 'rest' in delaySeconds Sekunden abspielen (auf der Audio-Uhr)
  function play(name, delaySeconds) {
    if (muted || !isRunning() || !SIGNALS[name]) return false;
    var now = ctx.currentTime;
    var lat = Math.min(0.3, Math.max(0, ctx.outputLatency || 0)); // Bluetooth-Latenz ausgleichen
    var when = Math.max(now + 0.005, now + (delaySeconds || 0) - lat);
    try { SIGNALS[name].forEach(function (n) { note(when, n); }); } catch (e) { return false; }
    return true;
  }

  // Alles bereits Eingeplante verwerfen (Pause, Stopp, Mute, Reset)
  function cancel() {
    if (!ctx) return;
    var old = bus;
    try {
      old.gain.cancelScheduledValues(ctx.currentTime);
      old.gain.setTargetAtTime(0, ctx.currentTime, 0.008);
    } catch (e) { /* ignore */ }
    setTimeout(function () { try { old.disconnect(); } catch (e) { /* ignore */ } }, 120);
    newBus();
  }

  // Test: Countdown-Piep, "Training"-Signal, "Pause"-Signal nacheinander
  function test() {
    if (muted) return false;
    play('count', 0); play('work', 0.9); play('rest', 2.2);
    return true;
  }

  function setMuted(m) { muted = !!m; if (muted) cancel(); }
  function setVolume(v) {
    volume = Math.min(1, Math.max(0.1, Number(v) || 1));
    if (master) master.gain.setTargetAtTime(volume, ctx.currentTime, 0.02);
  }
  function setMode(m) { mode = m === 'priority' ? 'priority' : 'mix'; applySessionType(); }
  function onChange(fn) { listeners.push(fn); }

  var api = {
    unlock: unlock, resume: resume, play: play, cancel: cancel, test: test,
    startKeepAlive: startKeepAlive, stopKeepAlive: stopKeepAlive,
    setMuted: setMuted, setVolume: setVolume, setMode: setMode, onChange: onChange,
    isRunning: isRunning, isMuted: function () { return muted; },
    exists: function () { return !!ctx; }, supported: function () { return !!(root.AudioContext || root.webkitAudioContext); }
  };
  (root.CT = root.CT || {}).Audio = api;
})(typeof self !== 'undefined' ? self : this);
