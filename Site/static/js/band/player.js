// player.js
// Schedules the arranger's passes on the Web Audio clock (setTimeout jitter never reaches the
// groove: a timer just tops up a ~150 ms window of notes scheduled ahead at exact times).
//
//   var p = new Band.Player(ctx, {bass: sampler, piano: sampler, kit: kit});
//   p.start(nextPass, tempo, {countIn: true, loop: true});   // nextPass() -> arranger pass
//   p.position()   // {pass, beat} or null; p.stop()
var Band = window.Band || {};
window.Band = Band;

(function() {
    var LOOKAHEAD = 0.15;   // seconds scheduled ahead
    var TICK = 25;          // ms between top-ups

    function Player(ctx, instruments) {
        this.ctx = ctx;
        this.inst = instruments;
        this.timer = null;
        this.passes = [];
        this.onEnd = null;
    }

    Player.prototype.start = function(nextPass, tempo, opts) {
        opts = opts || {};
        this.stop();
        this.nextPass = nextPass;
        this.tempo = tempo;
        this.loop = opts.loop !== false;
        this.onEnd = opts.onEnd || null;
        this.passCount = 0;
        var t0 = this.ctx.currentTime + 0.1;
        if (opts.countIn) {
            var count = {events: [], beats: 4, countIn: true};
            for (var b = 0; b < 4; b++) count.events.push({inst: 'hat', beat: b, vel: b === 0 ? 0.9 : 0.7});
            this._queue(count, t0);
        } else {
            this._queue(this.nextPass(), t0);
        }
        var self = this;
        this.timer = setInterval(function() { self._tick(); }, TICK);
        this._tick();
    };

    Player.prototype._queue = function(pass, startTime) {
        pass.start = startTime;
        pass.spb = 60 / this.tempo;
        pass.next = 0;
        pass.index = pass.countIn ? -1 : this.passCount++;
        this.passes.push(pass);
    };

    Player.prototype._tick = function() {
        var now = this.ctx.currentTime;
        var horizon = now + LOOKAHEAD;
        for (var i = 0; i < this.passes.length; i++) {
            var p = this.passes[i];
            while (p.next < p.events.length) {
                var e = p.events[p.next];
                var when = p.start + e.beat * p.spb;
                if (when > horizon) break;
                if (when >= now - 0.02) this._play(e, Math.max(when, now), p.spb);
                p.next++;
            }
        }
        // queue the following pass once the last one is within reach
        var last = this.passes[this.passes.length - 1];
        var lastEnd = last.start + last.beats * last.spb;
        if (lastEnd - now < LOOKAHEAD * 2 && !last.queuedNext) {
            last.queuedNext = true;
            if (last.countIn || this.loop) {
                this._queue(this.nextPass(), lastEnd);
            }
        }
        // drop finished passes; stop when nothing is left
        this.passes = this.passes.filter(function(p) { return p.start + p.beats * p.spb > now - 1; });
        if (!this.passes.length || (this.passes.length === 1 && !this.loop && last.queuedNext &&
                                    now > lastEnd)) {
            var cb = this.onEnd;
            this.stop();
            if (cb) cb();
        }
    };

    Player.prototype._play = function(e, when, spb) {
        if (e.inst === 'ride' || e.inst === 'hat') {
            if (this.inst.kit && this.inst.kit.enabled !== false) this.inst.kit[e.inst](when, e.vel);
            return;
        }
        var s = this.inst[e.inst];
        if (s && s.enabled !== false) s.play(e.midi, when, e.dur * spb, e.vel);
    };

    Player.prototype.stop = function() {
        if (this.timer) clearInterval(this.timer);
        this.timer = null;
        this.passes = [];
    };

    Player.prototype.playing = function() {
        return this.timer !== null;
    };

    Player.prototype.position = function() {
        var now = this.ctx.currentTime;
        for (var i = this.passes.length - 1; i >= 0; i--) {
            var p = this.passes[i];
            if (now >= p.start) {
                var beat = (now - p.start) / p.spb;
                return beat < p.beats ? {pass: p.index, beat: beat, countIn: !!p.countIn, data: p} : null;
            }
        }
        return null;
    };

    Band.Player = Player;
})();
