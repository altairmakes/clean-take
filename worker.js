/* Runs the audio engine off the main thread. Holds the current recording between requests. */
importScripts('dsp.js');
var x = null, fs = 44100, cleaned = null;

self.onmessage = function (e) {
  var m = e.data;
  try {
    if (m.cmd === 'load') {
      x = m.x; fs = m.fs; cleaned = null;
      self.postMessage({ type: 'loaded', id: m.id, report: CT.report(x, fs), peaks: CT.peaks(x, 2400) });
    } else if (m.cmd === 'clean') {
      var r = CT.clean(x, fs, m.s, function (p) { self.postMessage({ type: 'progress', id: m.id, p: p }); });
      cleaned = r.out;
      self.postMessage({ type: 'cleaned', id: m.id, hum: r.hum, pauses: r.pauses });
    } else if (m.cmd === 'master') {
      var o = CT.master(cleaned, fs, m.pauses, m.keep, CT.PRESETS[m.preset], m.quiet);
      var out = o.out;
      self.postMessage({ type: 'mastered', id: m.id, out: out, cuts: o.cuts, report: CT.report(out, fs), peaks: CT.peaks(out, Math.max(200, Math.round(2400 * out.length / x.length))) }, [out.buffer]);
    }
  } catch (err) {
    self.postMessage({ type: 'error', id: m.id, message: String(err && err.message || err) });
  }
};
