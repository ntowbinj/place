// pitchlab.js: the /pitch test page (templates/pitch.html). Runs mic.js's detector with its per-hop
// hook (onFrame) and draws what it saw: the raw pitch track, the detected notes, the onset flux
// against its threshold, the level against the noise floor, and a log of each decision.
(function() {
    'use strict';
    var SPAN = 8;                       // seconds shown
    var LO = 36, HI = 84;               // C2 - C6 on the pitch plot and keyboard
    var frames = [], notes = [], events = [];
    var current = null;                 // the note sounding {midi, t0}
    var last = {};                      // latest readings
    var params = {fluxDelta: 3, minClarity: 0.8, gamma: 0.1};
    var now = 0;

    function $(id) { return document.getElementById(id); }
    function css(name) { return getComputedStyle(document.documentElement).getPropertyValue(name).trim(); }
    function name(m) { return micNoteName(m); }
    function db(x) { return 20 * Math.log10(Math.max(x, 1e-6)); }

    // ---- detector hooks ----------------------------------------------------------------------
    Mic.remember = false;
    Mic.isGated = function() { return false; };
    Mic.onFrame = function(fr) {
        now = fr.t;
        frames.push(fr);
        while (frames.length && frames[0].t < now - SPAN - 1) frames.shift();
        if (fr.pitch !== undefined) { last.pitch = fr.pitch; last.clarity = fr.clarity; last.pitchT = fr.t; }
        last.rms = fr.rms; last.floor = fr.floor; last.tuning = fr.tuning;
        if (fr.accepted) {
            var a = fr.accepted;
            log('on', fmt(fr.t) + '  ' + name(a.midi) + '  ' + (a.how === 'onset' ?
                'from an onset, decided ' + Math.round(a.after) + ' ms after it' : 'legato: the pitch moved without an onset'));
            last.how = a.how === 'onset' ? 'onset + ' + Math.round(a.after) + ' ms' : 'legato change';
        }
        if (fr.dropped) {
            events.push({t: fr.t, kind: 'drop'});
            log('drop', fmt(fr.t) + '  onset dropped: ' + fr.dropped);
        }
        if (fr.onset) events.push({t: fr.t, kind: 'onset'});
        while (events.length && events[0].t < now - SPAN - 1) events.shift();
    };
    Mic.onNote = function(m) {
        if (current) current.t1 = now;
        current = {midi: m, t0: now, t1: null};
        notes.push(current);
        while (notes.length && notes[0].t1 !== null && notes[0].t1 < now - SPAN - 1) notes.shift();
    };
    Mic.onNoteOff = function(m) {
        if (current && current.midi === m) {
            current.t1 = now;
            log('off', fmt(now) + '  ' + name(m) + ' ended after ' + (now - current.t0).toFixed(2) + ' s');
            current = null;
        }
    };

    function fmt(t) { return t.toFixed(2).padStart(7) + 's'; }

    function log(cls, text) {
        var d = document.createElement('div');
        d.className = cls;
        d.textContent = text;
        var box = $('log');
        box.insertBefore(d, box.firstChild);
        while (box.childNodes.length > 200) box.removeChild(box.lastChild);
    }

    // ---- controls ----------------------------------------------------------------------------
    function applyParams() {
        $('fluxDeltaV').textContent = params.fluxDelta;
        $('minClarityV').textContent = params.minClarity.toFixed(2);
        $('gammaV').textContent = params.gamma.toPrecision(2);
        if (Mic.detector) {
            Mic.detector.fluxDelta = params.fluxDelta;
            Mic.detector.minClarity = params.minClarity;
            Mic.detector.gamma = params.gamma;
        }
    }
    $('fluxDelta').value = params.fluxDelta;
    $('minClarity').value = params.minClarity;
    $('gammaLog').value = Math.log10(params.gamma);
    $('fluxDelta').oninput = function() { params.fluxDelta = +this.value; applyParams(); };
    $('minClarity').oninput = function() { params.minClarity = +this.value; applyParams(); };
    $('gammaLog').oninput = function() { params.gamma = Math.pow(10, +this.value); applyParams(); };
    applyParams();

    $('toggle').onclick = function() {
        if (Mic.on) {
            Mic.stop();
            this.textContent = 'Start mic';
            return;
        }
        if (!Mic.supported()) {
            $('status').textContent = 'No microphone access in this browser' + (window.isSecureContext ? '' : ' (the page has to be https)');
            return;
        }
        $('status').textContent = 'Starting…';
        var btn = this;
        Mic.start().then(function() {
            applyParams();
            btn.textContent = 'Stop mic';
            $('status').textContent = '';
            $('path').textContent = Mic.node.kind === 'worklet' ? 'AudioWorklet' : 'ScriptProcessor (fallback)';
            $('rate').textContent = Mic.ctx.sampleRate + ' Hz, window ' + Math.round(1000 * Mic.detector.W / Mic.ctx.sampleRate) +
                ' ms, hop ' + (1000 * Mic.detector.hop / Mic.ctx.sampleRate).toFixed(1) + ' ms';
        }).catch(function(e) {
            Mic.stop();
            $('status').textContent = 'Could not start the microphone: ' + (e && e.message || e);
        });
    };
    $('clear').onclick = function() { frames = []; notes = []; events = []; $('log').innerHTML = ''; };

    // ---- drawing -----------------------------------------------------------------------------
    function setup(c) {
        var r = window.devicePixelRatio || 1, w = c.clientWidth, h = c.clientHeight;
        if (c.width !== Math.round(w * r) || c.height !== Math.round(h * r)) {
            c.width = Math.round(w * r);
            c.height = Math.round(h * r);
        }
        var g = c.getContext('2d');
        g.setTransform(r, 0, 0, r, 0, 0);
        g.clearRect(0, 0, w, h);
        return {g: g, w: w, h: h};
    }

    var BLACK = {1: 1, 3: 1, 6: 1, 8: 1, 10: 1};
    var LEFT = 34;                        // room for labels on the time plots

    function xOf(t, w) { return LEFT + (w - LEFT) * (1 - (now - t) / SPAN); }

    function drawRoll() {
        var c = setup($('roll')), g = c.g, w = c.w, h = c.h;
        var rowH = h / (HI - LO + 1);
        var yOf = function(m) { return h - (m - LO + 0.5) * rowH; };
        for (var m = LO; m <= HI; m++) {
            if (BLACK[m % 12]) { g.fillStyle = 'rgba(0,0,0,0.18)'; g.fillRect(LEFT, yOf(m) - rowH / 2, w - LEFT, rowH); }
            if (m % 12 === 0) {
                g.fillStyle = css('--line'); g.fillRect(LEFT, yOf(m) + rowH / 2, w - LEFT, 1);
                g.fillStyle = css('--muted'); g.font = '11px monospace'; g.fillText(name(m), 2, yOf(m) + 4);
            }
        }
        // onsets and dropped onsets
        events.forEach(function(e) {
            g.fillStyle = e.kind === 'drop' ? css('--wrong') : 'rgba(255,255,255,0.12)';
            g.fillRect(xOf(e.t, w), 0, e.kind === 'drop' ? 2 : 1, h);
        });
        // detected notes
        g.fillStyle = css('--accent');
        notes.forEach(function(n) {
            var x0 = xOf(n.t0, w), x1 = xOf(n.t1 === null ? now : n.t1, w);
            if (x1 < LEFT) return;
            g.globalAlpha = 0.35;
            g.fillRect(Math.max(LEFT, x0), yOf(n.midi) - rowH / 2, x1 - Math.max(LEFT, x0), rowH);
            g.globalAlpha = 1;
            g.fillRect(Math.max(LEFT, x0), yOf(n.midi) - rowH / 2, 2, rowH);
        });
        // raw pitch readings
        frames.forEach(function(f) {
            if (f.pitch === undefined || f.pitch < LO - 1 || f.pitch > HI + 1) return;
            var ok = f.clarity >= params.minClarity;
            g.fillStyle = ok ? css('--raw') : css('--muted');
            g.globalAlpha = ok ? Math.max(0.25, Math.min(1, (f.clarity - 0.5) * 2)) : 0.25;
            g.fillRect(xOf(f.t, w) - 1, yOf(f.pitch) - 1, ok ? 3 : 2, ok ? 3 : 2);
        });
        g.globalAlpha = 1;
    }

    function drawSeries(id, get, lines, yMin, yMax, label) {
        var c = setup($(id)), g = c.g, w = c.w, h = c.h;
        var yOf = function(v) { return h - 4 - (h - 8) * (v - yMin) / (yMax - yMin); };
        g.fillStyle = css('--muted'); g.font = '11px monospace';
        g.fillText(label(yMax), 2, 12); g.fillText(label(yMin), 2, h - 2);
        lines.forEach(function(L) {
            g.strokeStyle = L.color; g.lineWidth = L.width || 1.5; g.setLineDash(L.dash || []);
            g.beginPath();
            var started = false;
            frames.forEach(function(f) {
                var v = L.get(f);
                if (v === undefined || v === null || !isFinite(v)) return;
                var x = xOf(f.t, w), y = yOf(Math.max(yMin, Math.min(yMax, v)));
                if (x < LEFT) return;
                if (!started) { g.moveTo(x, y); started = true; } else { g.lineTo(x, y); }
            });
            g.stroke();
        });
        g.setLineDash([]);
        if (get) get(g, w, h);
    }

    function drawFlux() {
        var top = 10;
        frames.forEach(function(f) { if (f.t > now - SPAN) top = Math.max(top, f.flux || 0, f.threshold || 0); });
        drawSeries('fluxc', function(g, w, h) {
            g.fillStyle = css('--accent');
            events.forEach(function(e) { if (e.kind === 'onset') g.fillRect(xOf(e.t, w) - 1, 0, 3, 8); });
        }, [
            {get: function(f) { return f.flux; }, color: '#c9a6ff'},
            {get: function(f) { return f.threshold; }, color: css('--warn'), dash: [4, 3], width: 1}
        ], 0, top * 1.05, function(v) { return v.toFixed(0); });
    }

    function drawLevel() {
        drawSeries('levelc', null, [
            {get: function(f) { return db(f.rms); }, color: css('--text')},
            {get: function(f) { return db(f.floor); }, color: css('--muted'), dash: [4, 3], width: 1}
        ], -90, 0, function(v) { return v + ''; });
    }

    function drawKeys() {
        var c = setup($('keys')), g = c.g, w = c.w, h = c.h;
        var whites = [];
        for (var m = LO; m <= HI; m++) if (!BLACK[m % 12]) whites.push(m);
        var kw = w / whites.length, pos = {};
        whites.forEach(function(m, i) { pos[m] = i * kw; });
        var detected = current ? current.midi : null;
        var raw = (last.pitch !== undefined && now - last.pitchT < 0.15 && last.clarity >= params.minClarity) ? Math.round(last.pitch) : null;
        whites.forEach(function(m) {
            g.fillStyle = m === detected ? css('--accent') : '#ddd';
            g.fillRect(pos[m] + 1, 0, kw - 2, h);
            if (m === raw && m !== detected) { g.strokeStyle = css('--raw'); g.lineWidth = 3; g.strokeRect(pos[m] + 2, 2, kw - 4, h - 4); }
            if (m % 12 === 0) { g.fillStyle = '#555'; g.font = '10px monospace'; g.fillText(name(m), pos[m] + 3, h - 4); }
        });
        for (m = LO; m <= HI; m++) {
            if (!BLACK[m % 12]) continue;
            var x = pos[m - 1] + kw * 0.68;
            g.fillStyle = m === detected ? css('--accent') : '#222';
            g.fillRect(x, 0, kw * 0.64, h * 0.6);
            if (m === raw && m !== detected) { g.strokeStyle = css('--raw'); g.lineWidth = 3; g.strokeRect(x + 1, 1, kw * 0.64 - 2, h * 0.6 - 2); }
        }
    }

    function readouts() {
        $('note').textContent = current ? name(current.midi) : '–';
        $('noteHow').textContent = current ? (last.how || '') : ' ';
        var fresh = last.pitch !== undefined && now - last.pitchT < 0.15;
        if (fresh) {
            var nearest = Math.round(last.pitch), cents = Math.round(100 * (last.pitch - nearest));
            $('raw').textContent = name(nearest) + ' ' + (cents >= 0 ? '+' : '') + cents + '¢';
            $('rawCents').textContent = (440 * Math.pow(2, (last.pitch - 69) / 12)).toFixed(1) + ' Hz';
            $('centsBar').style.left = (50 + cents) + '%';
            $('clarity').textContent = last.clarity.toFixed(2);
            $('clarity').style.color = last.clarity >= params.minClarity ? '' : css('--muted');
        } else {
            $('raw').textContent = '–'; $('clarity').textContent = '–'; $('rawCents').textContent = ' ';
        }
        if (last.rms !== undefined) {
            $('level').textContent = db(last.rms).toFixed(0) + ' dB';
            $('floor').textContent = 'noise floor ' + db(last.floor).toFixed(0) + ' dB';
            $('tuning').textContent = (last.tuning >= 0 ? '+' : '') + Math.round(last.tuning) + '¢';
        }
    }

    function frame() {
        if (!$('freeze').checked) {
            drawKeys(); drawRoll(); drawFlux(); drawLevel(); readouts();
        }
        requestAnimationFrame(frame);
    }
    requestAnimationFrame(frame);
})();
