/* Clean Take page motion: smooth scroll, the 3D lake, the hero sample, the real before/after pictures
   and the pinned "six steps" story. Every picture is computed from the sample in this browser. */
(function () {
  'use strict';
  var CT = window.CT;
  var reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  function $(id) { return document.getElementById(id); }
  var hasGsap = !!(window.gsap && window.ScrollTrigger);
  if (hasGsap) gsap.registerPlugin(ScrollTrigger);

  /* ---------- segmented controls: one sliding pill ---------- */
  function segUpdate(seg) {
    var pill = seg.querySelector('.seg-pill');
    if (!pill) { pill = document.createElement('i'); pill.className = 'seg-pill'; pill.setAttribute('aria-hidden', 'true'); seg.insertBefore(pill, seg.firstChild); }
    var on = seg.querySelector('[aria-pressed="true"],[aria-checked="true"]');
    if (!on || !on.offsetWidth) { pill.style.opacity = 0; return; }
    pill.style.opacity = 1; pill.style.width = on.offsetWidth + 'px'; pill.style.transform = 'translateX(' + on.offsetLeft + 'px)';
  }
  window.CTSeg = { update: segUpdate };
  function segAll() { document.querySelectorAll('.seg').forEach(segUpdate); }
  segAll(); addEventListener('resize', segAll);
  new MutationObserver(function () { requestAnimationFrame(segAll); }).observe($('sheet'), { attributes: true, subtree: true, attributeFilter: ['hidden'] });
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(segAll);

  /* ---------- smooth scroll ---------- */
  var lenis = null;
  if (!reduce && window.Lenis) {
    lenis = new Lenis({ lerp: 0.1, anchors: { offset: -76 } });
    if (hasGsap) { lenis.on('scroll', ScrollTrigger.update); gsap.ticker.add(function (t) { lenis.raf(t * 1000); }); gsap.ticker.lagSmoothing(0); }
    else (function loop(t) { lenis.raf(t); requestAnimationFrame(loop); })(0);
  }

  /* ---------- hero headline entrance ---------- */
  if (hasGsap && window.SplitText && !reduce) {
    var split = new SplitText('#h1', { type: 'words', wordsClass: 'w' });
    gsap.from(split.words, { yPercent: 60, opacity: 0, duration: 1, ease: 'power3.out', stagger: 0.06, delay: 0.15 });
    gsap.from(['.hero-sub', '.hero-act', '.hero-card', '.hero-note'], { y: 24, opacity: 0, duration: 0.9, ease: 'power3.out', stagger: 0.12, delay: 0.45 });
  }

  /* ---------- the 3D lake ---------- */
  var sceneApi = null;
  function mountScene() {
    if (!window.CTScene) { document.documentElement.classList.add('no-scene'); return; }
    try { sceneApi = window.CTScene.mount($('scene'), { still: reduce }); }
    catch (e) { document.documentElement.classList.add('no-scene'); }
    onScroll();
  }
  var topbar = $('topbar'), hero = $('top');
  function onScroll() {
    var y = window.scrollY, hh = hero.offsetHeight, max = Math.max(1, document.documentElement.scrollHeight - innerHeight);
    var p = Math.min(1, y / (hh * 0.9));
    if (sceneApi) sceneApi.setProgress(p, y / max);
    veil.style.opacity = Math.min(1, Math.max(0, (y - hh * 0.4) / (hh * 0.6))).toFixed(3);
    topbar.classList.toggle('solid', y > hh * 0.6);
  }
  var veil = $('veil'), ticking = false;
  addEventListener('scroll', function () { if (!ticking) { ticking = true; requestAnimationFrame(function () { ticking = false; onScroll(); }); } }, { passive: true });
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mountScene); else setTimeout(mountScene, 0);
  // rest the scene while the studio fills the screen
  var studioOn = false;
  if ('IntersectionObserver' in window) new IntersectionObserver(function (en) { studioOn = en[0].intersectionRatio > 0.55; if (sceneApi) sceneApi.setVisible(!studioOn); }, { threshold: [0, 0.55, 0.8] }).observe($('sheet'));

  /* ---------- reveal on scroll ---------- */
  var rv = document.querySelectorAll('.fix, .table-wrap, .honest-col, .faq details, .sec-head');
  if (!reduce && 'IntersectionObserver' in window) {
    rv.forEach(function (el) { el.classList.add('rv'); });
    var io = new IntersectionObserver(function (en) { en.forEach(function (e) { if (e.isIntersecting) { e.target.classList.add('in'); io.unobserve(e.target); } }); }, { rootMargin: '0px 0px -8% 0px' });
    rv.forEach(function (el) { io.observe(el); });
  }

  /* ---------- analysis of the sample (real numbers for the pictures) ---------- */
  var A = null;
  function decodeSample(buf) {
    var OAC = window.OfflineAudioContext || window.webkitOfflineAudioContext;
    var c = new OAC(1, 44100, 44100);
    return new Promise(function (res, rej) { var p = c.decodeAudioData(buf, res, rej); if (p && p.then) p.then(res, rej); });
  }
  function analyse(ab) {
    var fs = ab.sampleRate, x = Float32Array.from(ab.getChannelData(0));
    var s = { highpass: true, hum: 'auto', noise: 0.6, level: 0.8, compress: true, minPause: 1 };
    var st = [x];
    var hp = CT.filter(x, CT.rbj('highpass', 80, 0.707, fs)); st.push(hp);
    var hum = CT.detectHum(x, fs), nh = hum.base ? CT.dehum(hp, fs, hum.base) : hp; st.push(nh);
    var nr = CT.denoise(nh, fs, s.noise).out; st.push(nr);
    var lv = CT.level(nr, fs, s.level), cp = CT.compress(lv.out, fs, { threshold: lv.levels.speech + 3 }); st.push(cp);
    var cl = CT.clean(x, fs, s);
    var P = CT.PRESETS.podcast, cut = CT.cutPauses(cl.out, fs, cl.pauses, { mid: 0.5, start: P.edges[0], end: P.edges[1] }); st.push(cut.out);
    var fin = CT.finish(cut.out, fs, P, true).out; st.push(fin);
    var plain = CT.finish(x, fs, P, false).out;    // the original at the same loudness, for fair listening
    return { fs: fs, x: x, stages: st, final: fin, plain: plain, cuts: cut.cuts, pauses: cl.pauses, hum: hum, rb: CT.report(x, fs), ra: CT.report(fin, fs) };
  }
  function envDb(x, fs, cols, total) {
    var out = new Float32Array(cols), per = total * fs / cols;
    for (var c = 0; c < cols; c++) {
      var a = Math.floor(c * per), b = Math.floor((c + 1) * per);
      if (a >= x.length) { out[c] = -1; continue; }
      var d = CT.ampDb(CT.rms(x, a, Math.min(x.length, b)));
      out[c] = Math.max(0, Math.min(1, (d + 66) / 60));
    }
    return out;
  }
  function sizeCanvas(c) {
    var r = c.getBoundingClientRect(), d = Math.min(2, devicePixelRatio || 1);
    c.width = Math.max(1, Math.round(r.width * d)); c.height = Math.max(1, Math.round(r.height * d));
    return d;
  }
  function bars(g, env, x0, y0, w, h, color, gap) {
    var n = env.length, bw = w / n, mid = y0 + h / 2;
    g.fillStyle = color;
    for (var i = 0; i < n; i++) {
      if (env[i] < 0) continue;
      var v = Math.max(0.012, env[i]) * h * 0.48;
      g.fillRect(x0 + i * bw, mid - v, Math.max(1, bw - (gap || 0)), v * 2);
    }
  }

  /* ---------- hero card: sample before / after ---------- */
  var heroVer = 'before', heroCtx = null, heroSrc = null, heroStart = 0, heroOff = 0, heroBufs = null, heroRaf = 0;
  function heroDraw() {
    if (!A) return;
    var c = $('heroWave'), d = sizeCanvas(c), g = c.getContext('2d'), W = c.width, H = c.height, total = A.rb.seconds;
    g.clearRect(0, 0, W, H);
    var n = Math.round(W / (4 * d)), eb = envDb(A.x, A.fs, n, total), ea = envDb(A.final, A.fs, n, total);
    bars(g, heroVer === 'before' ? ea : eb, 0, 0, W, H, 'rgba(255,255,255,.16)', d);
    bars(g, heroVer === 'before' ? eb : ea, 0, 0, W, H, heroVer === 'before' ? '#e6c3a3' : '#9fb0ff', d);
    var t = heroPos(), dur = heroVer === 'before' ? A.rb.seconds : A.ra.seconds;
    if (heroSrc || heroOff > 0) { g.fillStyle = '#fff'; g.fillRect(Math.min(W - 2 * d, t / total * W), 0, 2 * d, H); }
    var stats = { lufs: heroVer === 'before' ? A.rb.lufs : A.ra.lufs, floor: heroVer === 'before' ? A.rb.acx.floor : A.ra.acx.floor, len: dur };
    document.querySelector('#heroStats [data-k="lufs"]').textContent = stats.lufs.toFixed(1).replace('-', '\u2212') + ' LUFS';
    document.querySelector('#heroStats [data-k="floor"]').textContent = stats.floor.toFixed(0).replace('-', '\u2212') + ' dB';
    document.querySelector('#heroStats [data-k="len"]').textContent = stats.len.toFixed(1) + ' s';
  }
  function heroPos() { return heroSrc ? heroCtx.currentTime - heroStart : heroOff; }
  function heroStop() { if (heroSrc) { heroOff = heroPos(); heroSrc.onended = null; try { heroSrc.stop(); } catch (e) {} heroSrc = null; } $('heroPlay').classList.remove('is-playing'); $('heroPlay').setAttribute('aria-pressed', 'false'); $('heroPlay').querySelector('.lbl').textContent = 'Hear the sample'; cancelAnimationFrame(heroRaf); heroDraw(); }
  function heroPlay() {
    if (!A) return;
    var AC = window.AudioContext || window.webkitAudioContext;
    if (!heroCtx) heroCtx = new AC();
    heroCtx.resume();
    if (!heroBufs) heroBufs = {
      before: mk(A.x), after: mk(A.final)
    };
    function mk(x) { var b = heroCtx.createBuffer(1, x.length, A.fs); b.getChannelData(0).set(x); return b; }
    var buf = heroBufs[heroVer]; if (heroOff >= buf.duration - 0.05) heroOff = 0;
    heroSrc = heroCtx.createBufferSource(); heroSrc.buffer = buf;
    // Before and After play at the same comfortable loudness, so you hear the cleanup, not a jump in volume
    var lu = CT.integrated([buf.getChannelData(0), buf.getChannelData(0)], buf.sampleRate), vol = heroCtx.createGain();
    vol.gain.value = isFinite(lu) ? CT.fromDb(Math.max(-12, Math.min(12, -20 - lu))) : 1;
    heroSrc.connect(vol); vol.connect(heroCtx.destination);
    heroSrc.onended = function () { heroSrc = null; heroOff = 0; heroStop(); };
    heroSrc.start(0, heroOff); heroStart = heroCtx.currentTime - heroOff;
    $('heroPlay').classList.add('is-playing'); $('heroPlay').setAttribute('aria-pressed', 'true'); $('heroPlay').querySelector('.lbl').textContent = 'Pause';
    window.CTStudio && window.CTStudio.pause && window.CTStudio.pause();
    (function loop() { heroDraw(); heroRaf = requestAnimationFrame(loop); })();
  }
  $('heroPlay').addEventListener('click', function () { if (!A) { pending = true; return; } if (heroSrc) heroStop(); else heroPlay(); });
  var pending = false;
  document.querySelectorAll('#heroCard [data-ver]').forEach(function (b) {
    b.addEventListener('click', function () {
      if (b.dataset.ver === heroVer || !A) return;
      var was = !!heroSrc, t = heroPos(); if (was) heroStop();
      heroOff = b.dataset.ver === 'after' ? CT.toOutput(t * A.fs, A.cuts) / A.fs : CT.toOriginal(t * A.fs, A.cuts) / A.fs;
      heroVer = b.dataset.ver;
      document.querySelectorAll('#heroCard [data-ver]').forEach(function (o) { o.setAttribute('aria-pressed', String(o === b)); });
      segUpdate(b.parentNode);
      if (was) heroPlay(); else heroDraw();
    });
  });
  $('heroWave').addEventListener('click', function (e) {
    if (!A) return;
    var r = this.getBoundingClientRect(), t = (e.clientX - r.left) / r.width * A.rb.seconds, dur = heroVer === 'before' ? A.rb.seconds : A.ra.seconds;
    var was = !!heroSrc; if (was) heroStop(); heroOff = Math.min(t, dur - 0.05); if (was) heroPlay(); else heroDraw();
  });

  /* ---------- the five pictures ---------- */
  var INK = '#14171f', MUTED = '#737a8a', BEFORE = '#a8907b', AFTER = '#2d4bff', GRID = 'rgba(20,23,31,.08)';
  function font(g, d, px, w) { g.font = (w || 500) + ' ' + px * d + 'px "Familjen Grotesk", system-ui, sans-serif'; }
  function spectrum(x, fs, a, b, N) {
    var re = new Float64Array(N), im = new Float64Array(N), acc = new Float64Array(N / 2 + 1), cnt = 0;
    for (var s = a; s + N <= b; s += N / 2) {
      for (var i = 0; i < N; i++) { var w = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / N); re[i] = x[s + i] * w; im[i] = 0; }
      CT.fft(re, im, false);
      for (var k = 0; k <= N / 2; k++) acc[k] += re[k] * re[k] + im[k] * im[k];
      cnt++;
    }
    for (k = 0; k <= N / 2; k++) acc[k] = 10 * Math.log10(acc[k] / Math.max(1, cnt) / (N * N / 4) * 4 + 1e-14);
    return acc;
  }
  function quietRange() {
    // the longest pause in the middle of the original (not at the edges)
    var best = null;
    A.pauses.forEach(function (p) { if (!p.edge && (!best || p.end - p.start > best.end - best.start)) best = p; });
    return best || A.pauses[0];
  }
  function axisLabel(g, d, text, x, y, align) { font(g, d, 12); g.fillStyle = MUTED; g.textAlign = align || 'left'; g.fillText(text, x, y); }
  function legend(g, d, W, items) {
    font(g, d, 12.5, 600); var x = W - 12 * d; g.textAlign = 'right';
    for (var i = items.length - 1; i >= 0; i--) { var it = items[i]; g.fillStyle = it[1]; g.fillText(it[0], x, 18 * d); x -= g.measureText(it[0]).width + 10 * d; g.fillRect(x, 12 * d, 8 * d, 8 * d); x -= 14 * d; }
  }
  var pics = {
    noise: function (c) {
      var d = sizeCanvas(c), g = c.getContext('2d'), W = c.width, H = c.height, q = quietRange();
      var mid = Math.round((q.start + q.end) / 2), a = Math.max(0, mid - 8192), b = Math.min(A.x.length, mid + 8192);
      var sb = spectrum(A.plain, A.fs, a, b, 2048);
      // same moment in the cleaned file
      var oa = Math.round(CT.toOutput(a, A.cuts)), ob = Math.min(A.final.length, oa + Math.min(b - a, 8192));
      var pq = CT.toOutput(q.start, A.cuts), pe = CT.toOutput(q.end, A.cuts);
      oa = Math.round(pq + 200); ob = Math.round(Math.max(oa + 2048, pe - 200));
      var sa = spectrum(A.final, A.fs, oa, Math.min(A.final.length, ob), 2048);
      var L = 46 * d, R = W - 14 * d, T = 30 * d, B = H - 28 * d, lo = -120, hi = -40;
      function X(f) { return L + (Math.log(f / 50) / Math.log(11000 / 50)) * (R - L); }
      function Y(v) { return B - (Math.max(lo, Math.min(hi, v)) - lo) / (hi - lo) * (B - T); }
      g.clearRect(0, 0, W, H); g.strokeStyle = GRID; g.lineWidth = d;
      [100, 1000, 10000].forEach(function (f) { g.beginPath(); g.moveTo(X(f), T); g.lineTo(X(f), B); g.stroke(); axisLabel(g, d, f >= 1000 ? f / 1000 + ' kHz' : f + ' Hz', X(f), H - 10 * d, 'center'); });
      [-60, -80, -100].forEach(function (v) { g.beginPath(); g.moveTo(L, Y(v)); g.lineTo(R, Y(v)); g.stroke(); axisLabel(g, d, v + ' dB', L - 6 * d, Y(v) + 4 * d, 'right'); });
      [[sb, BEFORE], [sa, AFTER]].forEach(function (pair) {
        var s = pair[0]; g.strokeStyle = pair[1]; g.lineWidth = 2 * d; g.beginPath(); var first = true;
        for (var k = 2; k < s.length; k++) { var f = k * A.fs / 2048; if (f < 50 || f > 11000) continue; var v = s[k]; if (first) { g.moveTo(X(f), Y(v)); first = false; } else g.lineTo(X(f), Y(v)); }
        g.stroke();
      });
      legend(g, d, W, [['Before', BEFORE], ['After', AFTER]]); axisLabel(g, d, 'Sound in a pause, by pitch', L, 18 * d);
      setNum('noise', 'Room noise in pauses: ' + fmt(A.rb.acx.floor) + ' dB \u2192 ' + fmt(A.ra.acx.floor) + ' dB, even after the voice got ' + Math.round(A.ra.lufs - A.rb.lufs) + ' dB louder.');
    },
    hum: function (c) {
      var d = sizeCanvas(c), g = c.getContext('2d'), W = c.width, H = c.height, q = quietRange();
      var a = q.start + 1000, b = q.end - 1000, N = 8192;
      if (b - a < N) { b = Math.min(A.x.length, a + N + 1); }
      var sb = spectrum(A.x, A.fs, a, b, N), cleanHum = A.stages[2], sa = spectrum(cleanHum, A.fs, a, b, N), s1 = spectrum(A.stages[1], A.fs, a, b, N);
      var L = 46 * d, R = W - 14 * d, T = 30 * d, B = H - 28 * d, f0 = 30, f1 = 420, lo = -110, hi = -40;
      function X(f) { return L + (f - f0) / (f1 - f0) * (R - L); }
      function Y(v) { return B - (Math.max(lo, Math.min(hi, v)) - lo) / (hi - lo) * (B - T); }
      g.clearRect(0, 0, W, H); g.strokeStyle = GRID; g.lineWidth = d;
      var base = A.hum.base || 60;
      for (var f = base; f < f1; f += base) { g.beginPath(); g.moveTo(X(f), T); g.lineTo(X(f), B); g.stroke(); axisLabel(g, d, f + '', X(f), H - 10 * d, 'center'); }
      [[s1, BEFORE], [sa, AFTER]].forEach(function (pair) {
        var s = pair[0]; g.strokeStyle = pair[1]; g.lineWidth = 2 * d; g.beginPath(); var first = true;
        for (var k = 1; k < s.length; k++) { var fr = k * A.fs / N; if (fr < f0 || fr > f1) continue; if (first) { g.moveTo(X(fr), Y(s[k])); first = false; } else g.lineTo(X(fr), Y(s[k])); }
        g.stroke();
      });
      legend(g, d, W, [['Before', BEFORE], ['After', AFTER]]); axisLabel(g, d, 'Low notes in a pause (Hz)', L, 18 * d);
      var k120 = Math.round(base * 2 * N / A.fs), drop = s1[k120] - sa[k120];
      setNum('hum', A.hum.base ? 'Found ' + A.hum.base + ' Hz hum. The ' + base * 2 + ' Hz buzz dropped by ' + Math.round(drop) + ' dB.' : 'No hum in this sample.');
    },
    level: function (c) {
      var d = sizeCanvas(c), g = c.getContext('2d'), W = c.width, H = c.height;
      // phrases: speech between gaps of at least 0.45 s (found on the cleaned timeline, which matches the original)
      var gaps = CT.findPauses(A.stages[4], A.fs, { minPause: 0.45 }), segs = [], s0 = 0;
      gaps.forEach(function (p) { if (p.start > s0) segs.push([s0, p.start]); s0 = p.end; });
      if (s0 < A.x.length) segs.push([s0, A.x.length]);
      segs = segs.filter(function (s) { return s[1] - s[0] > A.fs * 0.9; }).slice(0, 8);
      function lvl(x, a, b) { return CT.ampDb(CT.rms(x, a, b)); }
      var vb = segs.map(function (s) { return lvl(A.plain, s[0], s[1]); });
      var va = segs.map(function (s) { return lvl(A.final, Math.round(CT.toOutput(s[0], A.cuts)), Math.round(CT.toOutput(s[1], A.cuts))); });
      var L = 46 * d, R = W - 14 * d, T = 34 * d, B = H - 28 * d, lo = -36, hi = -12;
      function Y(v) { return B - (Math.max(lo, Math.min(hi, v)) - lo) / (hi - lo) * (B - T); }
      g.clearRect(0, 0, W, H); g.strokeStyle = GRID; g.lineWidth = d;
      [-15, -20, -25, -30, -35].forEach(function (v) { g.beginPath(); g.moveTo(L, Y(v)); g.lineTo(R, Y(v)); g.stroke(); axisLabel(g, d, v + ' dB', L - 6 * d, Y(v) + 4 * d, 'right'); });
      var n = segs.length, slot = (R - L) / n, bw = Math.min(26 * d, slot / 3.2);
      for (var i = 0; i < n; i++) {
        var cx = L + slot * (i + 0.5);
        g.fillStyle = BEFORE; g.fillRect(cx - bw - 2 * d, Y(vb[i]), bw, B - Y(vb[i]));
        g.fillStyle = AFTER; g.fillRect(cx + 2 * d, Y(va[i]), bw, B - Y(va[i]));
        axisLabel(g, d, n > 5 ? String(i + 1) : 'Part ' + (i + 1), cx, H - 10 * d, 'center');
      }
      legend(g, d, W, [['Before', BEFORE], ['After', AFTER]]); axisLabel(g, d, 'Average level of each part', L, 18 * d);
      var spread = function (v) { return Math.max.apply(null, v) - Math.min.apply(null, v); };
      setNum('level', 'Gap between the quietest and loudest part: ' + spread(vb).toFixed(0) + ' dB \u2192 ' + spread(va).toFixed(0) + ' dB.');
    },
    pauses: function (c) {
      var d = sizeCanvas(c), g = c.getContext('2d'), W = c.width, H = c.height, total = A.rb.seconds;
      var L = 16 * d, R = W - 16 * d, lane = 46 * d, n = Math.round((R - L) / (3 * d));
      var eb = envDb(A.plain, A.fs, n, total), ea = envDb(A.final, A.fs, n, total);
      g.clearRect(0, 0, W, H);
      var y1 = 48 * d, y2 = y1 + lane + 46 * d;
      axisLabel(g, d, 'Before: ' + total.toFixed(1) + ' s', L, y1 - 10 * d); axisLabel(g, d, 'After: ' + A.ra.seconds.toFixed(1) + ' s', L, y2 - 10 * d);
      g.fillStyle = 'rgba(20,23,31,.04)'; g.fillRect(L, y1, R - L, lane); g.fillRect(L, y2, R - L, lane);
      bars(g, eb, L, y1, R - L, lane, BEFORE, d); bars(g, ea, L, y2, R - L, lane, AFTER, d);
      var xa = L + A.ra.seconds / total * (R - L);
      g.strokeStyle = AFTER; g.setLineDash([4 * d, 4 * d]); g.lineWidth = d; g.beginPath(); g.moveTo(xa, y2 - 4 * d); g.lineTo(xa, y2 + lane + 4 * d); g.stroke(); g.setLineDash([]);
      setNum('pauses', fmtS(total) + ' \u2192 ' + fmtS(A.ra.seconds) + ': ' + Math.round((1 - A.ra.seconds / total) * 100) + '% shorter, every word kept.');
    },
    loud: function (c) {
      var d = sizeCanvas(c), g = c.getContext('2d'), W = c.width, H = c.height;
      var L = 24 * d, R = W - 24 * d, y = H / 2 + 6 * d, lo = -36, hi = -6;
      function X(v) { return L + (v - lo) / (hi - lo) * (R - L); }
      g.clearRect(0, 0, W, H);
      var grad = g.createLinearGradient(L, 0, R, 0); grad.addColorStop(0, 'rgba(20,23,31,.06)'); grad.addColorStop(1, 'rgba(20,23,31,.12)');
      g.fillStyle = grad; g.fillRect(L, y - 10 * d, R - L, 20 * d);
      g.fillStyle = 'rgba(45,75,255,.16)'; g.fillRect(X(-17), y - 10 * d, X(-15) - X(-17), 20 * d);
      for (var v = lo; v <= hi; v += 6) { g.fillStyle = MUTED; g.fillRect(X(v), y + 14 * d, d, 6 * d); axisLabel(g, d, String(v).replace('-', '\u2212'), X(v), y + 34 * d, 'center'); }
      function mark(val, col, label, up) {
        var x = X(val); g.fillStyle = col; g.beginPath(); g.arc(x, y, 9 * d, 0, Math.PI * 2); g.fill();
        font(g, d, 14, 650); g.textAlign = 'center'; g.fillText(label, x, up ? y - 22 * d : y - 22 * d);
      }
      mark(A.rb.lufs, BEFORE, 'Before ' + fmt(A.rb.lufs, 1));
      mark(A.ra.lufs, AFTER, 'After ' + fmt(A.ra.lufs, 1));
      axisLabel(g, d, 'Loudness in LUFS (podcast target \u221216 \u00b1 1)', L, 22 * d);
      setNum('loud', fmt(A.rb.lufs, 1) + ' \u2192 ' + fmt(A.ra.lufs, 1) + ' LUFS, true peak ' + fmt(A.ra.truePeak, 1) + ' dB.');
    }
  };
  function fmt(v, dp) { return v.toFixed(dp || 0).replace('-', '\u2212'); }
  function fmtS(s) { return s.toFixed(1) + ' s'; }
  function setNum(k, t) { var el = document.querySelector('[data-num="' + k + '"]'); if (el) el.textContent = t; }
  function drawPics() { if (!A) return; document.querySelectorAll('.fix-pic').forEach(function (c) { try { pics[c.dataset.pic](c); } catch (e) { console.error(e); } }); }

  /* ---------- the six steps ---------- */
  var CAPS = ['Original', 'After the rumble filter', 'After the hum filter', 'After noise reduction', 'After leveling', 'After shortening pauses', 'Finished: \u221216 LUFS'];
  var chainEnv = null, chainPos = 0, capIdx = 0;
  function chainDraw() {
    if (!A) return;
    var c = $('chainWave'), d = sizeCanvas(c), g = c.getContext('2d'), W = c.width, H = c.height, total = A.rb.seconds;
    var n = Math.round((W - 32 * d) / (4 * d));
    if (!chainEnv || chainEnv.n !== n) { chainEnv = A.stages.map(function (x) { return envDb(x, A.fs, n, total); }); chainEnv.n = n; }
    var i = Math.floor(chainPos), f = chainPos - i, a = chainEnv[Math.min(6, i)], b = chainEnv[Math.min(6, i + 1)], mix = new Float32Array(n);
    var e = f * f * (3 - 2 * f);
    for (var k = 0; k < n; k++) { var va = a[k] < 0 ? 0 : a[k], vb = b[k] < 0 ? 0 : b[k]; mix[k] = (a[k] < 0 && b[k] < 0) ? -1 : va + (vb - va) * e; }
    g.clearRect(0, 0, W, H);
    g.strokeStyle = GRID; g.lineWidth = d;
    [0.25, 0.5, 0.75].forEach(function (p) { g.beginPath(); g.moveTo(16 * d, H * p); g.lineTo(W - 16 * d, H * p); g.stroke(); });
    var col = chainPos < 0.5 ? BEFORE : AFTER;
    bars(g, mix, 16 * d, 20 * d, W - 32 * d, H - 40 * d, col, d);
    var idx = Math.round(chainPos);
    if (idx !== capIdx) { capIdx = idx; swapCap(CAPS[idx]); }
  }
  function swapCap(text) {
    var cap = $('chainCap');
    if (!hasGsap || reduce) { cap.textContent = text; return; }
    var old = cap.querySelector('span') || (function () { var s = document.createElement('span'); s.textContent = cap.textContent; cap.textContent = ''; cap.appendChild(s); return s; })();
    var nu = document.createElement('span'); nu.textContent = text; nu.style.position = 'absolute'; nu.style.left = 0; nu.style.top = 0; cap.appendChild(nu);
    gsap.fromTo(nu, { yPercent: 105 }, { yPercent: 0, duration: 0.5, ease: 'power3.out', onComplete: function () { nu.style.position = ''; } });
    gsap.to(old, { yPercent: -105, duration: 0.5, ease: 'power3.out', onComplete: function () { old.remove(); } });
  }
  var steps = document.querySelectorAll('#steps li');
  function setStep(k) { steps.forEach(function (li, i) { li.classList.toggle('on', i === k); }); }
  setStep(0);
  function setupChain() {
    if (!hasGsap) { steps.forEach(function (li) { li.classList.add('on'); }); chainPos = 6; chainDraw(); return; }
    var mm = gsap.matchMedia();
    mm.add('(min-width: 961px)', function () {
      ScrollTrigger.create({
        trigger: '#chainPin', start: 'top top', end: '+=' + Math.round(innerHeight * 2.6), pin: true, scrub: reduce ? false : 0.6,
        onUpdate: function (self) { chainPos = Math.min(6, self.progress * 6.4); setStep(Math.min(5, Math.floor(chainPos > 0 ? (chainPos - 0.0001) : 0))); chainDraw(); }
      });
    });
    mm.add('(max-width: 960px)', function () {
      steps.forEach(function (li, i) {
        ScrollTrigger.create({ trigger: li, start: 'top 70%', end: 'bottom 30%', onToggle: function (self) { if (self.isActive) { setStep(i); var from = { v: chainPos }; gsap.to(from, { v: i + 1, duration: reduce ? 0 : 0.8, ease: 'power2.out', onUpdate: function () { chainPos = from.v; chainDraw(); } }); } } });
      });
    });
  }

  /* ---------- start ---------- */
  function start() {
    fetch('assets/sample.wav').then(function (r) { return r.arrayBuffer(); }).then(decodeSample).then(function (ab) {
      var go = function () {
        A = analyse(ab);
        heroDraw(); drawPics(); chainDraw(); setupChain();
        if (hasGsap) ScrollTrigger.refresh();
        if (pending) heroPlay();
      };
      (window.requestIdleCallback || function (f) { setTimeout(f, 200); })(go, { timeout: 1500 });
    }).catch(function (e) { console.warn('Sample analysis skipped:', e); setupChain(); });
  }
  start();
  var rz = 0;
  addEventListener('resize', function () { clearTimeout(rz); rz = setTimeout(function () { chainEnv = null; heroDraw(); drawPics(); chainDraw(); }, 150); });
})();
