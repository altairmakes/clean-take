// Run with: node --test tests/
const test = require('node:test');
const assert = require('node:assert/strict');
const CT = require('../dsp.js');

const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg || ''} got ${a}, want ${b} ± ${tol}`);

function sine(fs, sec, dbfs, freq = 1000, phase = 0) {
  const n = Math.round(fs * sec), a = CT.fromDb(dbfs), x = new Float32Array(n);
  for (let i = 0; i < n; i++) x[i] = a * Math.sin(2 * Math.PI * freq * i / fs + phase);
  return x;
}
function join(...parts) {
  const out = new Float32Array(parts.reduce((s, p) => s + p.length, 0));
  let o = 0; for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}
// Speech-like test signal: a buzzy voice (140 Hz with harmonics) shaped into ~4 syllables a second.
function voice(fs, sec, dbfs, seed = 1) {
  const n = Math.round(fs * sec), x = new Float32Array(n), r = CT.rng(seed);
  let f0 = 140, ph = 0;
  for (let i = 0; i < n; i++) {
    const t = i / fs;
    f0 = 140 + 25 * Math.sin(2 * Math.PI * 0.7 * t);
    ph += 2 * Math.PI * f0 / fs;
    let s = 0;
    for (let h = 1; h <= 18; h++) s += Math.sin(h * ph) / h;
    const env = Math.pow(Math.max(0, Math.sin(Math.PI * 4 * t)), 0.6);
    x[i] = s * env * (0.9 + 0.1 * r());
  }
  const k = CT.fromDb(dbfs) / CT.rms(x);
  for (let i = 0; i < n; i++) x[i] *= k;
  return x;
}
function silence(fs, sec) { return new Float32Array(Math.round(fs * sec)); }
function whiteNoise(n, dbRms, seed = 7) {
  const r = CT.rng(seed), x = new Float32Array(n), a = CT.fromDb(dbRms) * Math.sqrt(3);
  for (let i = 0; i < n; i++) x[i] = (r() * 2 - 1) * a;
  return x;
}
function add(a, b) { const y = new Float32Array(a.length); for (let i = 0; i < a.length; i++) y[i] = a[i] + b[i]; return y; }

test('FFT: forward then inverse gives the input back, and a sine lands in its bin', () => {
  const n = 1024, re = new Float64Array(n), im = new Float64Array(n);
  for (let i = 0; i < n; i++) re[i] = Math.cos(2 * Math.PI * 37 * i / n);
  const orig = Float64Array.from(re);
  CT.fft(re, im, false);
  near(Math.hypot(re[37], im[37]), n / 2, 1e-6, 'bin 37');
  near(Math.hypot(re[36], im[36]), 0, 1e-6, 'bin 36');
  CT.fft(re, im, true);
  for (let i = 0; i < n; i++) near(re[i], orig[i], 1e-9);
});

test('K-weighting at 48 kHz matches the coefficients printed in ITU-R BS.1770', () => {
  const [s1, s2] = CT.kWeighting(48000);
  near(s1.b0, 1.53512485958697, 1e-9); near(s1.b1, -2.69169618940638, 1e-9); near(s1.b2, 1.19839281085285, 1e-9);
  near(s1.a1, -1.69065929318241, 1e-9); near(s1.a2, 0.73248077421585, 1e-9);
  near(s2.a1, -1.99004745483398, 1e-9); near(s2.a2, 0.99007225036621, 1e-9);
});

// EBU Tech 3341 minimum requirements, cases 1-5 (stereo, both channels the same, 1 kHz).
const fs48 = 48000;
const stereo = (x) => [x, x];
test('EBU 3341 case 1: 20 s at -23 dBFS reads -23.0 LUFS', () => near(CT.integrated(stereo(sine(fs48, 20, -23)), fs48), -23, 0.1));
test('EBU 3341 case 2: 20 s at -33 dBFS reads -33.0 LUFS', () => near(CT.integrated(stereo(sine(fs48, 20, -33)), fs48), -33, 0.1));
test('EBU 3341 case 3: -36 / -23 / -36 dBFS reads -23.0 LUFS (relative gate)', () => {
  near(CT.integrated(stereo(join(sine(fs48, 10, -36), sine(fs48, 60, -23), sine(fs48, 10, -36))), fs48), -23, 0.1);
});
test('EBU 3341 case 4: -72 / -36 / -23 / -36 / -72 dBFS reads -23.0 LUFS (both gates)', () => {
  const x = join(sine(fs48, 10, -72), sine(fs48, 10, -36), sine(fs48, 60, -23), sine(fs48, 10, -36), sine(fs48, 10, -72));
  near(CT.integrated(stereo(x), fs48), -23, 0.1);
});
test('EBU 3341 case 5: -26 / -20 / -26 dBFS reads -23.0 LUFS', () => {
  near(CT.integrated(stereo(join(sine(fs48, 20, -26), sine(fs48, 20.1, -20), sine(fs48, 20, -26))), fs48), -23, 0.1);
});
test('EBU 3342 loudness range: -20 then -30 dBFS gives 10 LU, -20 then -15 gives 5 LU', () => {
  near(CT.loudnessRange(stereo(join(sine(fs48, 20, -20), sine(fs48, 20, -30))), fs48), 10, 1);
  near(CT.loudnessRange(stereo(join(sine(fs48, 20, -20), sine(fs48, 20, -15))), fs48), 5, 1);
});

test('True peak finds the peak between samples (sine at fs/4, 45° phase)', () => {
  const x = sine(fs48, 1, CT.ampDb(0.5), 12000, Math.PI / 4);
  near(CT.ampDb(CT.samplePeak(x)), CT.ampDb(0.5) - 3.01, 0.05, 'sample peak');
  near(CT.ampDb(CT.truePeak(x)), CT.ampDb(0.5), 0.3, 'true peak');
});

const fs = 44100;
test('Noise reduction: hiss in the pauses drops by at least 12 dB, the voice stays within 2 dB', () => {
  const v = join(voice(fs, 2, -20), silence(fs, 1), voice(fs, 2, -20, 3));
  const noisy = add(v, whiteNoise(v.length, -50));
  const out = CT.denoise(noisy, fs, 0.7).out;
  const gap = [Math.round(fs * 2.2), Math.round(fs * 2.8)];
  const before = CT.ampDb(CT.rms(noisy, ...gap)), after = CT.ampDb(CT.rms(out, ...gap));
  assert.ok(before - after >= 12, `pause noise only dropped ${(before - after).toFixed(1)} dB`);
  near(CT.ampDb(CT.rms(out, 0, 2 * fs)), CT.ampDb(CT.rms(noisy, 0, 2 * fs)), 2, 'voice level');
});
test('Noise reduction at strength 0 changes nothing', () => {
  const x = add(voice(fs, 1, -20), whiteNoise(fs, -50));
  const y = CT.denoise(x, fs, 0).out;
  for (let i = 0; i < x.length; i += 997) assert.equal(y[i], x[i]);
});

test('Hum detection tells 60 Hz from 50 Hz and from no hum', () => {
  const base = join(voice(fs, 2, -20), silence(fs, 1.5), voice(fs, 2, -20, 5));
  const noisy = add(base, whiteNoise(base.length, -60));
  const hum = (f) => { const y = new Float32Array(base.length); for (let i = 0; i < y.length; i++) for (let k = 1; k <= 4; k++) y[i] += CT.fromDb(-45) / k * Math.sin(2 * Math.PI * f * k * i / fs); return add(noisy, y); };
  assert.equal(CT.detectHum(hum(60), fs).base, 60);
  assert.equal(CT.detectHum(hum(50), fs).base, 50);
  assert.equal(CT.detectHum(noisy, fs).base, 0);
});

test('Hum removal takes 60 Hz and its harmonics down by 30 dB and leaves other tones alone', () => {
  const n = fs * 4, hum = new Float32Array(n), tone = sine(fs, 4, -20, 210);
  for (let i = 0; i < n; i++) for (let k = 1; k <= 5; k++) hum[i] += CT.fromDb(-40) / k * Math.sin(2 * Math.PI * 60.03 * k * i / fs + k);
  const y = CT.dehum(add(tone, hum), fs, 60), left = new Float32Array(n);
  for (let i = 0; i < n; i++) left[i] = y[i] - tone[i];
  const a = fs, b = n - fs;                                     // skip the first and last second
  assert.ok(CT.ampDb(CT.rms(left, a, b)) < CT.ampDb(CT.rms(hum, a, b)) - 30, 'hum not removed');
  near(CT.ampDb(CT.rms(y, a, b)), CT.ampDb(CT.rms(tone, a, b)), 0.2, '210 Hz tone level');
});

test('Leveler brings a quiet sentence and a loud sentence within 4 dB', () => {
  const quietA = voice(fs, 2, -32), loudB = voice(fs, 2, -18, 9);
  const x = add(join(quietA, silence(fs, 0.8), loudB), whiteNoise(fs * 4.8, -70));
  const y = CT.level(x, fs, 1).out;
  const a = CT.ampDb(CT.rms(y, Math.round(0.3 * fs), Math.round(1.7 * fs)));
  const b = CT.ampDb(CT.rms(y, Math.round(3.1 * fs), Math.round(4.5 * fs)));
  assert.ok(Math.abs(a - b) < 4, `still ${Math.abs(a - b).toFixed(1)} dB apart`);
});

test('Pauses: a 2 s gap is found, a 0.3 s gap is not, and cutting keeps 0.4 s', () => {
  const x = add(join(voice(fs, 1.5, -20), silence(fs, 0.3), voice(fs, 1.5, -20, 2), silence(fs, 2), voice(fs, 1.5, -20, 4)), whiteNoise(Math.round(fs * 6.8), -70));
  const p = CT.findPauses(x, fs, { minPause: 0.8 }).filter((q) => !q.edge);
  assert.equal(p.length, 1);
  near(p[0].start / fs, 3.05, 0.1, 'pause start (the last syllable ends at 3.05 s)'); near(p[0].end / fs, 5.3, 0.15, 'pause end');
  const c = CT.cutPauses(x, fs, p, 0.4);
  near((x.length - c.out.length) / fs, (p[0].end - p[0].start) / fs - 0.4 - 0.01, 0.02, 'removed');
  for (const t of [1000, 100000, 200000, 250000]) {
    const o = CT.toOutput(t, c.cuts);
    if (t <= c.cuts[0].at || t >= c.cuts[0].at + c.cuts[0].removed) assert.equal(CT.toOriginal(o, c.cuts), t);
  }
});

test('Limiter never lets a sample past the ceiling', () => {
  const x = add(voice(fs, 3, -6), whiteNoise(fs * 3, -12));
  const y = CT.limit(CT.gain(x, 12), fs, 0.5);
  assert.ok(CT.samplePeak(y) <= 0.5 + 1e-7);
});

test('Final level hits each preset', () => {
  const x = add(join(voice(fs, 4, -30), silence(fs, 0.5), voice(fs, 4, -24, 8)), whiteNoise(Math.round(fs * 8.5), -75));
  for (const key of ['podcast', 'video']) {
    const p = CT.PRESETS[key], y = CT.finish(x, fs, p).out;
    near(CT.voiceLoudness(y, fs), p.lufs, 0.2, key + ' loudness');
    assert.ok(CT.ampDb(CT.truePeak(y)) <= p.tp + 0.05, key + ' true peak');
  }
  const a = CT.finish(x, fs, CT.PRESETS.audiobook).out;
  near(CT.ampDb(CT.rms(a)), -20, 0.1, 'ACX RMS');
  assert.ok(CT.ampDb(CT.samplePeak(a)) <= -3.5 + 1e-6, 'ACX peak');
});

test('ACX check reads peak, RMS and noise floor', () => {
  const x = join(sine(fs, 2, -10), new Float32Array(fs).fill(0), sine(fs, 2, -10));
  const r = CT.acxCheck(x, fs);
  near(r.peak, -10, 0.01); near(r.rms, -10 - 3.01 + 10 * Math.log10(4 / 5), 0.05);
  assert.equal(r.floor, -Infinity); assert.equal(r.floorOk, true); assert.equal(r.peakOk, true); assert.equal(r.rmsOk, false);
});

test('WAV: header is right and 24-bit samples come back exactly', () => {
  const x = Float32Array.from([0, 0.5, -0.5, 0.25, -1]);
  const buf = CT.encodeWav([x, x], 44100, 24), v = new DataView(buf);
  assert.equal(String.fromCharCode(...new Uint8Array(buf, 0, 4)), 'RIFF');
  assert.equal(v.getUint32(4, true), buf.byteLength - 8);
  assert.equal(v.getUint16(22, true), 2); assert.equal(v.getUint32(24, true), 44100); assert.equal(v.getUint16(34, true), 24);
  const read = (i) => { const o = 44 + i * 3; let s = v.getUint8(o) | (v.getUint8(o + 1) << 8) | (v.getUint8(o + 2) << 16); if (s & 0x800000) s -= 0x1000000; return s; };
  assert.equal(read(2), Math.round(0.5 * 8388607)); assert.equal(read(8), -8388607);
  const b16 = CT.encodeWav([x], 22050, 16);
  assert.equal(b16.byteLength, 44 + 10); assert.equal(new DataView(b16).getUint16(34, true), 16);
});

test('Whole chain: a noisy, uneven recording comes out at -16 LUFS with quieter pauses', () => {
  let x = join(silence(fs, 1.5), voice(fs, 3, -34), silence(fs, 2.2), voice(fs, 3, -22, 6), silence(fs, 1));
  x = add(x, whiteNoise(x.length, -55));
  for (let i = 0; i < x.length; i++) x[i] += CT.fromDb(-48) * Math.sin(2 * Math.PI * 120 * i / fs);
  const s = { highpass: true, hum: 'auto', noise: 0.7, level: 1, compress: true };
  const a = CT.clean(x, fs, s);
  assert.equal(a.hum.base, 60);
  assert.ok(a.pauses.length >= 2, 'found the long pauses');
  const m = CT.master(a.out, fs, a.pauses, 0.4, CT.PRESETS.podcast);
  near(CT.voiceLoudness(m.out, fs), -16, 0.2);
  assert.ok(CT.ampDb(CT.truePeak(m.out)) <= -0.95);
  assert.ok(m.out.length < x.length - 2 * fs, 'pauses were shortened');
});

test('Pause gate turns the room down between sentences but leaves the voice alone', () => {
  const x = add(join(voice(fs, 2, -20), silence(fs, 3), voice(fs, 2, -20, 4)), whiteNoise(Math.round(fs * 7), -50));
  const y = CT.gate(x, fs, 15);
  const gap = [Math.round(3.6 * fs), Math.round(4.6 * fs)];    // the gate fades over about half a second, so measure the middle
  near(CT.ampDb(CT.rms(x, ...gap)) - CT.ampDb(CT.rms(y, ...gap)), 15, 1.5, 'pause drop');
  near(CT.ampDb(CT.rms(y, Math.round(0.2 * fs), Math.round(1.8 * fs))), CT.ampDb(CT.rms(x, Math.round(0.2 * fs), Math.round(1.8 * fs))), 0.5, 'voice');
  const z = CT.gate(x, fs, 0, -75);
  assert.ok(CT.ampDb(CT.rms(z, ...gap)) <= -74, 'reaches the target floor');
});

test('Edge pauses keep the preset room tone (ACX: 0.75 s at the start, 2 s at the end)', () => {
  const x = add(join(silence(fs, 3), voice(fs, 2, -20), silence(fs, 4)), whiteNoise(Math.round(fs * 9), -70));
  const p = CT.findPauses(x, fs, { minPause: 1 });
  assert.equal(p[0].edge, 'start'); assert.equal(p[p.length - 1].edge, 'end');
  const c = CT.cutPauses(x, fs, p, { mid: 0.5, start: 0.75, end: 2 });
  const lv = CT.findPauses(c.out, fs, { minPause: 0.3 });
  near(lv[0].end / fs, 0.75, 0.05, 'room tone at the start');
  near((c.out.length - lv[lv.length - 1].start) / fs, 2, 0.05, 'room tone at the end');
});
