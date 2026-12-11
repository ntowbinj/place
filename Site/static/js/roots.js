// roots.js: the /roots exercise (templates/roots.html). Two consecutive chords from a standard
// (/root-pair) sound as piano voicings over the bass holding each root; the bass moves to the
// nearest copy of the second root (at most a tritone), and the player names that interval.
(function() {
    var FONT_DIR = ROOT + '/static/js/MIDI.js/soundfont/';
    var NAMES = {1: 'minor 2nd', 2: 'major 2nd', 3: 'minor 3rd', 4: 'major 3rd', 5: 'perfect 4th', 6: 'tritone'};
    var CHORD_SECONDS = 2.0;
    var STATS_KEY = 'earRootsStats';
    var VOL_KEY = 'earRootsPianoVol';

    var ctx = null, bass = null, piano = null;
    var current = null;       // {pair, s (signed semitones), roots: [midi, midi], voicings}
    var answered = false;
    var session = {right: 0, total: 0};

    function $(id) { return document.getElementById(id); }

    function loadStats() {
        try { return JSON.parse(localStorage.getItem(STATS_KEY)) || {}; } catch (e) { return {}; }
    }

    function saveStats(st) {
        try { localStorage.setItem(STATS_KEY, JSON.stringify(st)); } catch (e) {}
    }

    function label(s) {
        if (Math.abs(s) === 6) return 'a tritone';
        return (s > 0 ? 'up' : 'down') + ' a ' + NAMES[Math.abs(s)];
    }

    function setup() {
        var AC = window.AudioContext || window.webkitAudioContext;
        ctx = new AC();
        bass = new Band.Sampler(ctx, FONT_DIR + 'acoustic_bass_musyngkite-mp3.js', {lo: 28, hi: 50, gain: 1.1, release: 0.15});
        piano = new Band.Sampler(ctx, FONT_DIR + 'acoustic_grand_piano_musyngkite-mp3.js', {lo: 48, hi: 84, gain: +$('pianovol').value, release: 0.25});
        return Promise.all([bass.load(), piano.load()]);
    }

    function newQuestion() {
        return fetch(ROOT + '/root-pair').then(function(r) { return r.json(); }).then(function(pair) {
            if (pair.error) throw new Error(pair.error);
            var m = pair.motion;                       // semitones up, 1-11
            var s = m <= 5 ? m : (m >= 7 ? m - 12 : (Math.random() < 0.5 ? 6 : -6));
            // first root somewhere the second one still fits in E1-D3
            var a = pair.chords[0], b = pair.chords[1];
            var options = [];
            for (var p = 28; p <= 50; p++) {
                if (((p - a[3]) % 12 + 12) % 12 === 0 && p + s >= 28 && p + s <= 50) options.push(p);
            }
            var r1 = options[Math.floor(Math.random() * options.length)];
            var arr = new Band.Arranger();
            var chord = function(c) { return {symbol: c[2], root: c[3], bass: c[4], family: c[5], tones: c[6], scale: c[7]}; };
            current = {pair: pair, s: s, roots: [r1, r1 + s],
                       voicings: [arr.voicing(chord(a)), arr.voicing(chord(b))]};
            answered = false;
            clearMarks();
            $('feedback').innerHTML = '<div class="detail">Listen, then answer.</div>';
        });
    }

    function play() {
        if (!current) return;
        if (ctx.state === 'suspended') ctx.resume();
        var t = ctx.currentTime + 0.08;
        var withChords = $('chords').checked;
        for (var i = 0; i < 2; i++) {
            var at = t + i * CHORD_SECONDS;
            var len = CHORD_SECONDS - 0.12;
            bass.play(current.roots[i], at, len, 0.9);
            if (withChords) {
                current.voicings[i].forEach(function(m, k) { piano.play(m, at + k * 0.012, len, 0.6); });
            }
        }
    }

    function clearMarks() {
        var bs = document.querySelectorAll('#answers button');
        for (var i = 0; i < bs.length; i++) bs[i].classList.remove('right', 'wrong');
    }

    function answer(s) {
        if (!current || answered) return;
        answered = true;
        var ok = s === current.s || (Math.abs(s) === 6 && Math.abs(current.s) === 6);
        session.total++;
        if (ok) session.right++;
        var st = loadStats();
        var key = label(current.s);
        st[key] = st[key] || [0, 0];
        st[key][1]++;
        if (ok) st[key][0]++;
        saveStats(st);

        var bs = document.querySelectorAll('#answers button');
        for (var i = 0; i < bs.length; i++) {
            var v = +bs[i].dataset.s;
            if (v === current.s || (Math.abs(v) === 6 && Math.abs(current.s) === 6)) bs[i].classList.add('right');
            else if (v === s) bs[i].classList.add('wrong');
        }
        var p = current.pair;
        var fb = $('feedback');
        fb.innerHTML = '<div class="verdict"></div><div class="detail"></div>';
        var verdict = fb.querySelector('.verdict');
        verdict.className = 'verdict ' + (ok ? 'ok' : 'no');
        verdict.textContent = (ok ? 'Right: ' : 'No: ') + label(current.s);
        fb.querySelector('.detail').textContent = p.chords[0][2] + ' → ' + p.chords[1][2] +
            ' · ' + p.title + ', bar ' + p.bar;
        showScore();
        $('next').disabled = false;
    }

    function showScore() {
        var st = loadStats();
        var rows = Object.keys(st).sort().map(function(k) {
            var v = st[k];
            return '<tr><td>' + k + '</td><td>' + v[0] + ' / ' + v[1] + '</td><td>' +
                Math.round(100 * v[0] / v[1]) + '%</td></tr>';
        }).join('');
        $('score').innerHTML = 'This session: ' + session.right + ' / ' + session.total +
            (rows ? '<table><tr><th>interval</th><th>right</th><th></th></tr>' + rows + '</table>' : '');
    }

    function next() {
        $('next').disabled = true;
        newQuestion().then(play).catch(function(e) { $('status').textContent = e.message; });
    }

    $('play').onclick = function() {
        if (!current) next(); else play();
        $('play').textContent = 'Replay';
    };
    $('next').onclick = next;
    try {
        var vol = localStorage.getItem(VOL_KEY);
        if (vol !== null) $('pianovol').value = vol;
    } catch (e) {}
    $('pianovol').oninput = function() {
        if (piano) piano.setGain(+this.value);   // applies right away, even mid-chord
        try { localStorage.setItem(VOL_KEY, this.value); } catch (e) {}
    };
    var bs = document.querySelectorAll('#answers button');
    for (var i = 0; i < bs.length; i++) {
        bs[i].onclick = function() { answer(+this.dataset.s); };
    }
    showScore();
    setup().then(function() {
        $('play').disabled = false;
        $('status').textContent = '';
    }).catch(function(e) { $('status').textContent = 'Could not load sounds: ' + e.message; });
})();
