/* Clean Take audio engine. Plain JavaScript, no dependencies.
   Works in a page, in a Web Worker (self.CT) and in Node (module.exports).
   Everything here is offline math on Float32Array samples. */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.CT = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  function ampDb(a) { return a > 0 ? 20 * Math.log10(a) : -Infinity; }
  function powDb(p) { return p > 0 ? 10 * Math.log10(p) : -Infinity; }
  function fromDb(d) { return Math.pow(10, d / 20); }
  function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }
  function noop() {}

  // Small seeded random generator (mulberry32), so dither and tests are repeatable.
  function rng(seed) {
    var s = seed >>> 0;
    return function () {
      s = (s + 0x6D2B79F5) >>> 0;
      var t = s;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function percentile(arr, p) {
    var a = Array.prototype.slice.call(arr).filter(function (v) { return isFinite(v); });
    if (!a.length) return -Infinity;
    a.sort(function (x, y) { return x - y; });
    return a[Math.min(a.length - 1, Math.max(0, Math.floor((a.length - 1) * p + 0.5)))];
  }

  /* ---------------- FFT (radix 2, in place) ---------------- */
  var fftCache = {};
  function fftTables(n) {
    if (fftCache[n]) return fftCache[n];
    var bits = Math.round(Math.log2(n)), rev = new Uint32Array(n);
    for (var i = 0; i < n; i++) {
      var r = 0, v = i;
      for (var b = 0; b < bits; b++) { r = (r << 1) | (v & 1); v >>= 1; }
      rev[i] = r;
    }
    var cos = new Float64Array(n / 2), sin = new Float64Array(n / 2);
    for (var k = 0; k < n / 2; k++) { cos[k] = Math.cos(2 * Math.PI * k / n); sin[k] = Math.sin(2 * Math.PI * k / n); }
    return (fftCache[n] = { rev: rev, cos: cos, sin: sin });
  }
  function fft(re, im, inverse) {
    var n = re.length, t = fftTables(n), rev = t.rev, i, j;
    for (i = 0; i < n; i++) {
      j = rev[i];
      if (j > i) { var a = re[i]; re[i] = re[j]; re[j] = a; a = im[i]; im[i] = im[j]; im[j] = a; }
    }
    var sgn = inverse ? 1 : -1;
    for (var size = 2; size <= n; size <<= 1) {
      var half = size >> 1, step = n / size;
      for (i = 0; i < n; i += size) {
        for (j = 0; j < half; j++) {
          var k = j * step, wr = t.cos[k], wi = sgn * t.sin[k];
          var p = i + j, q = p + half;
          var tr = re[q] * wr - im[q] * wi, ti = re[q] * wi + im[q] * wr;
          re[q] = re[p] - tr; im[q] = im[p] - ti;
          re[p] += tr; im[p] += ti;
        }
      }
    }
    if (inverse) for (i = 0; i < n; i++) { re[i] /= n; im[i] /= n; }
  }

  /* ---------------- Biquad filters ---------------- */
  // Coefficients are normalised so a0 = 1: y = b0 x + b1 x1 + b2 x2 - a1 y1 - a2 y2.
  function rbj(type, f0, q, fs) {
    var w = 2 * Math.PI * f0 / fs, cs = Math.cos(w), al = Math.sin(w) / (2 * q), b0, b1, b2, a0, a1, a2;
    if (type === 'highpass') { b0 = (1 + cs) / 2; b1 = -(1 + cs); b2 = b0; }
    else if (type === 'notch') { b0 = 1; b1 = -2 * cs; b2 = 1; }
    else throw new Error('unknown filter ' + type);
    a0 = 1 + al; a1 = -2 * cs; a2 = 1 - al;
    return { b0: b0 / a0, b1: b1 / a0, b2: b2 / a0, a1: a1 / a0, a2: a2 / a0 };
  }
  function filter(x, c, out) {
    var y = out || new Float32Array(x.length), x1 = 0, x2 = 0, y1 = 0, y2 = 0;
    for (var i = 0; i < x.length; i++) {
      var xn = x[i], yn = c.b0 * xn + c.b1 * x1 + c.b2 * x2 - c.a1 * y1 - c.a2 * y2;
      x2 = x1; x1 = xn; y2 = y1; y1 = yn; y[i] = yn;
    }
    return y;
  }
  function chain(x, list) { var y = x; for (var i = 0; i < list.length; i++) y = filter(y, list[i], i ? y : null); return list.length ? y : Float32Array.from(x); }

  // ITU-R BS.1770-4 K-weighting for any sample rate (same derivation as libebur128).
  function kWeighting(fs) {
    var f0 = 1681.974450955533, G = 3.999843853973347, Q = 0.7071752369554196;
    var K = Math.tan(Math.PI * f0 / fs), Vh = Math.pow(10, G / 20), Vb = Math.pow(Vh, 0.4996667741545416);
    var a0 = 1 + K / Q + K * K;
    var s1 = { b0: (Vh + Vb * K / Q + K * K) / a0, b1: 2 * (K * K - Vh) / a0, b2: (Vh - Vb * K / Q + K * K) / a0, a1: 2 * (K * K - 1) / a0, a2: (1 - K / Q + K * K) / a0 };
    f0 = 38.13547087602444; Q = 0.5003270373238773; K = Math.tan(Math.PI * f0 / fs);
    var d = 1 + K / Q + K * K;
    var s2 = { b0: 1, b1: -2, b2: 1, a1: 2 * (K * K - 1) / d, a2: (1 - K / Q + K * K) / d };
    return [s1, s2];
  }

  /* ---------------- Loudness (BS.1770-4, EBU R128, EBU Tech 3342) ---------------- */
  // Mean square of the K-weighted signal, summed over channels (all weights 1: mono, L, R).
  function blocks(chs, fs, winSec, hopSec) {
    var hop = Math.round(hopSec * fs), per = Math.round(winSec / hopSec), n = chs[0].length;
    var nh = Math.floor(n / hop), sub = new Float64Array(nh), kw = kWeighting(fs);
    for (var c = 0; c < chs.length; c++) {
      var y = chain(chs[c], kw);
      for (var j = 0; j < nh; j++) {
        var s = 0, e = (j + 1) * hop;
        for (var i = j * hop; i < e; i++) s += y[i] * y[i];
        sub[j] += s;
      }
    }
    var nb = Math.max(0, nh - per + 1), z = new Float64Array(nb), acc = 0;
    for (var k = 0; k < nh; k++) {
      acc += sub[k];
      if (k >= per) acc -= sub[k - per];
      if (k >= per - 1) z[k - per + 1] = acc / (per * hop);
    }
    return z;
  }
  function lufsOf(z) { return -0.691 + powDb(z); }
  function gated(z, relLU) {
    var absT = Math.pow(10, (-70 + 0.691) / 10), s = 0, c = 0, i;
    for (i = 0; i < z.length; i++) if (z[i] > absT) { s += z[i]; c++; }
    if (!c) return { value: -Infinity, kept: [] };
    var relT = Math.pow(10, (lufsOf(s / c) + relLU + 0.691) / 10), kept = [];
    for (i = 0; i < z.length; i++) if (z[i] > absT && z[i] > relT) kept.push(z[i]);
    return { value: kept.length ? lufsOf(kept.reduce(function (a, b) { return a + b; }, 0) / kept.length) : -Infinity, kept: kept };
  }
  // chs: array of channels. Integrated loudness in LUFS.
  function integrated(chs, fs) { return gated(blocks(chs, fs, 0.4, 0.1), -10).value; }
  // Loudness range in LU (EBU Tech 3342).
  function loudnessRange(chs, fs) {
    var g = gated(blocks(chs, fs, 3, 0.1), -20).kept.map(lufsOf);
    if (g.length < 2) return 0;
    g.sort(function (a, b) { return a - b; });
    var q = function (p) { return g[Math.floor((g.length - 1) * p + 0.5)]; };
    return q(0.95) - q(0.10);
  }
  // Highest momentary (400 ms) and short-term (3 s) loudness.
  function maxLoudness(chs, fs, winSec) {
    var z = blocks(chs, fs, winSec, 0.1), m = 0;
    for (var i = 0; i < z.length; i++) if (z[i] > m) m = z[i];
    return lufsOf(m);
  }

  /* ---------------- True peak (4x oversampling) ---------------- */
  var TP_TAPS = 12, tpFir = (function () {
    var L = 4 * TP_TAPS, c = (L - 1) / 2, h = new Float64Array(L);
    for (var t = 0; t < L; t++) {
      var u = (t - c) / 4, s = u === 0 ? 1 : Math.sin(Math.PI * u) / (Math.PI * u);
      var a = 2 * Math.PI * t / (L - 1);
      var w = 0.35875 - 0.48829 * Math.cos(a) + 0.14128 * Math.cos(2 * a) - 0.01168 * Math.cos(3 * a);
      h[t] = s * w;
    }
    for (var p = 0; p < 4; p++) {
      var sum = 0, j;
      for (j = 0; j < TP_TAPS; j++) sum += h[p + 4 * j];
      for (j = 0; j < TP_TAPS; j++) h[p + 4 * j] /= sum;
    }
    return h;
  })();
  function truePeak(x) {
    var m = 0, n = x.length, h = tpFir;
    for (var i = 0; i < n; i++) {
      var a = x[i] < 0 ? -x[i] : x[i];
      if (a > m) m = a;
      // Only interpolate where it can matter: near loud samples.
      if (a < m * 0.5) continue;
      for (var k = i - 2; k <= i + 2; k++) {
        if (k < 0 || k >= n) continue;
        for (var p = 0; p < 4; p++) {
          var y = 0;
          for (var j = 0; j < TP_TAPS; j++) {
            var idx = k + (TP_TAPS >> 1) - j;
            if (idx >= 0 && idx < n) y += h[p + 4 * j] * x[idx];
          }
          if (y < 0) y = -y;
          if (y > m) m = y;
        }
      }
    }
    return m;
  }
  function samplePeak(x) { var m = 0; for (var i = 0; i < x.length; i++) { var a = x[i] < 0 ? -x[i] : x[i]; if (a > m) m = a; } return m; }
  function rms(x, a, b) { a = a || 0; b = b == null ? x.length : b; var s = 0; for (var i = a; i < b; i++) s += x[i] * x[i]; return b > a ? Math.sqrt(s / (b - a)) : 0; }

  /* ---------------- Block levels ---------------- */
  function blockDb(x, fs, sec) {
    var B = Math.max(1, Math.round(sec * fs)), nb = Math.ceil(x.length / B), out = new Float64Array(nb);
    for (var b = 0; b < nb; b++) out[b] = ampDb(rms(x, b * B, Math.min(x.length, (b + 1) * B)));
    return { db: out, size: B };
  }
  // Rough picture of a recording: noise floor, typical speech level and where speech is.
  function levels(x, fs) {
    var bl = blockDb(x, fs, 0.05), d = bl.db;
    var floor = percentile(d, 0.1), top = percentile(d, 0.95);
    var thr = Math.max(floor + 10, top - 32);
    var speech = [];
    for (var i = 0; i < d.length; i++) if (d[i] > thr) speech.push(d[i]);
    return { blocks: d, size: bl.size, floor: floor, top: top, threshold: thr, speech: speech.length ? percentile(speech, 0.5) : top };
  }

  /* ---------------- Hum (50 / 60 Hz) ---------------- */
  function humComb(base, fs) {
    var list = [];
    for (var k = 1; base * k <= 600 && base * k < fs / 2; k++) list.push(rbj('notch', base * k, 30, fs));
    return list;
  }
  // Removes the hum by subtracting it: the exact mains frequency is found first (it drifts a little),
  // then the amplitude and phase of every harmonic up to 1 kHz are fitted by least squares in 1 s Hann
  // windows (50% overlap) and the fitted sine waves are taken away. Unlike notch filters, nothing else
  // in the voice is touched and nothing rings.
  function dehum(x, fs, base) {
    var n = x.length, W = Math.max(64, Math.round(fs)), Hp = W >> 1, maxF = Math.min(1000, fs / 2 - 50), i, k;
    var best = base, bestE = -1, m = Math.min(n, Math.round(fs * 60)), st = Math.max(1, Math.round(fs / 8000));
    for (var df = -15; df <= 15; df++) {
      var f0 = base + df / 100, d = 2 * Math.PI * f0 * st / fs, cr = 1, ci = 0, dr = Math.cos(d), di = Math.sin(d), c = 0, s = 0;
      for (i = 0, k = 0; i < m; i += st, k++) {
        c += x[i] * cr; s += x[i] * ci;
        var t = cr * dr - ci * di; ci = cr * di + ci * dr; cr = t;
        if ((k & 1023) === 0) { var g = 1 / Math.hypot(cr, ci); cr *= g; ci *= g; }
      }
      if (c * c + s * s > bestE) { bestE = c * c + s * s; best = f0; }
    }
    var win = new Float64Array(W); for (i = 0; i < W; i++) win[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * (i + 0.5) / W);
    var hum = new Float64Array(n), wsum = new Float64Array(n);
    for (var a = -Hp; a < n; a += Hp) {
      var i0 = Math.max(0, -a), i1 = Math.min(W, n - a);
      for (i = i0; i < i1; i++) wsum[a + i] += win[i];
      for (k = 1; best * k <= maxF; k++) {
        var w = 2 * Math.PI * best * k / fs, sr = Math.cos(w), si = Math.sin(w);
        var p0 = w * (a + i0), r0 = Math.cos(p0), q0 = Math.sin(p0);
        var cc = 0, ss = 0, cs = 0, xc = 0, xs = 0, r = r0, q = q0, tt;
        for (i = i0; i < i1; i++) {
          var wv = win[i], xv = x[a + i] * wv;
          cc += wv * r * r; ss += wv * q * q; cs += wv * r * q; xc += xv * r; xs += xv * q;
          tt = r * sr - q * si; q = r * si + q * sr; r = tt;
        }
        var det = cc * ss - cs * cs; if (det <= 1e-12) continue;
        var A = (xc * ss - xs * cs) / det, B = (xs * cc - xc * cs) / det;
        r = r0; q = q0;
        for (i = i0; i < i1; i++) { hum[a + i] += win[i] * (A * r + B * q); tt = r * sr - q * si; q = r * si + q * sr; r = tt; }
      }
    }
    var out = new Float32Array(n);
    for (i = 0; i < n; i++) out[i] = x[i] - (wsum[i] > 1e-6 ? hum[i] / wsum[i] : 0);
    return out;
  }
  // Looks at the quietest parts and checks which comb (50 Hz or 60 Hz mains) removes more energy.
  function detectHum(x, fs) {
    var lv = levels(x, fs), d = lv.blocks, B = lv.size;
    var idx = []; for (var i = 0; i < d.length; i++) idx.push(i);
    idx.sort(function (a, b) { return d[a] - d[b]; });
    var take = idx.slice(0, Math.max(4, Math.min(100, Math.floor(d.length * 0.15)))).sort(function (a, b) { return a - b; });
    var q = new Float32Array(take.length * B);
    take.forEach(function (b, j) { q.set(x.subarray(b * B, Math.min(x.length, (b + 1) * B)), j * B); });
    var hp = filter(q, rbj('highpass', 30, 0.707, fs));
    var e0 = rms(hp, B), res = { base: 0, cut50: 0, cut60: 0 };
    if (e0 <= 1e-7) return res;
    [50, 60].forEach(function (f) { res['cut' + f] = ampDb(e0) - ampDb(rms(chain(hp, humComb(f, fs)), B)); });
    var best = res.cut60 >= res.cut50 ? 60 : 50, other = best === 60 ? res.cut50 : res.cut60;
    if (res['cut' + best] > 1.5 && res['cut' + best] - other > 0.5) res.base = best;
    return res;
  }

  /* ---------------- Noise reduction (OM-LSA) ---------------- */
  // strength 0..1. Learns the noise from the quietest frames, then estimates the clean voice in every
  // frequency band with a log-spectral amplitude estimator (Ephraim & Malah 1985), weighted by the
  // chance that speech is present in that band (Cohen 2002). Bands with only noise go down by up to
  // 16..46 dB; bands with voice keep their natural level, so words do not sound watery or metallic.
  function expint(x) {
    if (x <= 1) return -0.5772157 - Math.log(x) + x - x * x / 4 + x * x * x / 18 - x * x * x * x / 96;
    return Math.exp(-x) / x * (x * x + 2.334733 * x + 0.250621) / (x * x + 3.330657 * x + 1.681534);
  }
  function denoise(x, fs, strength, onProgress) {
    onProgress = onProgress || noop;
    var N = fs < 32000 ? 1024 : 2048, H = N / 4, half = N / 2, n = x.length, i, k, f;   // about 46 ms
    var w = new Float64Array(N); for (i = 0; i < N; i++) w[i] = Math.sqrt(0.5 - 0.5 * Math.cos(2 * Math.PI * i / N)); // sqrt-Hann in and out
    var F = Math.ceil((n + N) / H) + 1, re = new Float64Array(N), im = new Float64Array(N);
    function load(f) {
      var s0 = f * H - N;
      for (var i = 0; i < N; i++) { var s = s0 + i; re[i] = s >= 0 && s < n ? x[s] * w[i] : 0; im[i] = 0; }
      fft(re, im, false);
    }
    // 1. Noise profile: the average spectrum of the quietest 15% of up to 1500 frames.
    var step = Math.max(1, Math.floor(F / 1500)), cand = [];
    for (f = 0; f < F; f += step) {
      if (f * H - N < 0 || f * H > n) continue;
      load(f);
      var p = new Float64Array(half + 1), e = 0;
      for (k = 0; k <= half; k++) { p[k] = re[k] * re[k] + im[k] * im[k]; e += p[k]; }
      cand.push({ e: e, p: p });
    }
    var noise = new Float64Array(half + 1);
    if (cand.length) {
      cand.sort(function (a, b) { return a.e - b.e; });
      var use = cand.filter(function (c) { return c.e > 0; }).slice(0, Math.max(3, Math.floor(cand.length * 0.15)));
      use.forEach(function (c) { for (var k = 0; k <= half; k++) noise[k] += c.p[k] / use.length; });
    }
    var out = new Float32Array(n);
    if (strength <= 0) { out.set(x); return { out: out, noise: noise }; }
    var lam = new Float64Array(half + 1);
    for (k = 0; k <= half; k++) { var sm = 0, c = 0; for (var j = Math.max(0, k - 2); j <= Math.min(half, k + 2); j++) { sm += noise[j]; c++; } lam[k] = Math.max(sm / c, 1e-20); }
    // noise-only bands go down by 16..46 dB; speech presence fades out slowly (pt) so the floor never flutters
    var gMin = fromDb(-(16 + 30 * strength)), alpha = 0.98, q = 0.4, xiMin = Math.pow(10, -2.5), pt = 0.9, Pp = new Float64Array(half + 1);
    var prevA2 = new Float64Array(half + 1), G = new Float64Array(half + 1), P = new Float64Array(half + 1);
    // One frame of look-ahead: a band may only stay open if it is also open in the frame before or after
    // (or next to it). Voices hold their pitch for many frames; the short random blips of leftover noise
    // that sound like chirping or bubbling ("musical noise") last one frame and are closed.
    var ring = [0, 1, 2].map(function () { return { re: new Float64Array(N), im: new Float64Array(N), g: new Float64Array(half + 1) }; });
    var shut = new Float64Array(half + 1).fill(gMin);
    for (f = 0; f <= F; f++) {
      var slot = ring[f % 3];
      if (f < F) {
        load(f);
        for (k = 0; k <= half; k++) {
          var pw = re[k] * re[k] + im[k] * im[k], gam = Math.max(pw / lam[k], 1e-4);
          var xi = Math.max(alpha * prevA2[k] / lam[k] + (1 - alpha) * Math.max(gam - 1, 0), xiMin);  // decision-directed
          var v = Math.min(xi * gam / (1 + xi), 500);
          var g1 = Math.min(1, xi / (1 + xi) * Math.exp(0.5 * expint(Math.max(v, 1e-8))));
          P[k] = 1 / (1 + q / (1 - q) * (1 + xi) * Math.exp(-v));
          G[k] = g1; prevA2[k] = g1 * g1 * pw;
        }
        for (k = 0; k <= half; k++) {
          var ps = 0, pc = 0; for (j = Math.max(0, k - 3); j <= Math.min(half, k + 3); j++) { ps += P[j]; pc++; }
          ps /= pc;                                            // presence smoothed over neighbours: no twinkling bins
          ps = Math.max(ps, pt * Pp[k]); Pp[k] = ps;
          slot.g[k] = Math.pow(G[k], ps) * Math.pow(gMin, 1 - ps);
        }
        slot.re.set(re); slot.im.set(im);
      } else slot.g.set(shut);
      if (f === 0) continue;
      var cur = ring[(f - 1) % 3], prv = f >= 2 ? ring[(f - 2) % 3].g : shut, nxt = slot.g;
      for (k = 0; k <= half; k++) {
        var nb = 0;
        for (j = Math.max(0, k - 1); j <= Math.min(half, k + 1); j++) { if (prv[j] > nb) nb = prv[j]; if (nxt[j] > nb) nb = nxt[j]; }
        var gk = Math.max(gMin, Math.min(cur.g[k], nb));
        re[k] = cur.re[k] * gk; im[k] = cur.im[k] * gk;
        if (k > 0 && k < half) { re[N - k] = cur.re[N - k] * gk; im[N - k] = cur.im[N - k] * gk; }
      }
      fft(re, im, true);
      var s0 = (f - 1) * H - N;
      for (i = 0; i < N; i++) { var s = s0 + i; if (s >= 0 && s < n) out[s] += re[i] * w[i] / 2; } // sqrt-Hann squared sums to 2
      if ((f & 255) === 0) onProgress(f / F);
    }
    return { out: out, noise: noise };
  }

  /* ---------------- Leveler (slow automatic gain) ---------------- */
  // Brings quiet and loud sentences toward the same level. Only speech steers it, so
  // pauses and noise are never pumped up. strength 0..1, max +12 / -9 dB.
  function level(x, fs, strength) {
    var lv = levels(x, fs), d = lv.blocks, B = lv.size, nb = d.length;
    var out = new Float32Array(x.length);
    if (strength <= 0 || !nb) { out.set(x); return { out: out, levels: lv, gains: new Float64Array(nb) }; }
    var target = lv.speech, R = 10, want = new Float64Array(nb).fill(NaN);
    var pw = new Float64Array(nb); for (var b = 0; b < nb; b++) pw[b] = d[b] > lv.threshold ? Math.pow(10, d[b] / 10) : 0;
    for (b = 0; b < nb; b++) {
      if (!(d[b] > lv.threshold)) continue;
      var s = 0, c = 0;
      for (var j = Math.max(0, b - R); j <= Math.min(nb - 1, b + R); j++) if (pw[j] > 0) { s += pw[j]; c++; }
      want[b] = clamp((target - powDb(s / c)) * strength, -9, 12);
    }
    var last = NaN;
    for (b = 0; b < nb; b++) { if (isNaN(want[b])) want[b] = last; else last = want[b]; }
    last = 0;
    for (b = nb - 1; b >= 0; b--) { if (isNaN(want[b])) want[b] = last; else last = want[b]; }
    // Far from speech (more than 0.3 s away) the leveler may turn down but never up,
    // so room noise in pauses is not raised.
    for (b = 0; b < nb; b++) {
      var near = false;
      for (j = Math.max(0, b - 6); j <= Math.min(nb - 1, b + 6) && !near; j++) if (pw[j] > 0) near = true;
      if (!near && want[b] > 0) want[b] = 0;
    }
    var a = Math.exp(-0.05 / 0.45);                          // gain glides over about half a second
    for (b = 1; b < nb; b++) want[b] = a * want[b - 1] + (1 - a) * want[b];
    for (b = nb - 2; b >= 0; b--) want[b] = a * want[b + 1] + (1 - a) * want[b];
    for (var i = 0; i < x.length; i++) {
      var pos = i / B - 0.5, b0 = Math.floor(pos), t = pos - b0;
      var g0 = want[clamp(b0, 0, nb - 1)], g1 = want[clamp(b0 + 1, 0, nb - 1)];
      out[i] = x[i] * fromDb(g0 + (g1 - g0) * t);
    }
    return { out: out, levels: lv, gains: want };
  }

  /* ---------------- Pause gate (downward expander) ---------------- */
  // Turns the room down by up to rangeDb where nobody is talking. It starts to open 150 ms before a word
  // (it looks ahead) and fades in over about 80 ms, holds 350 ms after it, then fades out over about
  // half a second, so the room never drops or jumps back suddenly.
  // With targetFloor set, the range grows until the pauses sit at or below that level.
  function gate(x, fs, rangeDb, targetFloor, maxRange) {
    var out = new Float32Array(x.length);
    var bl = blockDb(x, fs, 0.01), d = bl.db, B = bl.size, nb = d.length, lv = levels(x, fs);
    var thr = Math.max(lv.speech - 18, lv.floor + 6), open = new Float64Array(nb), b, j;
    for (b = 0; b < nb; b++) if (d[b] > thr) for (j = Math.max(0, b - 8); j <= Math.min(nb - 1, b + 35); j++) open[j] = 1;
    if (targetFloor != null) {
      var ps = 0, pc = 0;
      for (b = 0; b < nb; b++) if (!open[b] && isFinite(d[b])) { ps += Math.pow(10, d[b] / 10); pc++; }
      if (pc) rangeDb = Math.max(rangeDb, powDb(ps / pc) - targetFloor + 2);
    }
    rangeDb = clamp(rangeDb, 0, maxRange || 40);
    if (rangeDb <= 0) { out.set(x); return out; }
    var g = new Float64Array(nb), up = Math.exp(-1 / 8), dn = Math.exp(-1 / 45);
    for (b = 0; b < nb; b++) g[b] = open[b] ? 0 : -rangeDb;
    for (b = 1; b < nb; b++) g[b] = g[b] < g[b - 1] ? dn * g[b - 1] + (1 - dn) * g[b] : g[b];
    for (b = nb - 2; b >= 0; b--) g[b] = g[b] < g[b + 1] ? up * g[b + 1] + (1 - up) * g[b] : g[b];
    for (var i = 0; i < x.length; i++) {
      var pos = i / B - 0.5, b0 = Math.floor(pos), t = pos - b0;
      var g0 = g[clamp(b0, 0, nb - 1)], g1 = g[clamp(b0 + 1, 0, nb - 1)];
      out[i] = x[i] * fromDb(g0 + (g1 - g0) * t);
    }
    return out;
  }

  /* ---------------- Compressor ---------------- */
  function compress(x, fs, o) {
    var thr = o.threshold, ratio = o.ratio || 2.5, knee = o.knee || 6;
    var det = Math.exp(-1 / (fs * 0.005)), att = Math.exp(-1 / (fs * (o.attack || 0.006))), rel = Math.exp(-1 / (fs * (o.release || 0.12)));
    var out = new Float32Array(x.length), ms = 0, gr = 0;
    for (var i = 0; i < x.length; i++) {
      ms = det * ms + (1 - det) * x[i] * x[i];
      var lvl = powDb(ms + 1e-20), over = lvl - thr, want;
      if (over <= -knee / 2) want = 0;
      else if (over >= knee / 2) want = over * (1 / ratio - 1);
      else { var u = over + knee / 2; want = (1 / ratio - 1) * u * u / (2 * knee); }
      gr = want < gr ? att * gr + (1 - att) * want : rel * gr + (1 - rel) * want;
      out[i] = x[i] * fromDb(gr);
    }
    return out;
  }

  /* ---------------- Pauses ---------------- */
  // Finds silent stretches of at least minPause seconds. Returns sample ranges.
  function findPauses(x, fs, o) {
    o = o || {};
    var minPause = o.minPause || 0.8, frame = Math.round(0.01 * fs);
    var bl = blockDb(x, fs, 0.01), d = bl.db, lv = levels(x, fs);
    var thr = Math.max(lv.speech - 20, lv.floor + 4);
    var quiet = new Uint8Array(d.length);
    for (var i = 0; i < d.length; i++) quiet[i] = d[i] < thr ? 1 : 0;
    // A blip under 60 ms inside silence (a click, a lip noise) does not end the pause.
    for (i = 0; i < d.length;) {
      if (quiet[i]) { i++; continue; }
      var j = i; while (j < d.length && !quiet[j]) j++;
      if (j - i <= 6 && i > 0 && j < d.length) for (var k = i; k < j; k++) quiet[k] = 1;
      i = j;
    }
    var out = [];
    for (i = 0; i < d.length;) {
      if (!quiet[i]) { i++; continue; }
      j = i; while (j < d.length && quiet[j]) j++;
      var a = i * frame, b = Math.min(x.length, j * frame);
      if ((b - a) / fs >= minPause) out.push({ start: a, end: b, edge: a === 0 ? 'start' : b >= x.length ? 'end' : '' });
      i = j;
    }
    return out;
  }
  // Shortens the chosen pauses, joining with a 10 ms crossfade. keep is seconds, or
  // { mid, start, end } to keep a different amount of silence at the start and the end.
  // Returns the new samples and the list of cuts in original samples.
  function cutPauses(x, fs, pauses, keep) {
    if (typeof keep === 'number') keep = { mid: keep, start: keep / 2, end: keep / 2 };
    var F = Math.round(0.08 * fs), cuts = [];             // 80 ms crossfade: room tone flows on
    pauses.slice().sort(function (a, b) { return a.start - b.start; }).forEach(function (p) {
      var len = p.end - p.start, k = Math.round((p.edge === 'start' ? keep.start : p.edge === 'end' ? keep.end : keep.mid) * fs);
      if (len <= k + 2 * F) return;
      var head = p.edge === 'start' ? 0 : p.edge === 'end' ? k : Math.floor(k / 2);
      var tail = k - head;
      // the crossfade sits inside the kept silence (at the very end, in its last 80 ms)
      var from = p.edge === 'end' ? p.start + k - F : p.start + head, to = p.edge === 'end' ? p.end - F : p.end - tail;
      if (to > from) cuts.push({ at: from, removed: to - from });
    });
    var total = cuts.reduce(function (s, c) { return s + c.removed; }, 0);
    var out = new Float32Array(x.length - total), w = 0, r = 0;
    cuts.forEach(function (c) {
      while (r < c.at) out[w++] = x[r++];
      for (var i = 0; i < F && r + i < x.length; i++) {
        var t = (i + 0.5) / F;
        var nx = r + c.removed + i < x.length ? x[r + c.removed + i] : 0;
        out[w++] = x[r + i] * Math.cos(t * Math.PI / 2) + nx * Math.sin(t * Math.PI / 2); // equal power
      }
      r += c.removed + F;
    });
    while (r < x.length && w < out.length) out[w++] = x[r++];
    return { out: out, cuts: cuts };
  }
  function toOutput(t, cuts) { var s = t; for (var i = 0; i < cuts.length; i++) { var c = cuts[i]; if (t >= c.at + c.removed) s -= c.removed; else if (t > c.at) s -= t - c.at; } return s; }
  function toOriginal(t, cuts) { var s = t; for (var i = 0; i < cuts.length; i++) { if (cuts[i].at <= s) s += cuts[i].removed; else break; } return s; }

  /* ---------------- Limiter ---------------- */
  // Look-ahead limiter. The gain is the minimum of the required gain over the next L samples,
  // released exponentially, then averaged over L samples: an average of values that are each
  // below the requirement stays below it, so no sample passes the ceiling.
  function limit(x, fs, ceiling) {
    var n = x.length, L = Math.max(1, Math.round(0.005 * fs)), rel = Math.exp(-1 / (fs * 0.06));
    var req = new Float64Array(n);
    for (var i = 0; i < n; i++) { var a = Math.abs(x[i]); req[i] = a > ceiling ? ceiling / a : 1; }
    // sliding minimum over the window [i, i+L-1]
    var h = new Float64Array(n), dq = new Int32Array(n), qh = 0, qt = 0;
    for (i = n - 1; i >= 0; i--) {
      while (qt > qh && req[dq[qt - 1]] >= req[i]) qt--;
      dq[qt++] = i;
      while (dq[qh] > i + L - 1) qh++;
      h[i] = req[dq[qh]];
    }
    var out = new Float32Array(n), s = 1, sum = 0, ring = new Float64Array(L), cnt = 0;
    for (i = 0; i < n; i++) {
      s = Math.min(h[i], s + (1 - s) * (1 - rel));
      sum += s - (cnt >= L ? ring[i % L] : 0);
      ring[i % L] = s; cnt++;
      var g = cnt >= L ? sum / L : Math.min(sum / cnt, h[i]);
      var y = x[i] * g;
      out[i] = y > ceiling ? ceiling : y < -ceiling ? -ceiling : y;
    }
    return out;
  }
  function gain(x, db) { var g = fromDb(db), y = new Float32Array(x.length); for (var i = 0; i < x.length; i++) y[i] = x[i] * g; return y; }

  // Mono voice is exported as two equal channels, so loudness counts it twice (+3.01 dB),
  // exactly as a player that sends it to both speakers.
  function voiceLoudness(x, fs) { return integrated([x, x], fs); }

  /* ---------------- Final level ---------------- */
  // LUFS presets: hit the target loudness with true peak at or below tp.
  // ACX preset: hit the RMS target with sample peaks at or below the peak limit.
  // quiet: also push the room noise in pauses down to preset.floor (after the final gain).
  function finish(x, fs, preset, quiet) {
    var y = x, g = 0, i;
    if (quiet && preset.floor != null) {
      var g0 = preset.kind === 'acx' ? preset.rms - ampDb(rms(x)) : preset.lufs - voiceLoudness(x, fs);
      if (isFinite(g0)) x = gate(x, fs, 0, preset.floor - g0, preset.kind === 'acx' ? 40 : 6);
    }
    if (preset.kind === 'acx') {
      var ceil = fromDb(preset.peak);
      for (i = 0; i < 5; i++) {
        y = limit(gain(x, g), fs, ceil);
        var r = ampDb(rms(y));
        if (Math.abs(r - preset.rms) < 0.05) break;
        g += preset.rms - r;
      }
      return { out: y, gainDb: g };
    }
    var c = preset.tp - 0.3;
    g = preset.lufs - voiceLoudness(x, fs);
    if (!isFinite(g)) return { out: Float32Array.from(x), gainDb: 0 };
    for (i = 0; i < 6; i++) {
      y = limit(gain(x, g), fs, fromDb(c));
      var tp = ampDb(truePeak(y));
      if (tp > preset.tp) { c -= tp - preset.tp + 0.05; continue; }
      var L = voiceLoudness(y, fs);
      if (Math.abs(L - preset.lufs) < 0.08) break;
      g += preset.lufs - L;
    }
    return { out: y, gainDb: g };
  }

  /* ---------------- Reports ---------------- */
  // ACX audiobook rules: peaks at or below -3 dB, RMS between -23 and -18 dB, noise floor at or below -60 dB RMS.
  function acxCheck(x, fs) {
    var peak = ampDb(samplePeak(x)), r = ampDb(rms(x));
    var W = Math.round(0.5 * fs), S = Math.round(0.05 * fs), floor = Infinity;
    for (var a = 0; a + W <= x.length; a += S) { var v = ampDb(rms(x, a, a + W)); if (v < floor) floor = v; }
    if (floor === Infinity) floor = r;
    return { peak: peak, rms: r, floor: floor, peakOk: peak <= -3, rmsOk: r >= -23 && r <= -18, floorOk: floor <= -60 };
  }
  function report(x, fs) {
    var both = [x, x];
    return {
      seconds: x.length / fs,
      lufs: integrated(both, fs),
      lra: loudnessRange(both, fs),
      maxMomentary: maxLoudness(both, fs, 0.4),
      truePeak: ampDb(truePeak(x)),
      samplePeak: ampDb(samplePeak(x)),
      rms: ampDb(rms(x)),
      acx: acxCheck(x, fs)
    };
  }

  /* ---------------- Waveform picture ---------------- */
  function peaks(x, cols) {
    var out = new Float32Array(cols * 2), per = x.length / cols;
    for (var c = 0; c < cols; c++) {
      var a = Math.floor(c * per), b = Math.max(a + 1, Math.floor((c + 1) * per)), lo = 0, hi = 0;
      for (var i = a; i < b && i < x.length; i++) { var v = x[i]; if (v < lo) lo = v; if (v > hi) hi = v; }
      out[2 * c] = lo; out[2 * c + 1] = hi;
    }
    return out;
  }

  /* ---------------- WAV ---------------- */
  function encodeWav(chs, fs, bits) {
    bits = bits === 24 ? 24 : 16;
    var nc = chs.length, n = chs[0].length, bps = bits / 8, size = n * nc * bps;
    var buf = new ArrayBuffer(44 + size), v = new DataView(buf), p = 0, rnd = rng(12345);
    function str(s) { for (var i = 0; i < s.length; i++) v.setUint8(p++, s.charCodeAt(i)); }
    str('RIFF'); v.setUint32(p, 36 + size, true); p += 4; str('WAVE');
    str('fmt '); v.setUint32(p, 16, true); p += 4; v.setUint16(p, 1, true); p += 2; v.setUint16(p, nc, true); p += 2;
    v.setUint32(p, fs, true); p += 4; v.setUint32(p, fs * nc * bps, true); p += 4; v.setUint16(p, nc * bps, true); p += 2; v.setUint16(p, bits, true); p += 2;
    str('data'); v.setUint32(p, size, true); p += 4;
    var max = bits === 16 ? 32767 : 8388607, min = -max - 1;
    for (var i = 0; i < n; i++) {
      for (var c = 0; c < nc; c++) {
        var s = chs[c][i] * max;
        if (bits === 16) s += rnd() - rnd();                   // TPDF dither, 1 LSB
        s = Math.round(s); s = s > max ? max : s < min ? min : s;
        if (bits === 16) { v.setInt16(p, s, true); p += 2; }
        else { v.setUint8(p, s & 255); v.setUint8(p + 1, (s >> 8) & 255); v.setUint8(p + 2, (s >> 16) & 255); p += 3; }
      }
    }
    return buf;
  }

  /* ---------------- Presets and the whole chain ---------------- */
  var PRESETS = {
    podcast: { kind: 'lufs', lufs: -16, tp: -1, floor: -62, edges: [0.3, 0.6], label: 'Podcast' },
    video: { kind: 'lufs', lufs: -14, tp: -1, floor: -62, edges: [0.15, 0.4], label: 'Video for X / YouTube' },
    audiobook: { kind: 'acx', rms: -20, peak: -3.5, floor: -65, edges: [0.75, 2], label: 'Audiobook (ACX)' }
  };
  function downmix(chs) {
    if (chs.length === 1) return Float32Array.from(chs[0]);
    var n = chs[0].length, out = new Float32Array(n);
    for (var c = 0; c < chs.length; c++) for (var i = 0; i < n; i++) out[i] += chs[c][i] / chs.length;
    return out;
  }
  // Stage 1: everything that does not depend on the pause choices.
  // s = { highpass: bool, hum: 'auto'|'off'|50|60, noise: 0..1, level: 0..1, compress: bool }
  function clean(x, fs, s, onProgress) {
    onProgress = onProgress || noop;
    var y = s.highpass ? filter(x, rbj('highpass', 80, 0.707, fs)) : Float32Array.from(x);
    var hum = { base: 0 };
    if (s.hum === 'auto') hum = detectHum(x, fs);
    else if (s.hum === 50 || s.hum === 60) hum = { base: s.hum };
    if (hum.base) y = dehum(y, fs, hum.base);
    onProgress(0.05);
    var nr = denoise(y, fs, s.noise, function (p) { onProgress(0.05 + p * 0.75); });
    y = nr.out;
    var lv = level(y, fs, s.level);
    y = lv.out;
    onProgress(0.88);
    if (s.compress) y = compress(y, fs, { threshold: lv.levels.speech + 2, ratio: 2, knee: 8, attack: 0.012, release: 0.25 });
    y = gate(y, fs, 10 * s.noise);                            // light: the noise reduction already did the work
    onProgress(0.95);
    return { out: y, hum: hum, before: levels(x, fs), pauses: findPauses(y, fs, { minPause: s.minPause || 1 }) };
  }
  // Stage 2: shorten the chosen pauses and set the final level.
  function master(x, fs, pauses, keepSec, preset, quiet) {
    var c = cutPauses(x, fs, pauses, { mid: keepSec, start: preset.edges[0], end: preset.edges[1] });
    var f = finish(c.out, fs, preset, quiet);
    return { out: f.out, cuts: c.cuts, gainDb: f.gainDb };
  }

  return {
    ampDb: ampDb, fromDb: fromDb, rng: rng, percentile: percentile,
    fft: fft, rbj: rbj, filter: filter, chain: chain, kWeighting: kWeighting,
    integrated: integrated, loudnessRange: loudnessRange, maxLoudness: maxLoudness, voiceLoudness: voiceLoudness,
    truePeak: truePeak, samplePeak: samplePeak, rms: rms, levels: levels,
    humComb: humComb, dehum: dehum, detectHum: detectHum, denoise: denoise, level: level, compress: compress,
    findPauses: findPauses, cutPauses: cutPauses, toOutput: toOutput, toOriginal: toOriginal,
    limit: limit, gain: gain, gate: gate, finish: finish, acxCheck: acxCheck, report: report, peaks: peaks,
    encodeWav: encodeWav, PRESETS: PRESETS, downmix: downmix, clean: clean, master: master
  };
});
