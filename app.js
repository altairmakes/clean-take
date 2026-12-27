/* Clean Take studio: loading, recording, the engine, waveforms, playback and export. */
(function () {
  'use strict';
  var CT = window.CT;
  var MAX_SEC = 30 * 60;
  function $(id) { return document.getElementById(id); }
  function fmtTime(s) { s = Math.max(0, s || 0); var m = Math.floor(s / 60), r = Math.floor(s % 60); return m + ':' + (r < 10 ? '0' : '') + r; }
  function fmtDb(v, unit) { if (!isFinite(v)) return v < 0 ? 'silent' : '-'; return (v > 0 ? '+' : '') + v.toFixed(1).replace('-', '\u2212') + (unit ? ' ' + unit : ''); }

  var S = {
    name: '', fs: 44100, x: null, out: null, cuts: [], pauses: [], keep: [],
    before: null, after: null, peaksB: null, peaksA: null, hum: null,
    preset: 'podcast', ver: 'after', bufB: null, bufA: null, job: 0, ready: false
  };
  window.CTStudio = S;

  /* ---------- engine: a Web Worker, or the same code on the page if workers are blocked ---------- */
  var handlers = {}, worker = null, useLocal = false, local = { x: null, fs: 44100, cleaned: null };
  function onMessage(m) { var h = handlers[m.type]; if (h) h(m); }
  function localRun(m) {
    setTimeout(function () {
      try {
        if (m.cmd === 'load') { local.x = m.x; local.fs = m.fs; onMessage({ type: 'loaded', id: m.id, report: CT.report(m.x, m.fs), peaks: CT.peaks(m.x, 2400) }); }
        else if (m.cmd === 'clean') { var r = CT.clean(local.x, local.fs, m.s); local.cleaned = r.out; onMessage({ type: 'cleaned', id: m.id, hum: r.hum, pauses: r.pauses }); }
        else if (m.cmd === 'master') { var o = CT.master(local.cleaned, local.fs, m.pauses, m.keep, CT.PRESETS[m.preset], m.quiet); onMessage({ type: 'mastered', id: m.id, out: o.out, cuts: o.cuts, report: CT.report(o.out, local.fs), peaks: CT.peaks(o.out, Math.max(200, Math.round(2400 * o.out.length / local.x.length))) }); }
      } catch (e) { onMessage({ type: 'error', id: m.id, message: String(e.message || e) }); }
    }, 30);
  }
  var lastLoad = null, queue = [];
  // Start the worker right away, so the page keeps working if the connection drops later.
  function boot() {
    if (worker || useLocal) return;
    try {
      worker = new Worker('worker.js');
      worker.onmessage = function (e) { onMessage(e.data); };
      worker.onerror = function (e) {
        if (e && e.preventDefault) e.preventDefault();
        useLocal = true; worker = null;
        var redo = lastLoad ? [lastLoad] : [];
        queue.forEach(function (m) { if (m.cmd !== 'load') redo.push(m); });
        queue = []; redo.forEach(localRun);
      };
    } catch (err) { useLocal = true; worker = null; }
  }
  boot();
  function send(m, transfer) {
    if (m.cmd === 'load') { lastLoad = m; queue = []; }
    if (useLocal) return localRun(m);
    queue.push(m); if (queue.length > 6) queue.shift();
    try { worker.postMessage(m, transfer || []); }
    catch (err) { useLocal = true; worker = null; localRun(m); }
  }

  /* ---------- settings ---------- */
  function settings() {
    var hum = document.querySelector('#hum [aria-checked="true"]').dataset.hum;
    return {
      highpass: $('highpass').checked, compress: $('compress').checked,
      noise: +$('noise').value / 100, level: +$('level').value / 100,
      hum: hum === 'auto' ? 'auto' : hum === 'off' ? 'off' : +hum,
      minPause: +$('minPause').value
    };
  }

  /* ---------- views ---------- */
  function show(which) {
    ['start', 'recording', 'busy', 'editor'].forEach(function (id) { $(id).hidden = id !== which; });
    if (which === 'editor') requestAnimationFrame(draw);
  }
  function busy(text, p) { show('busy'); $('busyText').textContent = text; $('busyBar').style.width = Math.round((p || 0) * 100) + '%'; }
  function status(text, working) { var el = $('status'); el.textContent = text || ''; el.classList.toggle('working', !!working); }
  function fail(msg) { show('start'); alert(msg); }

  /* ---------- audio context ---------- */
  var ctx = null;
  function audio() {
    if (!ctx) {
      var AC = window.AudioContext || window.webkitAudioContext;
      try { ctx = new AC({ sampleRate: 44100 }); } catch (e) { ctx = new AC(); }
    }
    if (ctx.state === 'suspended') ctx.resume();
    return ctx;
  }
  function decode(buf) {
    var c = audio();
    return new Promise(function (res, rej) {
      var p = c.decodeAudioData(buf, res, rej);
      if (p && p.then) p.then(res, rej);
    });
  }

  /* ---------- loading ---------- */
  function load(arrayBuffer, name) {
    stop();
    S.ready = false; S.name = name || 'recording';
    busy('Reading the file…', 0.05);
    decode(arrayBuffer).then(function (ab) {
      if (ab.duration > MAX_SEC + 1) return fail('That file is ' + fmtTime(ab.duration) + ' long. Clean Take handles up to 30 minutes per file. Split it into parts and clean each one.');
      if (ab.duration < 0.5) return fail('That file is too short to clean.');
      var chs = []; for (var c = 0; c < ab.numberOfChannels; c++) chs.push(ab.getChannelData(c));
      S.fs = ab.sampleRate; S.x = CT.downmix(chs);
      S.bufB = bufferOf(S.x);
      S.keep = []; S.job++;
      busy('Measuring…', 0.1);
      send({ cmd: 'load', id: S.job, x: Float32Array.from(S.x), fs: S.fs });
    }, function () {
      fail('Your browser could not read that file. Try a WAV, MP3 or M4A, or the sound from an MP4 video.');
    });
  }
  function bufferOf(x) { var b = audio().createBuffer(1, x.length, S.fs); b.copyToChannel ? b.copyToChannel(x, 0) : b.getChannelData(0).set(x); return b; }

  handlers.loaded = function (m) {
    if (m.id !== S.job) return;
    S.before = m.report; S.peaksB = m.peaks;
    $('edName').textContent = S.name;
    $('edMeta').textContent = fmtTime(S.before.seconds) + ' \u00b7 ' + (S.fs / 1000).toFixed(1) + ' kHz \u00b7 mono mix';
    runClean(true);
  };
  handlers.progress = function (m) { if (m.id === S.job && !$('busy').hidden) busy('Cleaning…', 0.15 + m.p * 0.75); };
  handlers.error = function (m) { status(''); fail('Something went wrong while cleaning: ' + m.message); };

  var cleanTimer = 0, masterTimer = 0;
  function runClean(first) {
    clearTimeout(cleanTimer);
    S.job++;
    if (first) busy('Cleaning…', 0.15); else status('Cleaning…', true);
    send({ cmd: 'clean', id: S.job, s: settings() });
  }
  handlers.cleaned = function (m) {
    if (m.id !== S.job) return;
    // carry over "keep this pause" choices to pauses that overlap the old ones
    var old = S.pauses, oldKeep = S.keep;
    S.pauses = m.pauses; S.hum = m.hum;
    S.keep = S.pauses.map(function (p) {
      for (var i = 0; i < old.length; i++) if (oldKeep[i] && old[i].start < p.end && p.start < old[i].end) return true;
      return false;
    });
    humText();
    runMaster();
  };
  function runMaster() {
    clearTimeout(masterTimer);
    S.job++;
    status('Finishing…', true);
    var chosen = $('pausesOn').checked ? S.pauses.filter(function (p, i) { return !S.keep[i]; }) : [];
    send({ cmd: 'master', id: S.job, pauses: chosen, keep: +$('keep').value, preset: S.preset, quiet: +$('noise').value > 0 });
  }
  handlers.mastered = function (m) {
    if (m.id !== S.job) return;
    var wasPlaying = playing, pos = position();
    if (playing) stop(true);
    S.out = m.out; S.cuts = m.cuts; S.after = m.report; S.peaksA = m.peaks;
    S.bufA = bufferOf(S.out);
    S.ready = true;
    show('editor');
    meters(); draw();
    var saved = S.before.seconds - S.after.seconds;
    status(saved >= 0.5 ? 'Ready. ' + saved.toFixed(1) + ' s of pauses removed.' : 'Ready.');
    $('afterLen').textContent = fmtTime(S.after.seconds);
    if (wasPlaying) { offset = Math.min(pos, duration() - 0.05); play(); }
    else offset = Math.min(offset, duration());
    tick();
  };

  function humText() {
    var h = S.hum || {}, el = $('humHelp'), mode = settings().hum;
    if (mode === 'auto') el.textContent = h.base ? 'Found ' + h.base + ' Hz hum and removed it.' : 'No hum found in this recording.';
    else if (mode === 'off') el.textContent = 'Hum filter is off.';
    else el.textContent = 'Removing ' + mode + ' Hz hum and its harmonics.';
  }

  /* ---------- meters and checks ---------- */
  function meters() {
    var b = S.before, a = S.after, P = CT.PRESETS[S.preset];
    function set(sel, v) { var el = document.querySelector(sel); if (el) el.textContent = v; }
    [['b', b], ['a', a]].forEach(function (pair) {
      var k = pair[0], r = pair[1];
      set('[data-' + k + '="lufs"]', fmtDb(r.lufs, 'LUFS'));
      set('[data-' + k + '="tp"]', fmtDb(r.truePeak, 'dB'));
      set('[data-' + k + '="lra"]', isFinite(r.lra) ? r.lra.toFixed(1) + ' LU' : '-');
      set('[data-' + k + '="floor"]', fmtDb(r.acx.floor, 'dB'));
      set('[data-' + k + '="len"]', fmtTime(r.seconds));
    });
    var list = [];
    if (P.kind === 'acx') {
      list.push([a.acx.peakOk, 'Peaks ' + fmtDb(a.acx.peak, 'dB') + ' (at most \u22123)']);
      list.push([a.acx.rmsOk, 'RMS ' + fmtDb(a.acx.rms, 'dB') + ' (\u221223 to \u221218)']);
      list.push([a.acx.floorOk, 'Noise floor ' + fmtDb(a.acx.floor, 'dB') + ' (at most \u221260)']);
    } else {
      list.push([Math.abs(a.lufs - P.lufs) <= 1, 'Loudness ' + fmtDb(a.lufs, 'LUFS') + ' (target ' + fmtDb(P.lufs) + ')']);
      list.push([a.truePeak <= P.tp + 0.05, 'True peak ' + fmtDb(a.truePeak, 'dB') + ' (at most \u22121)']);
    }
    $('checks').innerHTML = '';
    list.forEach(function (it) { var li = document.createElement('li'); li.textContent = it[1]; if (!it[0]) li.className = 'no'; $('checks').appendChild(li); });
    var note = P.kind === 'acx'
      ? 'Saves a mono ' + (S.fs / 1000).toFixed(1) + ' kHz WAV. Convert it to a 192 kbps MP3 for ACX.'
      : 'Saves a stereo WAV (the same voice on both channels), measured at ' + fmtDb(a.lufs, 'LUFS') + '.';
    if (P.kind === 'acx' && !a.acx.floorOk) note += ' To pass the noise floor, raise "Background noise".';
    $('exportNote').textContent = note;
  }

  /* ---------- waveforms ---------- */
  function sizeCanvas(c) {
    var r = c.getBoundingClientRect(), d = Math.min(2, window.devicePixelRatio || 1);
    var w = Math.max(1, Math.round(r.width * d)), h = Math.max(1, Math.round(r.height * d));
    if (c.width !== w || c.height !== h) { c.width = w; c.height = h; }
    return d;
  }
  var stripe = null;
  function stripes(g, d) {
    if (stripe) return stripe;
    var c = document.createElement('canvas'); c.width = c.height = 10 * d;
    var x = c.getContext('2d'); x.strokeStyle = 'rgba(45,75,255,.38)'; x.lineWidth = 2 * d;
    x.beginPath(); x.moveTo(0, 10 * d); x.lineTo(10 * d, 0); x.moveTo(-5 * d, 5 * d); x.lineTo(5 * d, -5 * d); x.moveTo(5 * d, 15 * d); x.lineTo(15 * d, 5 * d); x.stroke();
    return (stripe = g.createPattern(c, 'repeat'));
  }
  function wave(g, peaks, x0, w, h, color) {
    var cols = peaks.length / 2, mid = h / 2;
    g.fillStyle = color;
    for (var px = 0; px < w; px++) {
      var a = Math.floor(px / w * cols), b = Math.max(a + 1, Math.floor((px + 1) / w * cols)), lo = 0, hi = 0;
      for (var i = a; i < b && i < cols; i++) { if (peaks[2 * i] < lo) lo = peaks[2 * i]; if (peaks[2 * i + 1] > hi) hi = peaks[2 * i + 1]; }
      var y1 = mid - Math.min(1, hi) * mid * 0.95, y2 = mid - Math.max(-1, lo) * mid * 0.95;
      g.fillRect(x0 + px, y1, 1, Math.max(1, y2 - y1));
    }
  }
  function draw() {
    if (!S.ready || $('editor').hidden) return;
    var cb = $('waveBefore'), ca = $('waveAfter'), d = sizeCanvas(cb); sizeCanvas(ca);
    var gb = cb.getContext('2d'), ga = ca.getContext('2d'), W = cb.width, H = cb.height;
    var total = S.before.seconds, pps = W / total;
    gb.clearRect(0, 0, W, H); ga.clearRect(0, 0, W, H);
    gb.fillStyle = 'rgba(20,23,31,.035)'; gb.fillRect(0, 0, W, H);
    ga.fillStyle = 'rgba(20,23,31,.035)'; ga.fillRect(0, 0, W, H);
    var on = $('pausesOn').checked;
    S.pauses.forEach(function (p, i) {
      var x0 = p.start / S.fs * pps, x1 = p.end / S.fs * pps;
      if (on && !S.keep[i]) { gb.fillStyle = 'rgba(45,75,255,.08)'; gb.fillRect(x0, 0, x1 - x0, H); gb.fillStyle = stripes(gb, d); gb.fillRect(x0, 0, x1 - x0, H); }
      else { gb.strokeStyle = 'rgba(20,23,31,.28)'; gb.setLineDash([4 * d, 4 * d]); gb.lineWidth = d; gb.strokeRect(x0 + d / 2, d / 2, x1 - x0 - d, H - d); gb.setLineDash([]); }
    });
    wave(gb, S.peaksB, 0, Math.round(W), H, '#a8907b');
    var wa = Math.round(S.after.seconds * pps);
    wave(ga, S.peaksA, 0, Math.min(W, wa), H, '#2d4bff');
    if (wa < W - 2) {
      ga.fillStyle = 'rgba(20,23,31,.05)'; ga.fillRect(wa, 0, W - wa, H);
      ga.fillStyle = '#737a8a'; ga.font = (13 * d) + 'px "Familjen Grotesk", system-ui, sans-serif'; ga.textBaseline = 'middle';
      var label = (total - S.after.seconds).toFixed(1) + ' s shorter';
      if (W - wa > ga.measureText(label).width + 20 * d) ga.fillText(label, wa + 10 * d, H / 2);
    }
    // playhead on both lanes
    var t = position(), tb = S.ver === 'after' ? CT.toOriginal(t * S.fs, S.cuts) / S.fs : t, ta = S.ver === 'after' ? t : CT.toOutput(t * S.fs, S.cuts) / S.fs;
    gb.fillStyle = S.ver === 'before' ? '#14171f' : 'rgba(20,23,31,.35)'; gb.fillRect(Math.round(tb * pps), 0, 2 * d, H);
    ga.fillStyle = S.ver === 'after' ? '#14171f' : 'rgba(20,23,31,.35)'; ga.fillRect(Math.round(ta * pps), 0, 2 * d, H);
  }
  addEventListener('resize', function () { stripe = null; draw(); });

  /* ---------- playback ---------- */
  var src = null, playing = false, offset = 0, startedAt = 0, raf = 0;
  function duration() { return S.ver === 'after' ? (S.after ? S.after.seconds : 0) : (S.before ? S.before.seconds : 0); }
  function position() { return playing ? Math.min(duration(), audio().currentTime - startedAt) : offset; }
  function play() {
    if (!S.ready) return;
    var c = audio();
    if (offset >= duration() - 0.05) offset = 0;
    src = c.createBufferSource(); src.buffer = S.ver === 'after' ? S.bufA : S.bufB;
    // both versions play at the same comfortable loudness (-20 LUFS); the download keeps the full target
    var rep = S.ver === 'after' ? S.after : S.before, vol = c.createGain();
    vol.gain.value = rep && isFinite(rep.lufs) ? CT.fromDb(Math.max(-12, Math.min(12, -20 - rep.lufs))) : 1;
    src.connect(vol); vol.connect(c.destination);
    var me = src;
    src.onended = function () { if (src === me && playing) { playing = false; offset = 0; ui(); } };
    src.start(0, offset); startedAt = c.currentTime - offset; playing = true; ui(); tick();
  }
  function stop(keepPos) {
    if (src) { try { src.onended = null; src.stop(); } catch (e) {} src = null; }
    if (playing) offset = keepPos === false ? 0 : position();
    playing = false; ui();
  }
  function ui() { $('play').classList.toggle('is-playing', playing); $('play').setAttribute('aria-label', playing ? 'Pause' : 'Play'); }
  function tick() {
    cancelAnimationFrame(raf);
    $('clock').textContent = fmtTime(position()) + ' / ' + fmtTime(duration());
    draw();
    if (playing) raf = requestAnimationFrame(tick);
  }
  function setVersion(v) {
    if (v === S.ver) return;
    var was = playing, t = position();
    stop();
    var mapped = v === 'after' ? CT.toOutput(t * S.fs, S.cuts) / S.fs : CT.toOriginal(t * S.fs, S.cuts) / S.fs;
    S.ver = v; offset = Math.max(0, Math.min(mapped, duration()));
    document.querySelectorAll('#abSeg button').forEach(function (b) { b.setAttribute('aria-pressed', String(b.dataset.ab === v)); });
    window.CTSeg && window.CTSeg.update($('abSeg'));
    if (was) play(); else tick();
  }
  function seek(t, ver) {
    if (ver !== S.ver) t = ver === 'after' ? CT.toOriginal(t * S.fs, S.cuts) / S.fs : CT.toOutput(t * S.fs, S.cuts) / S.fs;
    var was = playing; stop(); offset = Math.max(0, Math.min(t, duration() - 0.01));
    if (was) play(); else tick();
  }

  $('play').addEventListener('click', function () { if (playing) stop(); else play(); });
  document.querySelectorAll('#abSeg button').forEach(function (b) { b.addEventListener('click', function () { setVersion(b.dataset.ab); }); });
  $('waveBefore').addEventListener('click', function (e) {
    if (!S.ready) return;
    var r = this.getBoundingClientRect(), t = (e.clientX - r.left) / r.width * S.before.seconds, smp = t * S.fs;
    if ($('pausesOn').checked) for (var i = 0; i < S.pauses.length; i++) {
      if (smp >= S.pauses[i].start && smp <= S.pauses[i].end) { S.keep[i] = !S.keep[i]; draw(); clearTimeout(masterTimer); masterTimer = setTimeout(runMaster, 120); return; }
    }
    seek(t, 'before');
  });
  $('waveAfter').addEventListener('click', function (e) {
    if (!S.ready) return;
    var r = this.getBoundingClientRect(), t = (e.clientX - r.left) / r.width * S.before.seconds;
    if (t <= S.after.seconds) seek(t, 'after');
  });
  document.addEventListener('keydown', function (e) {
    if (e.code !== 'Space' || !S.ready || $('editor').hidden) return;
    var tag = (e.target.tagName || '').toLowerCase();
    if (tag === 'input' || tag === 'select' || tag === 'button' || tag === 'textarea') return;
    var r = $('editor').getBoundingClientRect(); if (r.bottom < 0 || r.top > innerHeight) return;
    e.preventDefault(); if (playing) stop(); else play();
  });

  /* ---------- controls ---------- */
  function rangeFill(el) { el.style.setProperty('--p', el.value + '%'); }
  ['noise', 'level'].forEach(function (id) {
    var el = $(id); rangeFill(el);
    el.addEventListener('input', function () { rangeFill(el); $(id + 'Out').textContent = el.value + '%'; });
    el.addEventListener('change', function () { if (S.x) runClean(); });
  });
  ['highpass', 'compress'].forEach(function (id) { $(id).addEventListener('change', function () { if (S.x) runClean(); }); });
  $('minPause').addEventListener('change', function () { if (S.x) runClean(); });
  $('keep').addEventListener('change', function () { if (S.x) runMaster(); });
  $('pausesOn').addEventListener('change', function () { $('pauseNums').style.opacity = this.checked ? 1 : 0.45; $('laneHelp').style.visibility = this.checked ? 'visible' : 'hidden'; if (S.x) runMaster(); });
  function radio(groupId, attr, fn) {
    var btns = document.querySelectorAll('#' + groupId + ' [role="radio"]');
    btns.forEach(function (b) {
      b.addEventListener('click', function () {
        btns.forEach(function (o) { o.setAttribute('aria-checked', String(o === b)); });
        window.CTSeg && window.CTSeg.update($(groupId));
        fn(b.dataset[attr]);
      });
      b.addEventListener('keydown', function (e) {
        var i = Array.prototype.indexOf.call(btns, b), n = btns.length, j = -1;
        if (e.key === 'ArrowRight' || e.key === 'ArrowDown') j = (i + 1) % n;
        if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') j = (i - 1 + n) % n;
        if (j >= 0) { e.preventDefault(); btns[j].focus(); btns[j].click(); }
      });
    });
  }
  radio('presets', 'preset', function (v) { S.preset = v; if (S.x) runMaster(); });
  radio('hum', 'hum', function () { humText(); if (S.x) runClean(); });

  /* ---------- export ---------- */
  $('download').addEventListener('click', function () {
    if (!S.ready) return;
    var P = CT.PRESETS[S.preset], chs = P.kind === 'acx' ? [S.out] : [S.out, S.out];
    var buf = CT.encodeWav(chs, S.fs, +$('bits').value), blob = new Blob([buf], { type: 'audio/wav' });
    var a = document.createElement('a'), base = S.name.replace(/\.[^.]+$/, '') || 'recording';
    a.href = URL.createObjectURL(blob); a.download = base + '-clean.wav';
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 4000);
  });
  $('newFile').addEventListener('click', function () { stop(false); S.ready = false; S.x = null; S.pauses = []; S.keep = []; show('start'); });

  /* ---------- inputs: file, drop, sample, mic ---------- */
  function readFile(f) {
    if (!f) return;
    var r = new FileReader();
    r.onload = function () { load(r.result, f.name); };
    r.onerror = function () { fail('Could not open that file.'); };
    busy('Opening ' + f.name + '…', 0.02);
    r.readAsArrayBuffer(f);
  }
  $('file').addEventListener('change', function () { readFile(this.files[0]); this.value = ''; });
  var drop = $('drop'), sheet = $('sheet');
  ['dragenter', 'dragover'].forEach(function (t) { sheet.addEventListener(t, function (e) { e.preventDefault(); drop.classList.add('over'); }); });
  ['dragleave', 'drop'].forEach(function (t) { sheet.addEventListener(t, function (e) { e.preventDefault(); if (t === 'dragleave' && sheet.contains(e.relatedTarget)) return; drop.classList.remove('over'); }); });
  sheet.addEventListener('drop', function (e) { var f = e.dataTransfer && e.dataTransfer.files[0]; if (f) readFile(f); });

  function loadSample() {
    busy('Loading the sample…', 0.02);
    return fetch('assets/sample.wav').then(function (r) { if (!r.ok) throw new Error(r.status); return r.arrayBuffer(); })
      .then(function (b) { load(b, 'sample.wav'); })
      .catch(function () { fail('Could not load the sample. Check your connection and try again.'); });
  }
  $('sampleBtn').addEventListener('click', loadSample);
  window.CTStudio.loadSample = loadSample;

  var rec = null;
  $('recBtn').addEventListener('click', function () {
    if (!navigator.mediaDevices || !window.MediaRecorder) return alert('This browser cannot record audio. Record with your phone\u2019s voice memo app and drop the file here.');
    navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1 } }).then(function (stream) {
      var c = audio(), an = c.createAnalyser(), srcNode = c.createMediaStreamSource(stream), data = new Float32Array(1024), chunks = [], t0 = Date.now();
      an.fftSize = 1024; srcNode.connect(an);
      var mime = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg'].filter(function (m) { return MediaRecorder.isTypeSupported && MediaRecorder.isTypeSupported(m); })[0];
      var mr = new MediaRecorder(stream, mime ? { mimeType: mime, audioBitsPerSecond: 192000 } : undefined);
      mr.ondataavailable = function (e) { if (e.data.size) chunks.push(e.data); };
      mr.onstop = function () {
        stream.getTracks().forEach(function (t) { t.stop(); });
        srcNode.disconnect(); cancelAnimationFrame(rec.raf); clearInterval(rec.timer);
        var blob = new Blob(chunks, { type: mr.mimeType || mime || 'audio/webm' }), d = new Date();
        var name = 'recording-' + d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0') + '.' + ((mr.mimeType || '').indexOf('mp4') >= 0 ? 'm4a' : 'webm');
        rec = null;
        blob.arrayBuffer().then(function (b) { load(b, name); });
      };
      mr.start(1000);
      rec = { mr: mr, raf: 0, timer: 0 };
      show('recording');
      (function meter() {
        an.getFloatTimeDomainData(data); var s = 0; for (var i = 0; i < data.length; i++) s += data[i] * data[i];
        var db = 10 * Math.log10(s / data.length + 1e-12);
        $('recLevel').style.width = Math.max(0, Math.min(100, (db + 60) / 60 * 100)) + '%';
        rec.raf = requestAnimationFrame(meter);
      })();
      rec.timer = setInterval(function () {
        var s = (Date.now() - t0) / 1000; $('recTime').textContent = fmtTime(s);
        if (s >= MAX_SEC) mr.stop();
      }, 250);
    }, function () {
      alert('Microphone access was blocked. Allow it in your browser\u2019s address bar, or drop a file instead.');
    });
  });
  $('recStop').addEventListener('click', function () { if (rec) rec.mr.stop(); });

  window.CTStudio.pause = function () { if (playing) stop(); };
})();
