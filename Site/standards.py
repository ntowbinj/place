# standards.py
# Excerpts from the jazz standards in data/standards.json (built by tools/build_standards.py from
# ChoCo's iReal Pro charts): a few bars of real changes for the band to play.
#
#   ex = random_excerpt(bars=4)   # None if standards.json hasn't been built
import json
import os
import random

PATH = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'data', 'standards.json')
_tunes = None


def tunes():
    global _tunes
    if _tunes is None:
        if not os.path.exists(PATH):
            return []
        with open(PATH, encoding='utf-8') as f:
            _tunes = json.load(f)
    return _tunes


def windows(tune, bars):
    """Start bars of the excerpts in a tune: aligned to the excerpt length (phrases are 2/4/8 bars),
    with a chord in every bar and at least one chord change."""
    out = []
    b = tune['bars']
    for start in range(0, len(b) - bars + 1, bars):
        w = b[start:start + bars]
        if any(bar is None for bar in w):
            continue
        if len({c[2] for bar in w for c in bar}) < 2:
            continue
        out.append(start)
    return out


def excerpt(tune, start, bars):
    return {
        'title': tune['title'], 'composer': tune['composer'], 'style': tune['style'],
        'tempo': tune['tempo'], 'key': tune['key'], 'start': start, 'bars': tune['bars'][start:start + bars],
    }


def random_excerpt(bars=4, rng=random):
    ts = tunes()
    if not ts:
        return None
    for _ in range(50):
        t = rng.choice(ts)
        starts = windows(t, bars)
        if starts:
            return excerpt(t, rng.choice(starts), bars)
    return None


# ---- chord pairs for the root-motion exercise -------------------------------------------------

_pairs = None


def pairs():
    """{root motion in semitones up (1-11): [(tune index, bar, chord, next chord), ...]} over every
    pair of consecutive chords (within a run of bars that have chords) whose roots differ."""
    global _pairs
    if _pairs is None:
        _pairs = {m: [] for m in range(1, 12)}
        for ti, t in enumerate(tunes()):
            prev = None
            for bi, bar in enumerate(t['bars']):
                if bar is None:
                    prev = None
                    continue
                for c in bar:
                    if prev is not None:
                        m = (c[3] - prev[1][3]) % 12
                        if m:
                            _pairs[m].append((ti, prev[0], prev[1], c))
                    prev = (bi, c)
    return _pairs


def random_pair(rng=random):
    """Two consecutive chords from a standard. The root motion is drawn evenly first, so the
    answer isn't nearly always 'up a 4th' (real tunes are mostly ii-V-I)."""
    ps = pairs()
    choices = [m for m in ps if ps[m]]
    if not choices:
        return None
    m = rng.choice(choices)
    ti, bar, a, b = rng.choice(ps[m])
    t = tunes()[ti]
    return {'title': t['title'], 'composer': t['composer'], 'bar': bar + 1, 'motion': m,
            'chords': [a, b]}

