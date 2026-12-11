// band_test.js: the /band test page (templates/band.html)
(function() {
    var FONT_DIR = ROOT + '/static/js/MIDI.js/soundfont/';
    var RANGES = {bass: [24, 62], piano: [48, 84]};
    var DEFAULT_GAIN = {bass: 1, piano: 0.55, kit: 0.35};

    var ctx = null;
    var inst = {};
    var player = null;
    var bassModel = null;
    var arranger = null;
    var excerpt = null;
    var lastPass = null;
    var raf = null;

    function $(id) { return document.getElementById(id); }

    function status(t) { $('status').textContent = t; }

    function ensureContext() {
        if (!ctx) {
            var AC = window.AudioContext || window.webkitAudioContext;
            ctx = new AC();
            player = new Band.Player(ctx, inst);
            inst.kit = new Band.Kit(ctx, {gain: +$('vol-kit').value});
        }
        return ctx;
    }

    function loadFont(which) {
        ensureContext();
        var name = $('font-' + which).value;
        status('Loading ' + which + ' (' + name + ')…');
        var s = new Band.Sampler(ctx, FONT_DIR + name + '-mp3.js',
                                 {lo: RANGES[which][0], hi: RANGES[which][1], gain: +$('vol-' + which).value,
                                  release: which === 'bass' ? 0.06 : 0.12});
        return s.load().then(function() {
            var old = inst[which];
            s.enabled = $('on-' + which).checked;
            inst[which] = s;
            if (old) old.out.disconnect();
            status('');
        }).catch(function(e) {
            status('Could not load ' + name + ': ' + e.message);
            throw e;
        });
    }

    function fetchExcerpt(bars) {
        return fetch(ROOT + '/excerpt?bars=' + bars).then(function(r) { return r.json(); }).then(function(ex) {
            if (ex.error) throw new Error(ex.error);
            excerpt = ex;
            arranger = newArranger();
            setTempo(ex.tempo);
            render();
            return ex;
        });
    }

    var PCS = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'];

    function render() {
        var ex = excerpt;
        $('tune').innerHTML = '';
        var t = document.createElement('div');
        t.textContent = ex.title + ' ';
        var small = document.createElement('small');
        small.textContent = '— ' + ex.composer + ' · bars ' + (ex.start + 1) + '–' + (ex.start + ex.bars.length) +
            ' · key of ' + PCS[ex.key[0]] + (ex.key[1] === 'minor' ? ' minor' : '') + ' · ' + ex.style;
        t.appendChild(small);
        $('tune').appendChild(t);
        var chart = $('chart');
        chart.className = 'chart' + (ex.bars.length === 2 ? ' two' : '');
        chart.innerHTML = '';
        ex.bars.forEach(function(bar, i) {
            var el = document.createElement('div');
            el.className = 'bar';
            el.innerHTML = '<span class="num"></span><div class="chords"></div><div class="beats">' +
                '<i></i><i></i><i></i><i></i></div><div class="bassline"></div>';
            el.querySelector('.num').textContent = ex.start + i + 1;
            var chords = el.querySelector('.chords');
            bar.forEach(function(c) {
                var s = document.createElement('span');
                s.textContent = c[2];
                chords.appendChild(s);
            });
            chart.appendChild(el);
        });
    }

    function showBassLine(pass) {
        var bars = document.querySelectorAll('#chart .bar .bassline');
        var show = $('showbass').checked;
        var perBar = [];
        pass.events.forEach(function(e) {
            if (e.inst !== 'bass' || e.vel < 0.5) return;
            var b = Math.floor(e.beat / 4);
            (perBar[b] = perBar[b] || []).push(Band.noteName(e.midi));
        });
        for (var i = 0; i < bars.length; i++) {
            bars[i].textContent = show && perBar[i] ? perBar[i].join(' ') : '';
        }
    }

    function newArranger() {
        var mode = $('bassline').value;
        return new Band.Arranger(null, {bassModel: mode === 'rules' ? null : bassModel,
                                        rootsOnChanges: mode === 'model-roots'});
    }

    function nextPass() {
        var pass = arranger.arrange(excerpt, +$('tempo').value);
        lastPass = pass;
        return pass;
    }

    function animate() {
        var pos = player && player.position();
        var bars = document.querySelectorAll('#chart .bar');
        var nowBar = -1, nowBeat = -1;
        if (pos && !pos.countIn) {
            nowBar = Math.floor(pos.beat / 4);
            nowBeat = Math.floor(pos.beat % 4);
            if (pos.data !== showBassLine.shown) {
                showBassLine.shown = pos.data;
                showBassLine(pos.data);
            }
        }
        for (var i = 0; i < bars.length; i++) {
            bars[i].classList.toggle('now', i === nowBar);
            var dots = bars[i].querySelectorAll('.beats i');
            for (var d = 0; d < dots.length; d++) dots[d].classList.toggle('on', i === nowBar && d === nowBeat);
        }
        if (player && player.playing()) {
            raf = requestAnimationFrame(animate);
        } else {
            $('play').textContent = 'Play';
            animate.clear(bars);
        }
    }
    animate.clear = function(bars) {
        for (var i = 0; i < bars.length; i++) {
            bars[i].classList.remove('now');
            var dots = bars[i].querySelectorAll('.beats i');
            for (var d = 0; d < dots.length; d++) dots[d].classList.remove('on');
        }
    };

    function play() {
        ensureContext();
        if (ctx.state === 'suspended') ctx.resume();
        player.start(nextPass, +$('tempo').value, {
            loop: $('loop').checked, countIn: $('countin').checked
        });
        $('play').textContent = 'Stop';
        cancelAnimationFrame(raf);
        raf = requestAnimationFrame(animate);
    }

    function stop() {
        if (player) player.stop();
        $('play').textContent = 'Play';
    }

    function setTempo(t) {
        $('tempo').value = t;
        $('tempoval').textContent = t;
    }

    function wire() {
        $('play').onclick = function() {
            if (player && player.playing()) stop(); else play();
        };
        [['new4', 4], ['new2', 2]].forEach(function(b) {
            $(b[0]).onclick = function() {
                var wasPlaying = player && player.playing();
                stop();
                fetchExcerpt(b[1]).then(function() { if (wasPlaying) play(); })
                    .catch(function(e) { status(e.message); });
            };
        });
        $('tempo').oninput = function() { $('tempoval').textContent = this.value; if (player) player.tempo = +this.value; };
        $('tunetempo').onclick = function() { if (excerpt) setTempo(excerpt.tempo); if (player) player.tempo = excerpt.tempo; };
        $('loop').onchange = function() { if (player) player.loop = this.checked; };
        $('showbass').onchange = function() { if (lastPass) showBassLine(showBassLine.shown || lastPass); };
        ['bass', 'piano', 'kit'].forEach(function(w) {
            $('on-' + w).onchange = function() { if (inst[w]) inst[w].enabled = this.checked; };
            $('vol-' + w).oninput = function() { if (inst[w]) inst[w].setGain(+this.value); };
        });
        ['bass', 'piano'].forEach(function(w) {
            $('font-' + w).onchange = function() { loadFont(w); };
        });
        $('bassline').onchange = function() { arranger = newArranger(); };   // takes effect next pass
    }

    wire();
    ensureContext();
    Promise.all([
        Band.BassModel.load(ROOT + '/bass-model').then(function(m) { bassModel = m; })
            .catch(function(e) { $('bassline').value = 'rules'; status(e.message + '; using the rules'); }),
        loadFont('bass'), loadFont('piano')
    ]).then(function() {
        return fetchExcerpt(4);
    }).then(function() {
        $('play').disabled = false;
        status('');
    });
    window.bandTest = {arranger: function() { return arranger; }, excerpt: function() { return excerpt; },
                       ctx: function() { return ctx; }, inst: inst};
})();
