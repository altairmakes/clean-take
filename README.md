# Clean Take

[![tests](https://github.com/altairmakes/clean-take/actions/workflows/main.yml/badge.svg)](https://github.com/altairmakes/clean-take/actions/workflows/main.yml)

**Make voice recordings sound clean, right in the browser.** Drop in a recording (or the sound of a video), and Clean Take removes hiss and hum, evens out the volume, shortens long pauses and sets the loudness for a podcast, a video or an audiobook. Nothing is uploaded: all the audio processing is plain JavaScript running on the page.

**Live:** https://altairmakes.github.io/clean-take/

![The page background: a mountain lake whose nearest ridge is drawn from the sample's loudness. Scrolling runs the cleanup: the mist (noise) clears and the ridge evens out.](assets/demo.gif)

![The studio with the sample loaded: original and cleaned waveforms, the long pauses marked, and the measured loudness.](assets/screenshot.png)

## How to use it

1. Open the page and drop an audio or video file into the studio, record with your mic, or press **Try the sample**.
2. Pick where it's going: **Podcast** (-16 LUFS), **Video for X, YouTube** (-14 LUFS) or **Audiobook** (ACX rules).
3. Listen, switching between **Original** and **Cleaned**. Blue stripes on the waveform are long pauses that will be shortened. Click one to keep it.
4. Adjust the fixes if you want, then **Download WAV**.

## What it does, in order

| Step | How |
|---|---|
| Rumble filter | 2nd-order high-pass at 80 Hz (RBJ biquad). |
| Hum removal | Detection checks the quietest parts against a 50 Hz and a 60 Hz comb and keeps the one that removes clearly more energy. Removal does not filter: it finds the exact mains frequency (±0.15 Hz), fits the amplitude and phase of every harmonic up to 1 kHz by least squares in 1 s Hann windows, and subtracts those sine waves. A 210 Hz tone next to the hum keeps its level within 0.2 dB in the tests. |
| Noise reduction | OM-LSA: 2048-point STFT, hop 512, square-root Hann in and out. The noise profile is the average spectrum of the quietest 15% of frames. Each bin gets the Ephraim-Malah log-spectral amplitude gain with a decision-directed prior SNR, weighted by the probability that speech is present (Cohen's OM-LSA), with a floor of -16 to -46 dB. Presence is smoothed across neighbouring bins and fades out slowly over time, and with one frame of look-ahead a band stays open only if it is open next to it in time, so leftover noise does not chirp or bubble. On the demo, Microsoft's DNSMOS rates the whole chain above the earlier spectral gate (background 3.36 vs 3.19, overall 2.76 vs 2.74, voice unchanged). |
| Leveler | Speech-only automatic gain on 50 ms blocks: each block is pulled toward the median speech level using a 1 s window, capped at +12 / -9 dB, then smoothed with a zero-phase 450 ms filter so the volume glides instead of stepping. Far from speech it may turn down but never up, so room noise is not raised. |
| Compressor | Feed-forward, 2:1 with an 8 dB soft knee, 2 dB above the speech level, 12 ms attack, 250 ms release (slow enough not to pump the room). |
| Pause gate | A downward expander that starts opening 80 ms before a word and fades in over about 80 ms, holds 350 ms after it, then fades out over about half a second, so the room never drops or jumps back suddenly (at most about 1.5 dB per 10 ms). When mastering, its range grows toward -62 dB in the pauses, capped at 6 dB for podcast and video because the noise reduction already did the work; audiobooks may go deeper to reach the ACX floor. |
| Pauses | 10 ms frames below the speech level minus 20 dB, with blips under 60 ms ignored, form pauses. Pauses longer than 1 s are shortened to 0.5 s with an 80 ms equal-power crossfade inside the kept silence, so the room tone flows on with no click or dip. The start and end keep the room tone each preset needs (ACX: 0.75 s and 2 s). |
| Loudness | ITU-R BS.1770-4 integrated loudness with the absolute (-70 LUFS) and relative (-10 LU) gates. A look-ahead limiter keeps true peaks (4x oversampled) at or below -1 dB; gain and limiter iterate until loudness is within 0.1 LU of the target. |

The audiobook preset targets RMS -20 dB with sample peaks at or below -3.5 dB, then reports the three ACX checks (peaks at or below -3 dB, RMS between -23 and -18 dB, noise floor at or below -60 dB).

## How I checked the numbers

- **EBU Tech 3341** test signals, cases 1 to 5 (including both loudness gates), read -23.0 or -33.0 LUFS within 0.1 LU.
- **EBU Tech 3342** loudness range: the -20/-30 dB and -20/-15 dB test pairs give 10 and 5 LU.
- The K-weighting coefficients at 48 kHz match the ones printed in ITU-R BS.1770 to 1e-9.
- An independent check with [pyloudnorm](https://github.com/csteinmetz1/pyloudnorm) on the sample (22.05 kHz) agrees within 0.1 LU.
- True peak finds the 3 dB inter-sample peak of a sine at fs/4 with a 45° phase.
- Engine tests cover noise reduction (pause noise drops at least 12 dB, the voice stays within 2 dB), hum detection (60 vs 50 Hz vs none) and removal, the leveler, pause finding and cutting with time mapping, the limiter ceiling, every preset target, the ACX check, the pause gate, edge room tone and the WAV encoder.

```
npm test        # or: node --test tests/
```

22 tests, no dependencies. They run on every push (badge above).

## Problems I had to solve

- **Noise came back louder after mastering.** Raising a quiet recording by 10-20 dB raises its room noise too. The fix was a pause gate whose target is set *after* the final gain is known, so the noise floor in the finished file lands under the ACX limit instead of under some earlier, meaningless level.
- **The leveler pumped up silence.** A naive automatic gain holds its last value through pauses, which boosts the room by up to 12 dB right where it is most audible. Now it only listens to speech, and more than 0.3 s from speech it can turn down but never up.
- **Peaks slipped past the limiter.** The limiter takes the minimum required gain over the next 5 ms, releases it exponentially, then averages it over 5 ms. Every averaged value is below the requirement for that sample, so nothing passes the ceiling, and a final true-peak check lowers the ceiling if an inter-sample peak still pokes over.
- **Switching Original/Cleaned mid-sentence.** Shortened pauses change the timeline, so every cut is stored and the player maps the position both ways (`toOutput` / `toOriginal`) to keep you on the same word.
- **Mono loudness.** BS.1770 counts a mono file as one channel, 3 dB quieter than the same voice played on two speakers. Podcast and video exports are saved as two identical channels, so the -16 and -14 LUFS targets mean what platforms measure.
- **Notch filters made the voice sound worse.** Ten narrow notches up to 600 Hz sit right on a speaking voice's harmonics, and Microsoft's DNSMOS scored the notched file lower than the untouched one. Hum is now subtracted as fitted sine waves instead, which takes it lower (-87 vs -79 dB at 120 Hz on the demo) and leaves the rest of the sound as it was.
- **Watery, metallic words.** Power subtraction with a deep floor carves holes between the harmonics. OM-LSA keeps bands where speech is likely and only sinks bands that hold nothing but noise.
- **Pauses that dropped and jumped back.** The first gate closed in 120 ms and opened in 20 ms, and cuts used a 10 ms crossfade, so the room vanished and returned with a jolt. The gate now fades over half a second and does little (the noise reduction goes deeper instead, so no hiss trails each sentence), cuts crossfade for 80 ms at equal power, and both versions are played at the same comfortable -20 LUFS in the page, so After no longer hits harder than Before.
- **Workers on file:// and old browsers.** Processing runs in a Web Worker so the page stays smooth. If a worker can't start, the same engine runs on the page and the last request is replayed.

## The page

- The background is a three.js scene (sky with Preetham scattering and clouds, a lake that is a true planar mirror with fine ripples, fresnel and a sun glint, forested ridges with per-pixel detail and soft shadows, aerial haze). The nearest ridge is built from the loudness envelope of the sample before and after cleanup; the vertex shader blends the two as you scroll, and the mist (the noise) fades out. It pauses while the studio fills the screen, and reduced-motion users get a still frame.
- The five "what it fixes" pictures and the six-step story are drawn from the real sample, processed by the same engine in your browser.
- GSAP ScrollTrigger pins the six steps; Lenis smooths scrolling.

## Built with

Plain HTML, CSS and JavaScript. [three.js](https://threejs.org) r188, [GSAP](https://gsap.com) 3 with ScrollTrigger and SplitText, [Lenis](https://lenis.darkroom.engineering). Font: Familjen Grotesk (SIL OFL). Licenses are in `licenses/` and `fonts/`.

The sample voice is a volunteer's public-domain LibriVox reading of *Calculus Made Easy* by Silvanus P. Thompson (1910), from Wikimedia Commons. A fan, 60 Hz hum, a small room, long pauses and uneven levels were added on purpose.

Made by [altairmakes](https://github.com/altairmakes).

### Rebuilding the background

`scene.js` is a bundle of `src/lake-entry.js` (plus three.js). `src/clean-env.json` holds the sample's loudness envelopes before and after cleanup.

```
npm i three@0.188.0 esbuild
npx esbuild src/lake-entry.js --bundle --minify --format=iife --target=es2019 --outfile=scene.js
```
