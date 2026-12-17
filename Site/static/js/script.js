var globals = {
    downBoxes: {},
    downPitches: {},
    DONE_WAIT_SUCCESS: 1000,
    DONE_WAIT_FAIL: 2000,
    consecutiveEmpties: 0,
    span: 20,
    BLANK_GRAY: '#444'
};

var colors = {
    LISTEN: '#9feeff',
    PLAY: '#9feeff',
    CORRECT: 'white',
    INCORRECT: '#ff0'
};

var playListen = {
    PLAYING: 0,
    LISTENING: 1,
    IDLE: 2,
    BETWEEN: 3
}

var PLAYING_GROUP = 123;
var TIMER_GROUP = 456;

var MELODY = 'melody';
var CHORD = 'chord';
var BASSLINE = 'bassline';
var modeInstructions = {};
modeInstructions[MELODY] = 'PLAY IT BACK';
modeInstructions[CHORD] = 'FIND THE NOTES';
modeInstructions[BASSLINE] = 'PLAY BOTTOM NOTES';

function loadMode() {
    try {
        var m = window.localStorage.getItem('earMode');
        if (m === MELODY || m === CHORD || m === BASSLINE) {
            return m;
        }
    } catch (e) {}
    return MELODY;
}

function saveMode(m) {
    try {
        window.localStorage.setItem('earMode', m);
    } catch (e) {}
}

var state = {
    mode: loadMode(),
    timeouts: {},
    basePitch: 36,
    running: false,
    downHandlers: {},
    playListen: playListen.PLAYING,
    lessonReqId: -1
}
var ctx;

var noteToColorScriabin = {
    'C': '#fd0100',
    'C#': '#6537fc',
    'D': '#ffff6b',
    'D#': '#c900c8',
    'E': '#d5ffeb',
    'F': '#c50224',
    'F#': '#6bb5fc',
    'G': '#ffbd35',
    'G#': '#be01fd',
    'A': '#9fff9e',
    'A#': '#97014b',
    'B': '#9feeff'
}

var white = 'white';
var black = '#333';
var noteToColorPiano = {
    'C': white,
    'C#': black,
    'D': white,
    'D#': black,
    'E': white,
    'F': white,
    'F#': black,
    'G': white,
    'G#': black,
    'A': white,
    'A#': black,
    'B': white
}

var noteToSpellings = {
    'C': 'C',
    'C#': 'C#/Db',
    'D': 'D',
    'D#': 'D#/Eb',
    'E': 'E',
    'F': 'F',
    'F#': 'F#/Gb',
    'G': 'G',
    'G#': 'G#/Ab',
    'A': 'A',
    'A#': 'A#/Bb',
    'B': 'B'
}

var noteToColors;

function byId(id) {
    return document.getElementById(id);
}

function buildNoteToColors() {
    ret = {};
    for (var n in noteToColorScriabin) {
        ret[n] = {};
        var color = noteToColorScriabin[n];
        ret[n].color = color;
        ret[n].idleColor = noteToColorPiano[n];
        if (ret[n].idleColor === white) {
            ret[n].idleDark = '#' + tinycolor(ret[n].idleColor).darken(10).toHex();
            ret[n].idleText = '#888';
        } else {
            ret[n].idleDark = '#' + tinycolor(ret[n].idleColor).darken(8).toHex();
            ret[n].idleText = '#ccc';
        }
        ret[n].altColor = '#' + tinycolor(noteToColorScriabin[n]).brighten(10).toHex();
        var isDark = tinycolor(color).isDark();
        ret[n].isDark = isDark;
        ret[n].slightlyDark = '#' + isDark ? color : tinycolor(color).darken(5).toHex();
        ret[n].dark = '#' + tinycolor(color).desaturate(20).darken(isDark ? 10 : 20).toHex();
        ret[n].veryDark = '#' + tinycolor(color).desaturate(20).darken(40).toHex();
        ret[n].light = '#' + tinycolor(color).brighten(40).toHex();
    };
    return ret;
}

var notes = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
var lowC = 0;
var dim = {
    x: 4,
    y: 5
}

function getPitch(offset) {
    return getRelativeFromBase(offset) + state.basePitch;
}

function getRelativeFromBase(offset) {
    var downNeck = offset % dim.y;
    var string = Math.floor(offset/dim.y);
    return string * FOURTH + downNeck;
}

function boxW() {
    var ret = Math.floor((globals.canvas.width / dim.x));
    return ret;
}

function boxH() {
    var ret = Math.floor((globals.canvas.height / dim.y));
    return ret;
}

function _xy(x, y) {
    return {x: x, y: y};
}

function resolve(xy) {
    return _xy(
        Math.floor(xy.x / boxW()),
        Math.floor(xy.y / boxH())
    );
}

function getNoteDisplayFromOffset(o) {
    var pitch = getPitch(o);
    var idx = (lowC + pitch) % notes.length;
    return notes[idx];
}

function getNoteDisplayFromPitch(p) {
    return notes[p % notes.length];
}

var FOURTH = 5;

function coordToNoteOffset(xy) {
    return xy.x*dim.y + xy.y;
}

function getBoundsForCoord(xy) {
    var ret = {
        xy: _xy(xy.x * boxW(), xy.y * boxH()),
        wh: _xy(boxW(), boxH())
    }
    return ret;
}

function toOffset(xy) {
    return (xy.x * dim.y) + xy.y;
}

function getBoxFromCoord(xy) {
    var offset = coordToNoteOffset(xy);
    var pitch = getPitch(offset);
    var noteDisplay = getNoteDisplayFromPitch(pitch);
    var tritone = getNoteDisplayFromPitch(pitch + 6);
    var isDark = noteToColors[noteDisplay].isDark;
    var slightlyDark = noteToColors[noteDisplay].slightlyDark;
    var dark = noteToColors[noteDisplay].dark;
    var altColor = noteToColors[noteDisplay].altColor;
    var veryDark = noteToColors[noteDisplay].veryDark; 
    var light = noteToColors[noteDisplay].light;
    var idleColor = noteToColors[noteDisplay].idleColor;
    var idleDark = noteToColors[noteDisplay].idleDark;
    var idleText = noteToColors[noteDisplay].idleText;
    var textColor;
    if (isDark) {
        textColor = '#' + tinycolor(noteToColorScriabin[tritone]).desaturate(10).toHex();
    } else {
        textColor = '#' + tinycolor(noteToColorScriabin[tritone]).desaturate(10).toHex();
    }
    return {
        xy: xy,
        offset: offset,
        noteDisplay: noteDisplay,
        pitch: pitch,
        //note: this.offset + lowC,
        color: noteToColors[noteDisplay].color,
        textColor: textColor,
        border: false,
        bounds: getBoundsForCoord(xy),
        checkActive: function() {
            var pos = this.xy.x * FOURTH + this.xy.y;
            if (pos >= globals.span) {
                this.drawColor(globals.BLANK_GRAY);
                return false;
            }
            return true;
        },
        draw: function() {
            if (!this.checkActive()) {
                return;
            }
            var textColor;
            if (this.border) {
                this.drawColor("black");
                this.drawSmall(dark, 55);
                this.drawSmall(this.color, 10);
                textColor = this.textColor;
            } else {
                this.drawColor("black");
                this.drawSmall(idleDark, 55);
                this.drawSmall(idleColor, 10);
                textColor = idleText;
            }
            ctx.fillStyle = textColor;
            var textSizeDivider;
            if (dim.x < 2) {
                textSizeDivider = 10;
            } else {
                textSizeDivider = 5;
            }
            var font = Math.floor(this.bounds.wh.x / textSizeDivider) + 'px sans serif';
            ctx.font = font;
            ctx.fillText(
                noteToSpellings[this.noteDisplay],
                this.bounds.xy.x + this.bounds.wh.x * 0.15,
                this.bounds.xy.y + this.bounds.wh.y * 0.85,
                this.bounds.wh.x - (this.bounds.wh.x / 10)
            );
        },
        drawAlt: function() {
            this.drawColor(light);
            this.drawSmall(altColor, 20);
        },
        drawColor: function(color) {
            ctx.fillStyle = color;
            ctx.fillRect(this.bounds.xy.x, this.bounds.xy.y, this.bounds.wh.x, this.bounds.wh.y);
        },
        drawSmall: function(color, smallness) {
            ctx.fillStyle = color;
            var offset = this.bounds.wh.y / smallness;
            ctx.fillRect(
                this.bounds.xy.x + offset,
                this.bounds.xy.y + offset,
                this.bounds.wh.x - 2 * offset,
                this.bounds.wh.y - 2 * offset
            );
        },
        down: function(skipDraw, silent) {   // silent: heard from the mic, already sounding
            if (!this.checkActive()) {
                return false;
            }
            if (!silent) {
                noteOn(pitch);
            }
            if (!skipDraw) {
                this.drawAlt();
            }
            globals.downBoxes[this.offset] = 1;
            return true;
        },
        up: function(silent) {
            if (!silent) {
                noteOff(pitch);
            }
            this.draw();
            delete globals.downBoxes[this.offset];
        }
    };
}

var grid;
var pitchToGrid;
function getGrid() {
    var grid = [];
    pitchToGrid = {}; // could use list since contiguous keys
    for (var i = 0; i < dim.x; i++) {
        for (var j = 0; j < dim.y; j++) {
            var box = getBoxFromCoord(_xy(i, j));
            grid.push(box);
            if (!pitchToGrid[box.pitch]) {
                pitchToGrid[box.pitch] = box;
            }
        }
    }
    return grid;
}

function xyFromEvent(ev) {
    var x = ev.offsetX ? ev.offsetX : ev.pageX;
    var y = ev.offsetY ? ev.offsetY : ev.pageY;
    var ret = _xy(x, y);
    return ret;
}


function init() {
    event('js');
    $("#ctrlWrapper").css("visibility", "visible");
    var loaded = false;
    noteToColors = buildNoteToColors();
    setTimeout(function() {
        if (!loaded) {
            resize();
        }
    }, 2000);

    MIDI = window.MIDI;
    globals.canvas = canvas;
    MIDI.loadPlugin({
        instrument: "acoustic_grand_piano",
        soundfontUrl: ROOT + "/static/js/MIDI.js/soundfont/",
        callback: function() {
            loaded = true;
            $("#loader").hide();
            event('midiLoaded');
            canvas = byId('canvas');
            var handler = function(ev) {
                var list = [resolve(xyFromEvent(ev))];
                touches(list);
            }
            var clickstate = false;
            var enter = function(ev) {
                clickstate = true;
                handler(ev);
            };
            var end = function(ev) {
                clickstate = false;
                touches([]);
            };
            var touched = false;
            var doTouch = function(ev) {
                if (!touched) {
                    event('touch');
                    touched = true;
                }
                ev.preventDefault();
                var touchList = [];
                tl = ev;
                for (var i = 0; i < ev.touches.length; i++) {
                    touchList.push(resolve(xyFromEvent(ev.touches.item(i))));
                }
                touches(touchList);
            };
            if( /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(navigator.userAgent) ) {
                canvas.addEventListener('touchstart', doTouch);
                canvas.addEventListener('touchmove', doTouch);
                canvas.addEventListener('touchend', function(ev) {
                    touches([]);
                });
            } else {
                canvas.addEventListener('mousedown', enter);
                canvas.addEventListener('mousemove', function(ev) {
                    if (clickstate) {
                        handler(ev);
                    }
                });
                canvas.addEventListener('mouseup', end);
                canvas.addEventListener('mouseout', end);
            }
            resize();
            window.addEventListener('resize', resize);
            setUpCtrl();
        }
    });
}

function getStartStop() {
    return byId('startStop');
}

function showMode() {
    $('.mode').each(function() {
        $(this).toggleClass('active', $(this).data('mode') === state.mode);
    });
}

function setMode(m) {
    if (m === state.mode) {
        return;
    }
    if (state.running) {
        stop();
    }
    state.mode = m;
    saveMode(m);
    $('#level').text('');
    showMode();
    setUpDials();
}

// ---- difficulty dials (bass-line mode) -------------------------------------------------------
// Five sliders the player can set; the algorithm keeps moving them with their results, and the
// sliders follow (each batch of lessons comes with the dials it used).
var DIAL_MODES = {};
DIAL_MODES[BASSLINE] = true;

var dialFormat = {
    length: function(v) { return v + ' chords'; },
    note_duration_millis: function(v) { return (v / 1000).toFixed(1) + ' s/chord'; },
    wait_time_millis: function(v) { return Math.round(v / 1000) + ' s'; },
    tolerance: function(v) { return v === 0 ? 'none' : v + ' extra'; },
    emphasis: function(v) { return '+' + v + ' dB'; },
    max_interval: function(v) { return v + ' (' + INTERVAL_NAMES[v] + ')'; }
};
var INTERVAL_NAMES = ['P1', 'm2', 'M2', 'm3', 'M3', 'P4', 'TT', 'P5', 'm6', 'M6', 'm7', 'M7', 'P8',
                      'm9', 'M9', 'm10', 'M10', 'P11', 'TT+8', 'P12'];

function dialInput(key) {
    return $('#dials input[data-dial="' + key + '"]');
}

function dialValue(key) {
    var v = +dialInput(key).val();
    return key === 'note_duration_millis' ? -v : v;   // tempo slider: right is faster
}

function showDials(d) {
    Object.keys(dialFormat).forEach(function(key) {
        if (!(key in d)) return;
        var input = dialInput(key);
        if (!input.data('dragging')) {   // don't yank a slider out from under the player
            input.val(key === 'note_duration_millis' ? -d[key] : d[key]);
        }
        $('#dials [data-show="' + key + '"]').text(dialFormat[key](d[key]));
    });
}

function setUpDials() {
    var on = !!DIAL_MODES[state.mode];
    $('body').toggleClass('with-dials', on);
    if (typeof resize === 'function' && globals.canvas) {
        resize();
    }
    if (on) {
        $.get(ROOT + '/dials', {mode: state.mode}, function(r) {
            if (r.dials) showDials(r.dials);
        });
    }
}

function wireDials() {
    $('#dials input').each(function() {
        var input = $(this), key = input.data('dial');
        input.on('input', function() {
            input.data('dragging', true);
            $('#dials [data-show="' + key + '"]').text(dialFormat[key](dialValue(key)));
        });
        input.on('change', function() {
            input.data('dragging', false);
            var values = {};
            values[key] = dialValue(key);
            $.post(ROOT + '/dials', {mode: state.mode, values: JSON.stringify(values)}, function(r) {
                if (r.dials) showDials(r.dials);
            }, 'json');
            if (state.running) {
                state.refetch = true;   // the next lesson uses the new setting
            }
        });
    });
}

var superIrritatingHack = false;
var startText = "START"; 
var stopText = "STOP";
function setUpCtrl() {
    var startStop = getStartStop();
    wireDials();
    setUpDials();
    setUpMic();
    $('#skip').on('click', function(ev) {
        ev.preventDefault();
        if (state.skip) {
            state.skip();
        }
    });
    // phones: the dials live in a panel over the grid, opened and closed with DIALS
    $('#dialsToggle').on('click', function(ev) {
        ev.preventDefault();
        $('body').toggleClass('dials-open');
    });
    showMode();
    $('.mode').on('click', function(ev) {
        ev.preventDefault();
        setMode($(this).data('mode'));
    });
    startStop.onclick = function() {
        if (!superIrritatingHack) {
            superIrritatingHack = true;
            MIDI.noteOn(0, 25, 10, 0); 
            MIDI.noteOff(0, 25, 0); 
        }
        var innerText = startStop.innerText;
        if (innerText === startText) {
            $('body').removeClass('dials-open');   // phones: the panel covers the grid
            start();
        } else {
            console.log("stopping");
            stop();
        }
    }
}

function touches(list) {
    var boxes = [];
    for (var t = 0; t < list.length; t++) {
        touch = list[t];
        var box = grid[toOffset(touch)];
        if (box) { // TODO have precondition this is not undefined
            boxes.push(box);
        }
    }
    doDownBoxes(boxes);
}

function clearDownHandlers() {
    state.downHandlers = {};
}

function indexBoxes(boxList) {
    var index = {};
    for (var b = 0; b < boxList.length; b++) {
        var box = boxList[b];
        index[box.offset] = box;
    }
    return index;
}

function canUserPlayNotes() {
    return (state.playListen != playListen.LISTENING && state.playListen != playListen.BETWEEN);
}

function doDownBoxes(boxes) {
    var index = indexBoxes(boxes);
    if (canUserPlayNotes()) {
        for (var b = 0 ; b < boxes.length; b++) {
            var box = boxes[b];
            if (!(box.offset in globals.downBoxes)) {
                box.down();
                for (var k in state.downHandlers) {
                    state.downHandlers[k](box.offset);
                }
            }
        }
    }
    for (var offset in globals.downBoxes) {
        // list containment, O(n)
        if (!(offset in index)) {
            grid[offset].up();
        }
    }
}

function resize() {
    //canvas.width = window.innerWidth;
    //canvas.height = window.innerHeight;
    canvas.width = canvas.offsetWidth;
    canvas.height = canvas.offsetHeight;
    ctx = canvas.getContext('2d');
    ctx.fillStyle = '#888';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    draw();
}

function draw() {
    grid = getGrid();
    for (var n = 0; n < grid.length; n++) {
        grid[n].draw();
    }
}

function finishBatch() {
    run();
}

function startBatch(result) {
    setLevel(result.level);
    if (result.dials) {
        showDials(result.dials);
    }
    doAllLessons(result.lessonList, finishBatch);
}

function getWidthHeightFromSpan(span) {
    return _xy(Math.ceil(span/5), 5);
}

function setGrid(lesson) {
    state.basePitch = lesson.base;
    wh = getWidthHeightFromSpan(lesson.span);
    dim.x = wh.x;
    dim.y = wh.y;
    globals.span = lesson.span;
    resize();
}

function start() {
    state.running = true;
    startStop.innerText = stopText;
    run();
}

function showSkip() {
    $('#skip').toggleClass('enabled', !!state.skip);
}

function stop() {
    state.skip = null;
    showSkip();
    if (state.playListen === playListen.PLAYING) {
        playState.stops++;
    }
    startStop.innerText = startText;
    clearRequest(state.lessonReqId);
    clearDownHandlers();
    clear(PLAYING_GROUP);
    playState.interrupt();
    state.running = false;
    idle();
    globals.consecutiveEmpties = 0;
    allNotesOff();
    draw();
}

function noteOn(v) {
    MIDI.noteOn(0, v, 127, 0); 
    globals.downPitches[v] = 1;
}

function noteOff(v) {
    MIDI.noteOff(0, v, 0); 
    delete globals.downPitches[v];
    globals.appQuietAt = unixtime() + MIC_QUIET_MILLIS;
}

// ---- playing on a real piano (mic.js) -----------------------------------------------------------
// A note heard by the mic goes down on the grid like a tap (same drawing, same downHandlers) but
// without the synth. The mic is ignored while the app is sounding and for a moment after, so it
// doesn't answer with the app's own notes.
var MIC_QUIET_MILLIS = 500;
globals.appQuietAt = 0;

function micGated() {
    return !canUserPlayNotes() || Object.keys(globals.downPitches).length > 0 ||
        unixtime() < globals.appQuietAt;
}

function micDown(pitch) {
    showHeard(pitch);
    var box = pitchToGrid && pitchToGrid[pitch];
    if (!box || micGated()) {
        return;
    }
    if (box.offset in globals.downBoxes) {
        box.up(true);
    }
    if (!box.down(false, true)) {
        return;   // outside the active span, like a tap there
    }
    for (var k in state.downHandlers) {
        state.downHandlers[k](box.offset);
    }
}

function micUp(pitch) {
    var box = pitchToGrid && pitchToGrid[pitch];
    if (box && box.offset in globals.downBoxes) {
        box.up(true);
    }
}

var micLevel = 0, micHeard = '';

function showHeard(pitch) {
    micHeard = micNoteName(pitch);
    showMic();
}

function showMic() {
    var b = $('#mic');
    b.toggleClass('on', Mic.on);
    b.find('.label').text(Mic.on ? 'MIC ' + (micHeard || '\u25CF') : 'MIC');
}

function micMeter() {
    if (!Mic.on) {
        $('#mic .meter').css('width', 0);
        return;
    }
    // level in dB relative to full scale, -60..0 -> 0..100%
    var db = 20 * Math.log10(Math.max(micLevel, 1e-6));
    $('#mic .meter').css('width', Math.max(0, Math.min(100, (db + 60) / 60 * 100)) + '%');
    requestAnimationFrame(micMeter);
}

function startMic() {
    return Mic.start().then(function() {
        micHeard = '';
        showMic();
        requestAnimationFrame(micMeter);
    }).catch(function(e) {
        Mic.stop();
        alert('Could not use the microphone: ' + (e && e.message || e) +
              (window.isSecureContext ? '' : ' (the page has to be served over https)'));
    });
}

function setUpMic() {
    var b = $('#mic');
    if (!Mic.supported()) {
        b.addClass('disabled').attr('title', 'This browser (or an http page) has no microphone access');
        return;
    }
    Mic.onNote = micDown;
    Mic.onNoteOff = micUp;
    Mic.isGated = micGated;
    Mic.onLevel = function(l) { micLevel = l; };
    Mic.onState = showMic;
    b.on('click', function(ev) {
        ev.preventDefault();
        if (Mic.on) {
            Mic.stop();
            micHeard = '';
            showMic();
        } else {
            startMic();
        }
    });
    if (Mic.wanted()) {
        // it was on last time: turn it back on at the first tap (audio needs a user gesture)
        $(document).one('click touchend', function(ev) {
            if (!Mic.on && !$(ev.target).closest('#mic').length) {
                startMic();
            }
        });
    }
    showMic();
}

function allNotesOff() {
    Object.keys(globals.downPitches).forEach(function(pitch) {
        noteOff(pitch);
    });
}

function downWithHintMaybe(pitch, hint) {
    if (hint) {
        pitchToGrid[pitch].border = true;
        pitchToGrid[pitch].down();
    } else {
        noteOn(pitch);
    }
}

function upWithHintMaybe(pitch, hint) {
    if (hint) {
        pitchToGrid[pitch].up();
    } else {
        noteOff(pitch);
    }
}

function doPlayLessonResume(lesson, index, next) {
    if (index >= lesson.sequence.length) {
        next();
        return;
    }
    var pitch = lesson.sequence[index];
    var isHint = index < lesson.hintPrefix; 
    downWithHintMaybe(pitch, isHint);
    timeout(PLAYING_GROUP, function() {
        //noteOff(pitch);
        upWithHintMaybe(pitch, isHint);
        timeout(PLAYING_GROUP,
            function() { doPlayLessonResume(lesson, index + 1, next); },
            lesson.restMillis
        );
    }, lesson.noteDurationMillis);
}

// Chord mode: every note at once, nothing shown on the grid
function doPlayChord(lesson, next) {
    lesson.sequence.forEach(function(pitch) {
        noteOn(pitch);
    });
    timeout(PLAYING_GROUP, function() {
        lesson.sequence.forEach(function(pitch) {
            noteOff(pitch);
        });
        timeout(PLAYING_GROUP, next, lesson.restMillis);
    }, lesson.noteDurationMillis);
}

function showChord(lesson) {
    lesson.sequence.forEach(function(pitch) {
        var box = pitchToGrid[pitch];
        if (box) {
            box.border = true;
            if (!(box.offset in globals.downBoxes)) {
                box.draw();
            }
        }
    });
}

// Bass-line mode: each chord in some inversion; lesson.sequence holds the bottom notes and
// lesson.voicings the notes above them. The bottom note is lesson.emphasis dB louder than the
// rest, less as the player improves. The first bottom note is shown on the grid, like melody
// mode's hint.
// Velocity v plays at gain (v/127)^2 (MIDI.js Plugin), so a ratio of r between velocities is
// 40*log10(r) dB. A third of the boost raises the bottom note above EVEN_VELOCITY (reaching 127
// at the 12 dB maximum), the rest lowers the others.
var EVEN_VELOCITY = 100;

function bassVelocities(db) {
    db = db || 0;
    var bottom = Math.min(127, EVEN_VELOCITY * Math.pow(10, db / 3 / 40));
    var upper = Math.max(1, bottom * Math.pow(10, -db / 40));
    return [bottom, upper];
}

function doPlayChordsResume(lesson, index, next) {
    if (index >= lesson.sequence.length) {
        next();
        return;
    }
    var bottom = lesson.sequence[index];
    var upper = lesson.voicings[index] || [];
    var isHint = index < lesson.hintPrefix;
    var box = pitchToGrid[bottom];
    var vel = bassVelocities(lesson.emphasis);
    var bottomVelocity = vel[0], upperVelocity = vel[1];
    if (isHint && box) {
        box.border = true;
        box.drawAlt();
    }
    MIDI.noteOn(0, bottom, bottomVelocity, 0);
    globals.downPitches[bottom] = 1;
    upper.forEach(function(p) {
        MIDI.noteOn(0, p, upperVelocity, 0);
        globals.downPitches[p] = 1;
    });
    timeout(PLAYING_GROUP, function() {
        noteOff(bottom);
        upper.forEach(function(p) { noteOff(p); });
        if (isHint && box) {
            box.draw();
        }
        timeout(PLAYING_GROUP,
            function() { doPlayChordsResume(lesson, index + 1, next); },
            lesson.restMillis
        );
    }, lesson.noteDurationMillis);
}

var DOWN_HANDLER = 'DOWN_HANDLER';

function timeout(group, f, t) {
    var wrapped = function() {
        deleteTimeout(group);
        f();
    };
    result = setTimeout(wrapped, t);
    state.timeouts[group] = result;
}

function deleteTimeout(group) {
    delete state.timeouts[group];
}

function clear(group) {
    clearTimeout(state.timeouts[group]);
    delete state.timeouts[group];
}

function subSeqRemainder(containee, container) {
    var j = 0;
    for (var i = 0; i < container.length; i++) {
        if (j >= containee.length) {
            return true;
        }
        if (containee[j] === container[i]) {
            j++;
        }
    }
    return containee.length - j;
}

function isSubsequenceGenerous(containee, container, maxlen) {
    var attempts = 0;
    var lastAttemptIndex = 0;
    for (var i = 0; i < container.length; i++) {
        if (container[i] == containee[0]) {
            attempts++;
            remainder = subSeqRemainder(containee, container.slice(i, Math.min(container.length, i + maxlen)));
            if (remainder <= 0) {
                return {success: true, canSucceed: true};
            }
            if (attempts > 2) {
                return {success: false, canSucceed: false};
            }
            lastAttemptIndex = i;
        }
    }
    if (container.length - lastAttemptIndex >= maxlen) {
        return {success: false, canSucceed: false};
    }
    return {success: false, canSucceed: true};
}

function removeUnisons(seq) {
    if (seq.length < 2) {
        return seq;
    }
    var ret = [seq[0]];
    for (var i = 1; i < seq.length; i++) {
        if (ret[ret.length - 1] != seq[i]) {
            ret.push(seq[i]);
        }
    }
    return ret;
}

// Chord mode: lesson.sequence.length + lesson.tolerance presses to hit every chord note, in any
// order. Pressing a note that's already been found again doesn't use up a press.
function chordProgress(recording, lesson) {
    var found = {};
    var nFound = 0;
    var used = 0;
    for (var i = 0; i < recording.notes.length; i++) {
        var p = recording.notes[i];
        if (found[p]) {
            continue;
        }
        used++;
        if (lesson.sequence.indexOf(p) >= 0) {
            found[p] = true;
            nFound++;
        }
    }
    var allowed = lesson.sequence.length + lesson.tolerance;
    return {
        success: nFound === lesson.sequence.length,
        left: allowed - used,
        missing: lesson.sequence.length - nFound
    };
}

function isChordDone(recording, lesson) {
    var progress = chordProgress(recording, lesson);
    if (progress.success) {
        return {isDone: true, wait: globals.DONE_WAIT_SUCCESS, success: true};
    }
    // Already lost once there are fewer tries left than notes still to find
    return {isDone: progress.left < progress.missing, wait: globals.DONE_WAIT_FAIL, success: false};
}

function showPressesLeft(recording, lesson) {
    var el = $('#left');
    if (lesson.mode !== CHORD || !recording) {
        el.text('');
        return;
    }
    var left = chordProgress(recording, lesson).left;
    el.text(left + (left === 1 ? ' try' : ' tries'));
}

function isDone(recording, lesson) {
    if (lesson.mode === CHORD) {
        return isChordDone(recording, lesson);
    }
    var doneLength = lesson.sequence.length + lesson.tolerance;
    var successResult = isSubsequenceGenerous(lesson.sequence, removeUnisons(recording.notes), doneLength);
    var success = successResult.success;
    var wait = success ? globals.DONE_WAIT_SUCCESS : globals.DONE_WAIT_FAIL;
    var notTooLong = {isDone: success, wait: wait, success: success};
    if (success) {
        return notTooLong;
    }
    if (!successResult.canSucceed) {
        return {isDone: true, wait: globals.DONE_WAIT_FAIL, success: false};
    }
    return notTooLong;
}

function setLevel(level) {
    var levelElement = $('#level');
    levelElement.text(state.mode === CHORD ? level + '% right' : 'level ' + level);
}

function listening() {
    var instruction = $('#instruction');
    instruction.text('LISTEN');
    //instruction.css({'color': colors.LISTEN});
    state.playListen = playListen.LISTENING;
}

function playing() {
    var instruction = $('#instruction');
    instruction.text(modeInstructions[state.mode]);
    //instruction.css({'color': colors.PLAY});
    state.playListen = playListen.PLAYING;
}

function correct() {
    var instruction = $('#instruction');
    instruction.text('CORRECT');
    //instruction.css({'color': colors.CORRECT});
}

function incorrect() {
    var instruction = $('#instruction');
    instruction.text('INCORRECT');
    //instruction.css({'color': colors.INCORRECT});
}


function idle() {
    var instruction = $('#instruction');
    instruction.text('');
    state.playListen = playListen.IDLE;
}

function between() {
    var instruction = $('#instruction');
    instruction.text('');
    state.playListen = playListen.BETWEEN;
}

function unixtime() {
    return new Date().getTime();
}


var playState = {
    recordingStartTime: -1,
    recordingBuffer: {},
    stops: 0,
    interrupt: function() {}
};


var onces = {};
var oncesCounter = 0;
function once(f) {
    var id = oncesCounter++;
    onces[id] = 1; 
    return function() {
        if (id in onces) {
            delete onces[id];
            return f.apply(null, arguments);
        } else {
            console.log('already did once: ' + id);
        }
    };
}

var timer = {
    start: function (waitMillis) {
        var start = unixtime();
        var setter = function() {
            var el = $("#timer"); 
            //el.css({'color': colors.PLAY});
            el.text(
                Math.ceil((waitMillis - (unixtime() - start))/1000)
            );
            timeout(
                TIMER_GROUP,
                setter,
                300
            );
        };
        setter();
    },
    clear: function () {
        var el = $("#timer"); 
        el.text('');
        clear(TIMER_GROUP);
    }
};

function doRecordResponse(lesson, finishRecording) {
    playing();
    timer.start(lesson.waitTimeMillis);
    var recording = {};
    playState.recordingStartTime = unixtime();
    recording['notes'] = [];
    recording['noteTimes'] = [];
    showPressesLeft(recording, lesson);
    var finalize = once(function(isDoneResult, ignoreRecording) {
        delete state.downHandlers[DOWN_HANDLER];
        between();
        timer.clear();
        showPressesLeft(null, lesson);
        recording['passed'] = isDoneResult.success;
        if (!ignoreRecording) {
            playState.recordingBuffer[lesson.lessonKey] = recording;
        }
        flushRecordingBuffer();
    });
    playState.interrupt = function() {
        var ignore = playState.stops <= 2;
        finalize(isDone(recording, lesson), ignore);
    }
    var finalizeAndContinue = function(skipped) {
        var isDoneResult = skipped === true
            ? {isDone: true, wait: globals.DONE_WAIT_FAIL, success: false}
            : isDone(recording, lesson);
        state.skip = null;
        showSkip();
        finalize(isDoneResult);
        if (isDoneResult.success) {
            correct();
        } else {
            incorrect();
            if (lesson.mode === CHORD) {
                showChord(lesson);
            }
        }
        if (lesson.label) {
            // the chord name(s), until the next lesson starts; the tune is in the tooltip
            var short = lesson.label.split(' (')[0];
            $('#left').text(short).attr('title', lesson.label).toggleClass('long', short.length > 16);
        }
        if (recording.notes.length === 0 && skipped !== true) {
            globals.consecutiveEmpties++;
            if (globals.consecutiveEmpties > 1) {
                stop();
                return;
            }
        } else {
            globals.consecutiveEmpties = 0;
        }
        timeout(
            PLAYING_GROUP,
            finishRecording,
            isDoneResult.wait
        );
    };
    var downHandler = function(offset) {
        var pitch = getPitch(offset);
        recording.notes.push(pitch);
        recording.noteTimes.push(unixtime() - playState.recordingStartTime);
        if (lesson.mode === CHORD) {
            if (lesson.sequence.indexOf(pitch) >= 0) {
                grid[offset].border = true;   // found notes stay lit (drawn on release)
            }
            showPressesLeft(recording, lesson);
        }
        var isDoneResult = isDone(recording, lesson);
        if (isDoneResult.isDone) {
            clear(PLAYING_GROUP);
            finalizeAndContinue();
        }
    };
    state.downHandlers[DOWN_HANDLER] = downHandler;
    state.skip = function() {   // the SKIP button: give up on this one (recorded as a fail)
        clear(PLAYING_GROUP);
        finalizeAndContinue(true);
    };
    showSkip();
    timeout(
        PLAYING_GROUP,
        finalizeAndContinue,
        lesson.waitTimeMillis
    )
}

function flushRecordingBuffer() {
    if ($.isEmptyObject(playState.recordingBuffer)) {
        return;
    }
    postJson(ROOT + "/recording", playState.recordingBuffer);
    playState.recordingBuffer = {};
}

function doLesson(lesson, next) {
    $('#left').text('');
    listening();
    setGrid(lesson);
    var startLesson = function() {
        var respond = function() {
            doRecordResponse(lesson, next);
        };
        if (lesson.mode === CHORD) {
            doPlayChord(lesson, respond);
        } else if (lesson.mode === BASSLINE) {
            doPlayChordsResume(lesson, 0, respond);
        } else {
            doPlayLessonResume(lesson, 0, respond);
        }
    }
    timeout(PLAYING_GROUP, startLesson, 500);
}

function doAllLessons(lessonList, finish) {
    doAllLessonsResume(lessonList, 0, finish);
}

function doAllLessonsResume(lessonList, index, finish) {
    if (index >= lessonList.length || state.refetch) {
        state.refetch = false;   // dials changed: drop the rest of this batch
        finish();
        return;
    }
    doLesson(
        lessonList[index],
        function() {
            doAllLessonsResume(lessonList, index + 1, finish)
        }
    );
}

var requests = {};
var reqCount = 0;
function getCancelably(path, data, callback) {
    var reqId = reqCount++;
    requests[reqId] = 1;
    $.get(path, data, function(result) {
        if (reqId in requests) {
            callback(result);
        } else {
            console.log("ignoring request " + reqId);
        }
        delete requests[reqId];
    });
    return reqId;
}

function clearRequest(reqId) {
    delete requests[reqId];
}

function run() {
    if (!state.running) {
        return;
    }
    state.lessonReqId = getCancelably(ROOT + "/lessons", {mode: state.mode}, startBatch);
}

function postJson(path, data, success) {
    $.post(
        ROOT + "/recording",
        {json: JSON.stringify(data)}, // why :(
        success,
        'json'
    );
}

function event(ev) {
    $.post(
        ROOT + "/event/" + ev
    );
}


window.addEventListener('load', init);
