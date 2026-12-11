// sampler.js
// Plays MIDI.js-format soundfonts (static/js/MIDI.js/soundfont/*-mp3.js: one base64 mp3 per note)
// through Web Audio, at exact times on the audio clock. The soundfont file is fetched as text and
// its note table read with a regex, so several fonts can be loaded without clobbering the global
// MIDI.Soundfont object the older modes use.
//
//   var s = new Band.Sampler(ctx, url, {lo: 28, hi: 60, gain: 0.9, release: 0.08});
//   s.load().then(...);
//   s.play(midi, whenSeconds, durationSeconds, velocity0to1);
var Band = window.Band || {};
window.Band = Band;

(function() {
    var NAMES = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'];

    function noteName(midi) {
        return NAMES[midi % 12] + (Math.floor(midi / 12) - 1);
    }

    function dataUrlToArrayBuffer(url) {
        var b64 = url.slice(url.indexOf(',') + 1);
        var bin = atob(b64);
        var buf = new Uint8Array(bin.length);
        for (var i = 0; i < bin.length; i++) {
            buf[i] = bin.charCodeAt(i);
        }
        return buf.buffer;
    }

    function decode(ctx, arrayBuffer) {
        // Safari's decodeAudioData only takes callbacks
        return new Promise(function(resolve, reject) {
            ctx.decodeAudioData(arrayBuffer, resolve, reject);
        });
    }

    function Sampler(ctx, url, opts) {
        opts = opts || {};
        this.ctx = ctx;
        this.url = url;
        this.lo = opts.lo || 21;
        this.hi = opts.hi || 108;
        this.release = opts.release || 0.08;
        this.buffers = {};
        this.out = ctx.createGain();
        this.out.gain.value = opts.gain === undefined ? 1 : opts.gain;
        this.out.connect(opts.destination || ctx.destination);
    }

    Sampler.prototype.load = function() {
        var self = this;
        return fetch(this.url).then(function(r) {
            if (!r.ok) {
                throw new Error('soundfont ' + self.url + ': HTTP ' + r.status);
            }
            return r.text();
        }).then(function(text) {
            var re = /"([A-G]b?\d)"\s*:\s*"(data:audio\/[^"]+)"/g;
            var table = {};
            var m;
            while ((m = re.exec(text)) !== null) {
                table[m[1]] = m[2];
            }
            var jobs = [];
            for (var midi = self.lo; midi <= self.hi; midi++) {
                var url = table[noteName(midi)];
                if (!url) {
                    continue;
                }
                jobs.push((function(midi, url) {
                    return decode(self.ctx, dataUrlToArrayBuffer(url)).then(function(buf) {
                        self.buffers[midi] = buf;
                    });
                })(midi, url));
            }
            return Promise.all(jobs);
        }).then(function() {
            return self;
        });
    };

    Sampler.prototype.play = function(midi, when, dur, vel) {
        var buf = this.buffers[midi];
        if (!buf) {
            return;
        }
        var ctx = this.ctx;
        var src = ctx.createBufferSource();
        src.buffer = buf;
        var g = ctx.createGain();
        var v = vel === undefined ? 0.8 : vel;
        var level = v * v;   // velocity curve: soft notes really soft
        g.gain.setValueAtTime(level, when);
        var end = when + Math.max(0.03, dur);
        g.gain.setValueAtTime(level, end);
        g.gain.setTargetAtTime(0, end, this.release / 3);
        src.connect(g);
        g.connect(this.out);
        src.start(when);
        src.stop(end + this.release * 2 + 0.05);
    };

    Sampler.prototype.setGain = function(v) {
        this.out.gain.value = v;
    };

    Band.Sampler = Sampler;
    Band.noteName = noteName;
})();

// A synthesized ride cymbal and hi-hat (no drum soundfont needed): six square waves at
// inharmonic ratios (the 808 recipe) through band- and high-pass filters, with short envelopes.
(function() {
    var RATIOS = [2, 3, 4.16, 5.43, 6.79, 8.21];
    var FUND = 40;

    function Kit(ctx, opts) {
        opts = opts || {};
        this.ctx = ctx;
        this.out = ctx.createGain();
        this.out.gain.value = opts.gain === undefined ? 0.5 : opts.gain;
        this.out.connect(opts.destination || ctx.destination);
    }

    Kit.prototype._metal = function(when, decay, level, bandFreq) {
        var ctx = this.ctx;
        var bp = ctx.createBiquadFilter();
        bp.type = 'bandpass';
        bp.frequency.value = bandFreq;
        var hp = ctx.createBiquadFilter();
        hp.type = 'highpass';
        hp.frequency.value = 7000;
        var g = ctx.createGain();
        g.gain.setValueAtTime(0.0001, when);
        g.gain.exponentialRampToValueAtTime(level, when + 0.002);
        g.gain.exponentialRampToValueAtTime(0.0001, when + decay);
        bp.connect(hp);
        hp.connect(g);
        g.connect(this.out);
        RATIOS.forEach(function(r) {
            var o = ctx.createOscillator();
            o.type = 'square';
            o.frequency.value = FUND * r;
            o.connect(bp);
            o.start(when);
            o.stop(when + decay + 0.05);
        });
    };

    Kit.prototype.ride = function(when, vel) {
        this._metal(when, 0.9, 0.25 * (vel || 0.7), 9000);
    };

    Kit.prototype.hat = function(when, vel) {
        this._metal(when, 0.06, 0.5 * (vel || 0.7), 10000);
    };

    Kit.prototype.setGain = function(v) {
        this.out.gain.value = v;
    };

    Band.Kit = Kit;
})();
