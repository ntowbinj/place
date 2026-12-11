// arranger.js
// Turns an excerpt of changes (from /excerpt: bars of [beat, beats, symbol, root, bass, family,
// tones, scale]) into one pass of a swinging trio: a walking bass line, rootless piano comping and
// ride/hi-hat. Every pass is generated fresh, so a looped excerpt never repeats exactly; the bass
// line and the piano's voice leading carry over from one pass to the next.
//
//   var arr = new Band.Arranger();
//   var pass = arr.arrange(excerpt, tempo);   // {events: [{inst, beat, dur, midi, vel}], beats}
//
// Times are in beats from the start of the pass, with swing already applied to off-beats.
var Band = window.Band || {};
window.Band = Band;

(function() {
    var BASS_LO = 28;    // E1
    var BASS_HI = 50;    // D3
    var VOICING_LO = 50; // lowest note of a piano voicing (D3)
    var VOICING_HI = 79; // highest (G5)

    // Comping patterns per chord length: [eighth-note position, length in beats]; position -1 is
    // the swung eighth before the chord (an anticipation)
    var COMP = {
        8: [[[0, 1.5], [3, 0.4]],          // Charleston
            [[-1, 1.2], [5, 0.4]],
            [[-1, 2.5]],
            [[1, 0.4], [4, 1.2]],
            [[0, 0.4], [3, 1.5]],
            [[2, 0.4], [6, 0.4]],
            [[3, 2]],
            [[0, 2.5]],
            [[-1, 0.4], [3, 0.4], [6, 0.6]]],
        4: [[[0, 1]], [[-1, 1.2]], [[1, 0.5]], [[0, 0.4], [3, 0.4]], [[-1, 0.4], [2, 0.6]]],
        2: [[[0, 0.6]], [[-1, 0.8]]]
    };

    function swingRatio(tempo) {
        if (tempo <= 120) return 0.67;
        if (tempo <= 180) return 0.64;
        if (tempo <= 230) return 0.6;
        return 0.56;
    }

    function mod12(n) {
        return ((n % 12) + 12) % 12;
    }

    // opts.bassModel: a Band.BassModel (else the hand-written rules); opts.rootsOnChanges: force
    // the root (or slash bass) on every chord change, for ear training
    function Arranger(rng, opts) {
        opts = opts || {};
        this.rng = rng || Math.random;
        this.bassModel = opts.bassModel || null;
        this.rootsOnChanges = !!opts.rootsOnChanges;
        // < 1 sharpens the learned distributions (sampling the product of the tables at 1 comes
        // out looser than the players); fitted to FiloBass's own statistics
        this.temperature = opts.temperature || Band.BASS_TEMPERATURE;
        this.lastIv = null;        // interval into lastBass (the model's second-order context)
        this.lastBass = null;      // last bass pitch played
        this.nextRoot = null;      // pitch the last pass's final approach led to
        this.lastVoicing = null;
    }

    Arranger.prototype.pick = function(list) {
        return list[Math.floor(this.rng() * list.length)];
    };

    Arranger.prototype.weighted = function(items, weights) {
        var total = 0;
        for (var i = 0; i < weights.length; i++) total += weights[i];
        if (total <= 0) return items[0];
        var r = this.rng() * total;
        for (var j = 0; j < items.length; j++) {
            r -= weights[j];
            if (r <= 0) return items[j];
        }
        return items[items.length - 1];
    };

    // The excerpt as a list of chord segments with absolute start beats
    function segments(excerpt) {
        var segs = [];
        excerpt.bars.forEach(function(bar, b) {
            bar.forEach(function(c) {
                segs.push({start: b * 4 + c[0], chord: {
                    symbol: c[2], root: c[3], bass: c[4], family: c[5], tones: c[6], scale: c[7]
                }});
            });
        });
        segs.sort(function(a, b) { return a.start - b.start; });
        var end = excerpt.bars.length * 4;
        for (var i = 0; i < segs.length; i++) {
            segs[i].len = (i + 1 < segs.length ? segs[i + 1].start : end) - segs[i].start;
        }
        return segs.filter(function(s) { return s.len > 0; });
    }

    // ---- walking bass -------------------------------------------------------------------------

    function inRange(pc, lo, hi) {
        var out = [];
        for (var p = lo; p <= hi; p++) {
            if (mod12(p) === pc) out.push(p);
        }
        return out;
    }

    Arranger.prototype.placeRoot = function(pc, ref) {
        var options = inRange(pc, BASS_LO, BASS_HI);
        if (ref === null) {
            return this.pick(options.filter(function(p) { return p >= 33 && p <= 45; }).concat(options).slice(0, 1));
        }
        options.sort(function(a, b) { return Math.abs(a - ref) - Math.abs(b - ref); });
        // usually the nearest octave; sometimes the other way, for contour
        if (options.length > 1 && Math.abs(options[1] - ref) <= 9 && this.rng() < 0.3) {
            return options[1];
        }
        return options[0];
    };

    function bassPc(chord) {
        return chord.bass === null || chord.bass === undefined ? chord.root : chord.bass;
    }

    Arranger.prototype.approach = function(target, chord, prev) {
        var self = this;
        var kinds = ['chromatic', 'scale', 'fifth'];
        var kind = this.weighted(kinds, [5, 3, 2]);
        var cands = [];
        if (kind === 'chromatic') {
            cands = [target - 1, target + 1];
        } else if (kind === 'scale') {
            for (var d = -2; d <= 2; d++) {
                if (d !== 0 && chord.scale.indexOf(mod12(target + d - chord.root)) >= 0) {
                    cands.push(target + d);
                }
            }
        } else {
            cands = [target + 7, target - 5];
        }
        cands = cands.filter(function(p) { return p >= BASS_LO && p <= BASS_HI && p !== prev; });
        if (!cands.length) {
            cands = [target - 1, target + 1].filter(function(p) { return p >= BASS_LO && p <= BASS_HI; });
        }
        // prefer the side the line is coming from
        cands.sort(function(a, b) { return Math.abs(a - prev) - Math.abs(b - prev); });
        return this.rng() < 0.7 ? cands[0] : self.pick(cands);
    };

    Arranger.prototype.walkBetween = function(chord, from, to, steps, startBeat) {
        // `steps` notes after `from` and before `to`, on beats startBeat+1 ...
        var chordTones = [0, chord.tones[0], chord.tones[2], chord.tones[1]];
        var line = [];
        var prev = from;
        var dir = 0;
        for (var k = 0; k < steps; k++) {
            var remaining = steps - k;   // notes left to place including this one, before `to`
            var beatInBar = (startBeat + 1 + k) % 4;
            var cands = [];
            var weights = [];
            for (var p = BASS_LO; p <= BASS_HI; p++) {
                var rel = mod12(p - chord.root);
                if (chord.scale.indexOf(rel) < 0) continue;
                var iv = Math.abs(p - prev);
                var w;
                if (iv === 0) w = 0.05;
                else if (iv <= 2) w = 3;
                else if (iv <= 4) w = 2.5;
                else if (iv === 5) w = 1.2;
                else if (iv <= 7) w = 0.7;
                else if (iv === 12) w = 0.4;
                else w = 0.03;
                var isChordTone = chordTones.indexOf(rel) >= 0;
                if (beatInBar % 2 === 0) w *= isChordTone ? 2 : 0.5;   // strong beats: chord tones
                if (Math.abs(to - p) > 4 * remaining + 1) w *= 0.02;    // must still reach `to`
                if (p === to) w *= 0.15;
                var d = p > prev ? 1 : (p < prev ? -1 : 0);
                if (dir !== 0 && d === dir) w *= 1.3;
                cands.push(p);
                weights.push(w);
            }
            var next = this.weighted(cands, weights);
            dir = next > prev ? 1 : (next < prev ? -1 : 0);
            line.push(next);
            prev = next;
        }
        return line;
    };

    Arranger.prototype.bass = function(segs, events) {
        var self = this;
        var roots = [];
        var ref = this.lastBass;
        for (var i = 0; i < segs.length; i++) {
            var r = (i === 0 && this.nextRoot !== null && mod12(this.nextRoot) === bassPc(segs[0].chord))
                ? this.nextRoot : this.placeRoot(bassPc(segs[i].chord), ref);
            roots.push(r);
            ref = r;
        }
        // the loop's next pass starts on the first chord again
        var wrapRoot = this.placeRoot(bassPc(segs[0].chord), roots[roots.length - 1]);
        var notes = [];   // [beat, pitch]
        segs.forEach(function(seg, i) {
            var root = roots[i];
            var target = i + 1 < segs.length ? roots[i + 1] : wrapRoot;
            var nextChord = i + 1 < segs.length ? segs[i + 1].chord : segs[0].chord;
            var beats = Math.round(seg.len);
            notes.push([seg.start, root]);
            if (beats >= 2) {
                var appr = self.approach(target, seg.chord, root);
                var middle = self.walkBetween(seg.chord, root, appr, beats - 2, seg.start);
                middle.forEach(function(p, k) { notes.push([seg.start + 1 + k, p]); });
                notes.push([seg.start + beats - 1, appr]);
            }
        });
        notes.forEach(function(n, i) {
            var beatInBar = n[0] % 4;
            var vel = (beatInBar === 0 || beatInBar === 2 ? 0.86 : 0.78) + (self.rng() - 0.5) * 0.08;
            events.push({inst: 'bass', beat: n[0], dur: 0.92, midi: n[1], vel: vel});
            // now and then a ghosted triplet pickup into the next note
            var next = notes[i + 1];
            if (next && self.rng() < 0.06) {
                events.push({inst: 'bass', beat: n[0] + 2 / 3, dur: 0.2, midi: next[1], vel: 0.4});
            }
        });
        this.lastBass = notes[notes.length - 1][1];
        this.nextRoot = wrapRoot;
    };

    // ---- piano --------------------------------------------------------------------------------

    function stack(pcs) {
        // pitch classes stacked upwards: each note the first one above the last
        var out = [pcs[0]];
        for (var i = 1; i < pcs.length; i++) {
            var p = out[i - 1] + 1;
            while (mod12(p) !== mod12(pcs[i])) p++;
            out.push(p);
        }
        return out;
    }

    function shapes(chord) {
        var t = chord.tones;   // [third, seventh, fifth, ninth, thirteenth]
        var color = t[2];
        if ((chord.family === '7' || chord.family === 'sus') && (t[4] === 8 || t[4] === 9)) {
            color = t[4];      // 13th or b13 instead of the 5th
        }
        var a = stack([t[0], color, t[1], t[3]]);   // 3 5 7 9
        var b = stack([t[1], t[3], t[0], color]);   // 7 9 3 5
        var out = [a, b].filter(function(s) { return s[s.length - 1] - s[0] <= 14; });
        if (!out.length) out.push(stack([t[0], t[2], t[1]]));
        return out;
    }

    Arranger.prototype.voicing = function(chord) {
        var self = this;
        var prev = this.lastVoicing;
        var best = null;
        shapes(chord).forEach(function(shape) {
            for (var oct = 0; oct < 10; oct++) {
                var notes = shape.map(function(i) { return chord.root + i + 12 * oct; });
                if (notes[0] < VOICING_LO) continue;
                if (notes[notes.length - 1] > VOICING_HI) break;
                var cost = 0;
                if (prev && prev.length === notes.length) {
                    for (var k = 0; k < notes.length; k++) cost += Math.abs(notes[k] - prev[k]);
                } else {
                    cost = Math.abs(notes[0] - 57) * 2;   // first chord: around A3
                }
                if (notes[0] < 53 && notes[1] - notes[0] <= 4) cost += 6;   // muddy low thirds
                cost += self.rng() * 3;
                if (!best || cost < best.cost) best = {notes: notes, cost: cost};
            }
        });
        this.lastVoicing = best.notes;
        return best.notes;
    };

    Arranger.prototype.piano = function(segs, swing, events) {
        var self = this;
        var hits = [];   // {beat, len, notes, vel}
        segs.forEach(function(seg, i) {
            var notes = self.voicing(seg.chord);
            var chunks = [];
            for (var s = 0; s < seg.len; s += 4) chunks.push([seg.start + s, Math.min(4, seg.len - s)]);
            chunks.forEach(function(ch, c) {
                if (c > 0 && self.rng() < 0.3) return;   // lay out now and then on long chords
                var eighths = Math.round(ch[1] * 2);
                var lib = COMP[eighths] || [[[0, Math.min(ch[1], 1.5)]]];
                var pattern = self.pick(lib);
                pattern.forEach(function(h) {
                    var pos = h[0];
                    if (pos < 0 && i === 0 && c === 0) pos = 0;   // nothing before the excerpt starts
                    var beat = pos < 0 ? ch[0] - 1 + swing : ch[0] + Math.floor(pos / 2) + (pos % 2 ? swing : 0);
                    hits.push({beat: beat, len: h[1], notes: notes,
                               vel: 0.5 + (pos < 0 ? 0.08 : 0) + (self.rng() - 0.5) * 0.1});
                });
            });
        });
        hits.sort(function(a, b) { return a.beat - b.beat; });
        hits.forEach(function(h, i) {
            var next = hits[i + 1];
            var len = next ? Math.min(h.len, next.beat - h.beat - 0.05) : h.len;
            h.notes.forEach(function(m, k) {
                // a hair of spread, top voice a little louder
                events.push({inst: 'piano', beat: h.beat + k * 0.004, dur: Math.max(0.15, len), midi: m,
                             vel: h.vel + (k === h.notes.length - 1 ? 0.06 : 0)});
            });
        });
    };

    // ---- drums --------------------------------------------------------------------------------

    function drums(beats, swing, events) {
        for (var b = 0; b < beats; b++) {
            var backbeat = b % 2 === 1;
            events.push({inst: 'ride', beat: b, vel: backbeat ? 0.85 : 0.7});
            if (backbeat) {
                events.push({inst: 'ride', beat: b + swing, vel: 0.5});   // the "skip" note
                events.push({inst: 'hat', beat: b, vel: 0.7});
            }
        }
    }

    Arranger.prototype.arrange = function(excerpt, tempo) {
        var segs = segments(excerpt);
        var beats = excerpt.bars.length * 4;
        var swing = swingRatio(tempo);
        var events = [];
        if (this.bassModel) {
            this.modelBass(segs, beats, swing, events);
        } else {
            this.bass(segs, events);
        }
        this.piano(segs, swing, events);
        drums(beats, swing, events);
        events.sort(function(a, b) { return a.beat - b.beat; });
        return {events: events, beats: beats, segments: segs};
    };

    // ---- learned walking bass (FiloBass; tools/train_bass_model.py) ------------------------------

    function BassModel(json) {
        this.m = json;
        this.lo = Math.max(json.lo, 26);
        this.hi = Math.min(json.hi, 60);
    }

    BassModel.load = function(url) {
        return fetch(url).then(function(r) {
            if (!r.ok) throw new Error('bass model: HTTP ' + r.status);
            return r.json();
        }).then(function(j) { return new BassModel(j); });
    };

    var MODEL_FAMILY = {maj: 'maj', m7: 'm7', m: 'm', '7': '7', m7b5: 'm7b5', dim: 'dim', sus: '7', aug: '7'};

    BassModel.prototype.scores = function(ctx, rootsOnChanges) {
        // ctx: {prev, prevIv, role, strong, family, ref, next (pc or null)}
        var m = this.m, w = m.weights;
        var famKey = (MODEL_FAMILY[ctx.family] || '7') + '|' + ctx.role + '|' + (ctx.strong ? 'strong' : 'weak');
        var deg = m.degree[famKey];
        var stepKey = ctx.role + '|' + (ctx.prevIv === null ? 'none' : ctx.prevIv);
        var step = m.step[stepKey] || m.step[ctx.role + '|none'];
        var out = [];
        for (var p = this.lo; p <= this.hi; p++) {
            var lp = w.degree * Math.log(deg[mod12(p - ctx.ref)]) + w.register * Math.log(m.register[p - m.lo]);
            if (ctx.prev !== null) {
                var iv = Math.max(-m.max_iv - 1, Math.min(m.max_iv + 1, p - ctx.prev));
                lp += w.step * Math.log(step[iv + m.max_iv + 1]);
            }
            if (ctx.next !== null) {
                lp += w.approach * Math.log(m.approach[mod12(ctx.next - p + 6)]);
            }
            if (rootsOnChanges && ctx.role === 'change' && mod12(p - ctx.ref) !== 0) {
                lp -= 50;
            }
            out.push([p, lp]);
        }
        return out;
    };

    BassModel.prototype.cell = function(role, barBeat, rng) {
        var c = this.m.cells[role + '|' + barBeat] || {q: 1};
        var keys = Object.keys(c), total = 0, i;
        for (i = 0; i < keys.length; i++) total += c[keys[i]];
        var r = rng() * total;
        for (i = 0; i < keys.length; i++) {
            r -= c[keys[i]];
            if (r <= 0) return keys[i];
        }
        return 'q';
    };

    function sampleTable(table, rng) {
        var keys = Object.keys(table || {}), total = 0, i;
        for (i = 0; i < keys.length; i++) total += table[keys[i]];
        if (!total) return null;
        var r = rng() * total;
        for (i = 0; i < keys.length; i++) {
            r -= table[keys[i]];
            if (r <= 0) return keys[i];
        }
        return keys[keys.length - 1];
    }

    Arranger.prototype.sampleLogits = function(scored) {
        var max = -Infinity, i, t = this.temperature;
        for (i = 0; i < scored.length; i++) max = Math.max(max, scored[i][1]);
        var weights = scored.map(function(s) { return Math.exp((s[1] - max) / t); });
        return this.weighted(scored.map(function(s) { return s[0]; }), weights);
    };

    Arranger.prototype.modelBass = function(segs, beats, swing, events) {
        var self = this, model = this.bassModel, rng = this.rng;
        var segAt = [];
        segs.forEach(function(s, i) { for (var b = s.start; b < s.start + s.len; b++) segAt[b] = i; });
        // 1. rhythm cells and main notes, beat by beat
        var line = [];   // per beat: {pitch (null = held), cell}
        var prev = this.lastBass, prevIv = this.lastIv;
        for (var b = 0; b < beats; b++) {
            var si = segAt[b], seg = segs[si];
            var change = seg.start === b;
            var lastBeat = b === seg.start + seg.len - 1;
            var role = change ? 'change' : (lastBeat ? 'pre' : 'mid');
            var cell = model.cell(role, b % 4, rng);
            if (cell === 'hold' && (b === 0 || change || prev === null)) cell = 'q';
            if (cell === 'hold') {
                line.push({pitch: null, cell: cell});
                continue;
            }
            var nextSeg = segs[si + 1] || segs[0];   // the loop comes back to the first chord
            var ch = seg.chord;
            var ref = change && ch.bass !== null && ch.bass !== undefined ? ch.bass : ch.root;
            var next = role === 'pre' ? bassPc(nextSeg.chord) : null;
            var scored = model.scores({
                prev: prev, prevIv: prevIv, role: role, strong: b % 2 === 0,
                family: ch.family, ref: ref, next: next
            }, this.rootsOnChanges);
            if (prevIv === 0) {   // a note twice in a row is fine; three times sounds stuck
                scored = scored.filter(function(c) { return c[0] !== prev; });
            }
            var p = this.sampleLogits(scored);
            prevIv = prev === null ? null : Math.max(-13, Math.min(13, p - prev));
            prev = p;
            line.push({pitch: p, cell: cell});
        }
        // 2. events, with ornaments sampled from the players' habits between the main notes
        function fit(orn, following) {
            // ornaments are stored relative to the line, so they can land outside the bass's range
            if (orn >= model.lo && orn <= model.hi) return orn;
            var up = following + 1, down = following - 1;
            return down >= model.lo ? down : up;
        }
        for (var i = 0; i < line.length; i++) {
            var note = line[i];
            if (note.pitch === null) continue;
            var held = 1;
            while (i + held < line.length && line[i + held].pitch === null) held++;
            var following = null;
            for (var k = i + 1; k < line.length; k++) {
                if (line[k].pitch !== null) { following = line[k].pitch; break; }
            }
            var vel = (i % 2 === 0 ? 0.86 : 0.78) + (rng() - 0.5) * 0.08;
            var total = following === null ? 0 : Math.max(-13, Math.min(13, following - note.pitch));
            if (note.cell === 'skip' && following !== null) {
                var a = sampleTable(model.m.skip[String(total)], rng);
                var orn = fit(a === null ? following - (total > 0 ? 1 : -1) : note.pitch + parseInt(a, 10), following);
                events.push({inst: 'bass', beat: i, dur: swing - 0.05, midi: note.pitch, vel: vel});
                events.push({inst: 'bass', beat: i + swing, dur: 1 - swing - 0.03, midi: orn, vel: vel * 0.75});
            } else if (note.cell === 'trip' && following !== null) {
                var pair = sampleTable(model.m.trip[String(total)], rng);
                var o = (pair === null ? [note.pitch, following - 1] : pair.split(',').map(function(x) {
                    return note.pitch + parseInt(x, 10);
                })).map(function(x) { return fit(x, following); });
                events.push({inst: 'bass', beat: i, dur: 0.3, midi: note.pitch, vel: vel});
                events.push({inst: 'bass', beat: i + 1 / 3, dur: 0.3, midi: o[0], vel: vel * 0.7});
                events.push({inst: 'bass', beat: i + 2 / 3, dur: 0.3, midi: o[1], vel: vel * 0.75});
            } else {
                events.push({inst: 'bass', beat: i, dur: held - 0.08, midi: note.pitch, vel: vel});
            }
        }
        this.lastBass = prev;
        this.lastIv = prevIv;
    };

    Band.BassModel = BassModel;
    Band.BASS_TEMPERATURE = 0.7;
    Band.Arranger = Arranger;
    Band.swingRatio = swingRatio;
})();
