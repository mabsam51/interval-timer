/*
 * Circuit Timer – Zeitachsen-Logik (rein funktional, ohne DOM und ohne Audio)
 *
 * Die gesamte Trainingseinheit ist eine unendliche Folge von Phasen:
 *   Phase 0 = erste Phase (hier: PAUSE/Vorbereitung), Phase 1 = TRAINING, Phase 2 = PAUSE, ...
 * Aus der verstrichenen Zeit ("elapsed", in ms) lässt sich jederzeit berechnen, in welcher
 * Phase man ist und welche Signale wann fällig sind. Dadurch gibt es keinen Zustand, der
 * driften kann: Anzeige UND Signale werden immer aus derselben Uhr abgeleitet.
 */
(function (root) {
  'use strict';

  var COUNTDOWN_SECONDS = 3;

  function create(restMs, workMs, firstKind) {
    firstKind = firstKind === 'work' ? 'work' : 'rest';
    var secondKind = firstKind === 'rest' ? 'work' : 'rest';
    var dur = { rest: restMs, work: workMs };
    var firstDur = dur[firstKind];
    var cycle = restMs + workMs;

    function kind(n) { return n % 2 === 0 ? firstKind : secondKind; }
    function duration(n) { return dur[kind(n)]; }
    function start(n) {
      return Math.floor(n / 2) * cycle + (n % 2 ? firstDur : 0);
    }

    // Welche Phase läuft zum Zeitpunkt elapsed?
    function phaseAt(elapsed) {
      if (!(elapsed > 0)) elapsed = 0;
      var pairs = Math.floor(elapsed / cycle);
      var c = elapsed - pairs * cycle;
      var n = pairs * 2 + (c < firstDur ? 0 : 1);
      var s = start(n);
      var d = duration(n);
      return {
        n: n, kind: kind(n), start: s, duration: d,
        remaining: Math.max(0, s + d - elapsed)
      };
    }

    // Signale einer Phase in zeitlicher Reihenfolge:
    //  - 'change' beim Betreten der Phase (nicht für Phase 0 – das ist der Start-Ton)
    //  - 'count'  bei noch 3, 2, 1 s – aber nur, wenn die Phase länger als k Sekunden ist,
    //             damit ein Countdown-Piep nie mit dem Phasenwechsel-Signal zusammenfällt.
    function events(n) {
      var s = start(n), d = duration(n), k = kind(n), out = [];
      if (n > 0) out.push({ t: s, type: 'change', kind: k, n: n });
      for (var sec = COUNTDOWN_SECONDS; sec >= 1; sec--) {
        if (sec * 1000 < d) out.push({ t: s + d - sec * 1000, type: 'count', k: sec, kind: k, n: n });
      }
      return out;
    }

    return {
      kind: kind, duration: duration, start: start, phaseAt: phaseAt, events: events,
      cycle: cycle, firstKind: firstKind
    };
  }

  var api = { create: create, COUNTDOWN_SECONDS: COUNTDOWN_SECONDS };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else (root.CT = root.CT || {}).Timeline = api;
})(typeof self !== 'undefined' ? self : this);
