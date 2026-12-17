// mic.js: play the answers on a real piano. Notes heard by the microphone go to the grid as if
// tapped (script.js micDown / micUp), so scoring and highlighting are the same.
//
// MicDetector is the pure part: feed it samples, it calls onNote(midi) / onNoteOff(midi). A note
// starts at an onset or, while a note sounds, when the pitch moves to a different stable note
// (legato). Onsets: spectral flux over semitone-wide bands of log magnitudes (SuperFlux-style: two
// hops back, max-filtered across bands), input normalized by its running peak so the mic's gain
// doesn't matter, peak-picked against an adaptive threshold. Pitch: the McLeod pitch method
// (normalized square difference function, autocorrelation by FFT) on the signal band-limited to
// 40-2500 Hz, over the 40-200 ms after the onset, once a few estimates agree (skipping the hammer
// noise). Tested on rendered MusyngKite piano with reverb and noise: ~97% of notes at 50 dB SNR, ~80%
// at 35 dB (the misses are pp notes at the noise floor), ~72 ms from key to note.
// The tuning of the piano is learned (a slow average of how far notes are from equal temperament).
//
// Mic wraps it: getUserMedia (with echo cancellation, noise suppression and AGC off, which would
// otherwise mangle a piano) -> AudioWorklet (mic-worklet.js) -> detector, and the MIC button.
(function(root) {
    'use strict';

    var NAMES = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];
    function noteName(m) { return NAMES[m % 12] + (Math.floor(m / 12) - 1); }

    // ---- FFT (radix 2, in place) --------------------------------------------------------------
    function fft(re, im) {
        var n = re.length, i, j, k, len, t;
        for (i = 1, j = 0; i < n; i++) {
            var bit = n >> 1;
            for (; j & bit; bit >>= 1) j ^= bit;
            j ^= bit;
            if (i < j) {
                t = re[i]; re[i] = re[j]; re[j] = t;
                t = im[i]; im[i] = im[j]; im[j] = t;
            }
        }
        for (len = 2; len <= n; len <<= 1) {
            var ang = -2 * Math.PI / len, wr = Math.cos(ang), wi = Math.sin(ang);
            for (i = 0; i < n; i += len) {
                var cr = 1, ci = 0;
                for (k = 0; k < len / 2; k++) {
                    var a = i + k, b = a + len / 2;
                    var xr = re[b] * cr - im[b] * ci, xi = re[b] * ci + im[b] * cr;
                    re[b] = re[a] - xr; im[b] = im[a] - xi;
                    re[a] += xr; im[a] += xi;
                    t = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = t;
                }
            }
        }
    }

    // ---- McLeod pitch method -------------------------------------------------------------------
    // x: Float32Array window. Returns {freq, clarity} or null.
    function mpm(x, sr, fmin, fmax, hiCut) {
        var W = x.length, N = 1;
        while (N < 2 * W) N <<= 1;
        var re = new Float64Array(N), im = new Float64Array(N), i;
        for (i = 0; i < W; i++) re[i] = x[i];
        fft(re, im);
        // band-limit to (40 Hz, hiCut): drops hum and broadband noise above a piano's strong partials
        var lo = Math.floor(40 * N / sr), hi = Math.ceil((hiCut || 2500) * N / sr);
        for (i = 0; i <= N / 2; i++) {
            if (i < lo || i > hi) {
                re[i] = im[i] = 0;
                if (i > 0 && i < N / 2) re[N - i] = im[N - i] = 0;
            }
        }
        // the filtered signal (inverse FFT by conjugation), for the NSDF's energy terms
        var fr = new Float64Array(N), fi = new Float64Array(N);
        for (i = 0; i < N; i++) { fr[i] = re[i]; fi[i] = -im[i]; }
        fft(fr, fi);
        x = new Float64Array(W);
        for (i = 0; i < W; i++) x[i] = fr[i] / N;
        for (i = 0; i < N; i++) { re[i] = re[i] * re[i] + im[i] * im[i]; im[i] = 0; }
        fft(re, im);                    // forward again: autocorrelation * N (real, symmetric)
        var sq = new Float64Array(W + 1);
        for (i = 0; i < W; i++) sq[i + 1] = sq[i] + x[i] * x[i];
        var tmin = Math.max(2, Math.floor(sr / fmax)), tmax = Math.min(W - 2, Math.ceil(sr / fmin));
        var nsdf = new Float64Array(tmax + 2);
        for (var tau = 0; tau <= tmax + 1; tau++) {
            var m = sq[W - tau] + (sq[W] - sq[tau]);
            nsdf[tau] = m > 0 ? 2 * (re[tau] / N) / m : 0;
        }
        // key maxima: the highest point of each positive stretch after the first zero crossing
        var peaks = [], tauPos = -1, best = -1;
        for (tau = 1; tau <= tmax; tau++) {
            if (nsdf[tau - 1] <= 0 && nsdf[tau] > 0) {
                tauPos = tau; best = -1;
            } else if (nsdf[tau - 1] > 0 && nsdf[tau] <= 0 && tauPos >= 0) {
                if (best >= 0) peaks.push(best);
                tauPos = -1;
            }
            if (tauPos >= 0 && tau >= tmin && (best < 0 || nsdf[tau] > nsdf[best])) best = tau;
        }
        if (tauPos >= 0 && best >= 0) peaks.push(best);
        if (!peaks.length) return null;
        var top = 0;
        peaks.forEach(function(p) { top = Math.max(top, nsdf[p]); });
        var pick = null;
        for (i = 0; i < peaks.length; i++) {
            if (nsdf[peaks[i]] >= 0.9 * top) { pick = peaks[i]; break; }
        }
        // parabolic interpolation around the peak
        var a = nsdf[pick - 1], b = nsdf[pick], c = nsdf[pick + 1];
        var d = a - 2 * b + c, shift = d ? 0.5 * (a - c) / d : 0;
        if (!(Math.abs(shift) <= 1)) shift = 0;           // a flat or odd peak: don't extrapolate
        var t0 = pick + shift;
        return {freq: sr / t0, clarity: b - 0.25 * (a - c) * shift};
    }

    // ---- detector ------------------------------------------------------------------------------
    function MicDetector(sr, opts) {
        opts = opts || {};
        this.sr = sr;
        this.hop = 256;
        this.W = sr > 30000 ? 2048 : 1024;             // ~43 ms at 48 kHz: 4+ periods of A2
        this.ring = new Float32Array(8192);
        this.pos = 0;                                    // samples written in total
        this.pending = 0;                                // samples since the last hop
        this.fmin = opts.fmin || 60;
        this.fmax = opts.fmax || 1400;
        this.minClarity = opts.minClarity || 0.8;
        this.onNote = opts.onNote || function() {};
        this.onNoteOff = opts.onNoteOff || function() {};
        this.onLevel = opts.onLevel || function() {};
        // test page (pitch.html): called after every hop with what the detector saw and decided
        this.onFrame = opts.onFrame || null;
        this.isGated = opts.isGated || function() { return false; };
        this.floor = 1e-3;
        this.onsetAt = -1;                               // sample position of the current onset
        this.estimates = [];
        this.note = null;                                // {midi, peak, start}
        this.lastOnset = -1e9;
        this.lastCheck = 0;
        this.changeRun = [];
        this.tuning = 0;                                 // cents the piano sits from A440
        // onset detection: spectral flux (SuperFlux-style) on log magnitudes of a 1024-sample
        // Hann window, input scaled by a slowly decaying peak level so mic gain doesn't matter
        this.F = 1024;
        this.hann = new Float64Array(this.F);
        for (var h = 0; h < this.F; h++) this.hann[h] = 0.5 - 0.5 * Math.cos(2 * Math.PI * h / this.F);
        // bands about a semitone wide from 50 Hz to 5 kHz (at least one FFT bin each)
        this.bands = [];
        var prevEnd = 0;
        for (var f = 50; f < 5000; f *= Math.pow(2, 1 / 12)) {
            var end = Math.round(f * Math.pow(2, 1 / 12) * this.F / sr);
            if (end > prevEnd) { this.bands.push([Math.max(prevEnd, 1), end]); prevEnd = end; }
        }
        this.spectra = [];                               // last 3 log spectra
        this.fluxes = [];                                // recent flux values (for the threshold)
        this.prevFlux = 0;
        this.ref = 1e-3;                                 // running peak rms
        this.fluxDelta = opts.fluxDelta || 3;
        this.gamma = opts.gamma || 0.1;                  // log compression of the band magnitudes
        this.fluxLog = null;                             // tests: set to [] to record [pos, flux]
    }

    MicDetector.prototype.flux = function() {
        var F = this.F, re = new Float64Array(F), im = new Float64Array(F), n = this.ring.length;
        var g = 1 / this.ref;
        for (var i = 0; i < F; i++) re[i] = this.ring[((this.pos - F + i) % n + n) % n] * this.hann[i] * g;
        fft(re, im);
        var nb = this.bands.length, L = new Float64Array(nb);
        for (var k = 0; k < nb; k++) {
            var e = 0;
            for (i = this.bands[k][0]; i < this.bands[k][1]; i++) e += Math.sqrt(re[i] * re[i] + im[i] * im[i]);
            L[k] = Math.log(1 + this.gamma * e);
        }
        this.spectra.push(L);
        if (this.spectra.length > 3) this.spectra.shift();
        if (this.spectra.length < 3) return 0;
        var P = this.spectra[0], f = 0;                  // two hops back, max-filtered over 3 bands
        for (i = 0; i < nb; i++) {
            var pm = Math.max(P[Math.max(0, i - 1)], P[i], P[Math.min(nb - 1, i + 1)]);
            if (L[i] > pm) f += L[i] - pm;
        }
        return f;
    };

    MicDetector.prototype.ms = function(samples) { return 1000 * samples / this.sr; };

    MicDetector.prototype.window = function() {
        var W = this.W, out = new Float32Array(W), start = this.pos - W, n = this.ring.length;
        for (var i = 0; i < W; i++) out[i] = this.ring[((start + i) % n + n) % n];
        return out;
    };

    MicDetector.prototype.process = function(samples) {
        for (var i = 0; i < samples.length; i++) {
            this.ring[this.pos % this.ring.length] = samples[i];
            this.pos++;
            if (++this.pending === this.hop) {
                this.pending = 0;
                this.step();
            }
        }
    };

    MicDetector.prototype.estimate = function() {
        var r = mpm(this.window(), this.sr, this.fmin, this.fmax);
        if (!r || !(r.clarity >= this.minClarity) || !(r.freq > 0)) return null;
        var m = 69 + 12 * Math.log2(r.freq / 440) - this.tuning / 100;
        return isFinite(m) ? m : null;
    };

    MicDetector.prototype.step = function() {
        var n = this.ring.length, s = 0;
        for (var i = this.pos - this.hop; i < this.pos; i++) {
            var v = this.ring[(i % n + n) % n];
            s += v * v;
        }
        var rms = Math.sqrt(s / this.hop);
        this.rmsHist = this.rmsHist || [];
        this.rmsHist.push(rms);
        if (this.rmsHist.length > 6) this.rmsHist.shift();
        this.onLevel(rms);
        var gated = this.isGated();
        var fr = this.onFrame ? {t: this.pos / this.sr, rms: rms, gated: gated} : null;
        this.floor = rms < this.floor ? 0.7 * this.floor + 0.3 * rms : this.floor * 1.002;

        this.ref = Math.max(rms, this.ref * 0.9995, 1e-4);         // halves in ~7 s
        var flux = this.flux();
        if (this.fluxLog) this.fluxLog.push([this.pos, flux]);
        // peak picking, one hop late: the previous hop's flux was a local maximum above an
        // adaptive threshold (median of the last ~100 ms, plus a margin)
        var sorted = this.fluxes.slice().sort(function(a, b) { return a - b; });
        var med = sorted.length ? sorted[Math.floor(sorted.length / 2)] : 0;
        var isOnset = this.prevFlux > med * 1.5 + this.fluxDelta && this.prevFlux >= flux &&
                      this.prevFlux >= (this.fluxes[this.fluxes.length - 1] || 0) &&
                      rms > 1.5 * this.floor;
        if (fr) {
            fr.floor = this.floor; fr.flux = this.prevFlux; fr.threshold = med * 1.5 + this.fluxDelta;
            this.frameCount = (this.frameCount || 0) + 1;
            if (this.frameCount % 2 === 0) {                 // the raw pitch track, every other hop
                var raw = mpm(this.window(), this.sr, this.fmin, this.fmax);
                if (raw && raw.freq > 0) {
                    fr.pitch = 69 + 12 * Math.log2(raw.freq / 440);
                    fr.clarity = raw.clarity;
                }
            }
        }
        this.fluxes.push(this.prevFlux);
        if (this.fluxes.length > 20) this.fluxes.shift();
        this.prevFlux = flux;

        if (gated) {                     // the app is sounding: drop whatever we were following
            this.onsetAt = -1;
            if (this.note) this.end();
            if (fr) this.onFrame(fr);
            return;
        }
        var since = this.ms(this.pos - this.lastOnset);
        if (isOnset && since > 60) {
            this.onsetAt = this.pos - this.hop;
            this.lastOnset = this.onsetAt;
            this.estimates = [];
            // the level just before the strike: the onset is picked a hop late, so look 2-4 hops back
            this.onsetBefore = Math.min.apply(null, this.rmsHist.slice(0, Math.max(1, this.rmsHist.length - 2)));
            this.onsetPeak = rms;
            if (fr) fr.onset = true;
        }
        if (this.onsetAt >= 0) {
            var age = this.ms(this.pos - this.onsetAt);
            this.onsetPeak = Math.max(this.onsetPeak, rms);
            if (age >= 40) {
                var m = this.estimate();
                if (m !== null) this.estimates.push(m);
                var got = this.agreed(this.estimates.slice(-5), 3);
                if (got === null && age > 200) got = this.agreed(this.estimates.slice(-5), 2);
                // the note still sounding, or one that just ended (its tail can still read as a pitch)
                var prev = this.note ? this.note.midi :
                    (this.ended && this.ms(this.pos - this.ended.at) < 300 ? this.ended.midi : null);
                var same = got !== null && got === prev;
                if (same && age < 150) {
                    got = null;   // may still be the last note ringing over a new one: keep listening
                } else if (same && this.onsetPeak < 1.4 * this.onsetBefore) {
                    got = null;   // a repeat only counts if it got louder, like a real re-strike
                    age = 1e9;
                    if (fr) fr.dropped = 'same note, not louder';
                }
                if (got !== null || age > 200) {
                    this.onsetAt = -1;
                    if (got !== null) {
                        if (fr) fr.accepted = {midi: got, how: 'onset', after: age};
                        this.start(got, rms);
                    } else if (fr && !fr.dropped) {
                        fr.dropped = 'no stable pitch';
                    }
                }
            }
        }
        if (this.note) {
            this.note.peak = Math.max(this.note.peak, rms);
            if (rms < 0.12 * this.note.peak || rms < 2 * this.floor || this.ms(this.pos - this.note.start) > 4000) {
                this.end();
            } else if (this.onsetAt < 0 && this.ms(this.pos - this.lastCheck) >= 30) {
                // legato: a new stable pitch without a new onset
                this.lastCheck = this.pos;
                var e = this.estimate();
                if (e !== null && Math.abs(e - this.note.midi) > 0.6) {
                    this.changeRun.push(e);
                    var g = this.agreed(this.changeRun.slice(-3), 3);
                    if (g !== null && g !== this.note.midi) {
                        this.changeRun = [];
                        if (fr) fr.accepted = {midi: g, how: 'legato'};
                        this.start(g, rms);
                    }
                } else {
                    this.changeRun = [];
                }
            }
        }
        if (fr) {
            fr.note = this.note ? this.note.midi : null;
            fr.tuning = this.tuning;
            this.onFrame(fr);
        }
    };

    // the rounded note k of the estimates agree on (within a third of a semitone of their median)
    MicDetector.prototype.agreed = function(est, k) {
        if (est.length < k) return null;
        var last = est.slice(-Math.max(k, Math.min(est.length, 5))).slice().sort(function(a, b) { return a - b; });
        var med = last[Math.floor(last.length / 2)];
        var close = last.filter(function(e) { return Math.abs(e - med) < 0.35; });
        if (close.length < k) return null;
        var mean = close.reduce(function(a, b) { return a + b; }, 0) / close.length;
        this.lastMean = mean;
        return Math.round(mean);
    };

    MicDetector.prototype.start = function(midi, rms) {
        if (this.note && midi === this.note.midi && this.ms(this.pos - this.note.start) < 250) {
            return;   // the same note again this soon: a second flux peak of one strike, not a repeat
        }
        if (this.note) this.end();
        // learn the piano's tuning from how far each note sat from equal temperament
        this.tuning = Math.max(-45, Math.min(45, this.tuning + 0.1 * 100 * (this.lastMean - midi)));
        this.note = {midi: midi, peak: rms, start: this.pos};
        this.changeRun = [];
        this.lastCheck = this.pos;
        this.onNote(midi);
    };

    MicDetector.prototype.end = function() {
        var m = this.note.midi;
        this.ended = {midi: m, at: this.pos};
        this.note = null;
        this.onNoteOff(m);
    };

    // ---- the microphone and the MIC button -----------------------------------------------------
    var Mic = {
        on: false, ctx: null, stream: null, node: null, detector: null,
        onNote: function() {}, onNoteOff: function() {}, isGated: function() { return false; },
        onState: function() {}, onLevel: function() {},
        onFrame: null,          // the test page's per-hop hook (MicDetector onFrame)
        remember: true,         // keep "mic on" for next time (not from the test page)
        PREF: 'earMicOn',

        supported: function() {
            return !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia &&
                      (window.AudioContext || window.webkitAudioContext));
        },

        start: function() {
            if (Mic.on) return Promise.resolve();
            var AC = window.AudioContext || window.webkitAudioContext;
            Mic.ctx = Mic.ctx || new AC();
            return navigator.mediaDevices.getUserMedia({audio: {
                echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1
            }}).then(function(stream) {
                Mic.stream = stream;
                if (Mic.ctx.state === 'suspended') Mic.ctx.resume();
                return Mic.tap();
            }).then(function(node) {
                var src = Mic.ctx.createMediaStreamSource(Mic.stream);
                Mic.node = node;
                Mic.detector = new MicDetector(Mic.ctx.sampleRate, {
                    onNote: function(m) { Mic.onNote(m); },
                    onNoteOff: function(m) { Mic.onNoteOff(m); },
                    onLevel: function(l) { Mic.onLevel(l); },
                    isGated: function() { return Mic.isGated(); },
                    onFrame: Mic.onFrame
                });
                src.connect(Mic.node);   // nothing of the mic reaches the speakers (see tap)
                Mic.on = true;
                if (Mic.remember) {
                    try { localStorage.setItem(Mic.PREF, '1'); } catch (e) {}
                }
                Mic.onState(true);
            });
        },

        // A node that hands the mic's samples to the detector: the AudioWorklet (mic-worklet.js), or,
        // where that's missing or its module doesn't load within 3 s, a ScriptProcessorNode
        // (deprecated, but everywhere), which has to reach the output to run: through a gain of 0.
        tap: function() {
            var feed = function(samples) { if (Mic.on) Mic.detector.process(samples); };
            var fallback = function() {
                var sp = Mic.ctx.createScriptProcessor(1024, 1, 1);
                var mute = Mic.ctx.createGain();
                mute.gain.value = 0;
                sp.connect(mute);
                mute.connect(Mic.ctx.destination);
                sp.onaudioprocess = function(ev) { feed(new Float32Array(ev.inputBuffer.getChannelData(0))); };
                sp.kind = 'script-processor';
                return sp;
            };
            if (!Mic.ctx.audioWorklet || !window.AudioWorkletNode) return Promise.resolve(fallback());
            var loaded = Mic.workletLoaded || Promise.race([
                Mic.ctx.audioWorklet.addModule(ROOT + '/static/js/mic-worklet.js').then(function() { return true; }),
                new Promise(function(resolve) { setTimeout(function() { resolve(false); }, 3000); })
            ]);
            Mic.workletLoaded = loaded;
            return loaded.then(function(ok) {
                if (!ok) return fallback();
                var node = new AudioWorkletNode(Mic.ctx, 'mic-tap');
                node.port.onmessage = function(ev) { feed(ev.data); };
                node.kind = 'worklet';
                return node;
            }, fallback);
        },

        stop: function() {
            Mic.on = false;
            if (Mic.stream) Mic.stream.getTracks().forEach(function(t) { t.stop(); });
            if (Mic.node) Mic.node.disconnect();
            Mic.stream = Mic.node = null;
            if (Mic.detector && Mic.detector.note) Mic.detector.end();
            if (Mic.remember) {
                try { localStorage.removeItem(Mic.PREF); } catch (e) {}
            }
            Mic.onState(false);
        },

        wanted: function() {
            try { return localStorage.getItem(Mic.PREF) === '1'; } catch (e) { return false; }
        }
    };

    root.MicDetector = MicDetector;
    root.Mic = Mic;
    root.micNoteName = noteName;
    root.mpm = mpm;
})(window);
