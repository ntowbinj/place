# train_bass_model.py
# Learns a Markov-style walking-bass model from FiloBass (filobass_beats.py) and writes
# Site/data/bass_model.json for static/js/band/arranger.js. Needs numpy:
#
#   ../../venv-train/bin/python tools/train_bass_model.py path/to/note_data.csv
#
# Each beat's note is chosen among candidate pitches by a product of learned tables, each raised
# to a fitted weight (a log-linear "product of experts"):
#   step      P(interval from the previous note | previous interval, beat role)   second-order Markov
#   degree    P(pitch relative to the chord | chord family, beat role, strong/weak beat)
#   approach  P(distance to the next chord's bass note), only on the beat before a change
#   register  P(pitch)
# Beat roles: 'change' (a chord starts), 'pre' (the next beat starts one), 'mid'. On change beats
# the degree is measured from the slash bass, if any. The weights are fitted by leave-tunes-out
# cross-validation (held-out log-likelihood of the notes the players actually chose).
# Ornaments (skip eighths, triplet pickups) and held notes are sampled from their own tables.
import itertools
import json
import os
import sys
from collections import Counter, defaultdict

import numpy as np

import filobass_beats as FB

LO, HI = 24, 62                   # candidate pitches (sounding), E1 is 28
CANDS = np.arange(LO, HI + 1)
MAX_IV = 12                       # step table covers -12..12; bigger leaps share an edge bucket
ROLES = ['change', 'mid', 'pre']
FAMILIES = ['maj', 'm7', 'm', '7', 'm7b5', 'dim']
FAMILY_BACKOFF = {'m': 'm7', 'dim': None, 'm7b5': None, 'maj': None, 'm7': None, '7': None}
ALPHA = 20.0                      # pseudo-counts toward the backoff distribution
OUT = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), 'Site', 'data', 'bass_model.json')


def clip_iv(iv):
    return max(-MAX_IV - 1, min(MAX_IV + 1, iv))


def role(b):
    return 'change' if b['change'] else ('pre' if b['pre'] else 'mid')


def ref_pc(b):
    ch = b['chord']
    if b['change'] and ch['bass'] is not None:
        return ch['bass']
    return ch['root']


def approach_d(pitch, nxt):
    """Signed distance from pitch to the nearest note of the next chord's bass pc, in -6..5."""
    target = nxt['bass'] if nxt['bass'] is not None else nxt['root']
    return (target - pitch + 6) % 12 - 6


def samples(tunes):
    """One row per beat with a note and a known previous note: the context and the choice."""
    out = []
    for t in tunes:
        prev, prev_iv = None, None
        for b in t['beats']:
            if b is None or b['chord']['family'] is None:
                prev, prev_iv = None, None
                continue
            if b['pitch'] is None:
                continue   # held note or rest: the line continues from the last note
            if prev is not None:
                out.append({'pitch': b['pitch'], 'prev': prev, 'prev_iv': prev_iv, 'role': role(b),
                            'strong': b['bar_beat'] % 2 == 0, 'family': b['chord']['family'],
                            'ref': ref_pc(b), 'next': b['next'] if b['pre'] else None})
            prev_iv = None if prev is None else clip_iv(b['pitch'] - prev)
            prev = b['pitch']
    return out


def norm(v):
    v = np.asarray(v, float)
    return v / v.sum()


class Tables:
    """The four distributions, smoothed toward simpler ones (backoff by pseudo-counts)."""

    def __init__(self, rows):
        n_iv = 2 * (MAX_IV + 1) + 1
        iv_all = np.ones(n_iv)
        iv_role = defaultdict(lambda: np.zeros(n_iv))
        iv_ctx = defaultdict(lambda: np.zeros(n_iv))
        deg_role = defaultdict(lambda: np.zeros(12))
        deg_ctx = defaultdict(lambda: np.zeros(12))
        appr = np.ones(12)
        reg = np.ones(HI - LO + 1)
        for r in rows:
            k = clip_iv(r['pitch'] - r['prev']) + MAX_IV + 1
            iv_all[k] += 1
            iv_role[r['role']][k] += 1
            iv_ctx[(r['role'], r['prev_iv'])][k] += 1
            d = (r['pitch'] - r['ref']) % 12
            deg_role[(r['role'], r['strong'])][d] += 1
            deg_ctx[(r['family'], r['role'], r['strong'])][d] += 1
            if r['next'] is not None:
                appr[approach_d(r['pitch'], r['next']) + 6] += 1
            if LO <= r['pitch'] <= HI:
                reg[r['pitch'] - LO] += 1
        self.step = {}
        base = norm(iv_all)
        for ro in ROLES:
            pr = norm(iv_role[ro] + ALPHA * base)
            self.step[(ro, None)] = pr
            for piv in range(-MAX_IV - 1, MAX_IV + 2):
                c = iv_ctx[(ro, piv)]
                self.step[(ro, piv)] = norm(c + ALPHA * pr)
        self.degree = {}
        for ro in ROLES:
            for st in (True, False):
                pr = norm(deg_role[(ro, st)] + ALPHA * np.ones(12) / 12)
                for fam in FAMILIES:
                    parent = pr
                    bo = FAMILY_BACKOFF.get(fam)
                    if bo:
                        parent = norm(deg_ctx[(bo, ro, st)] + ALPHA * pr)
                    self.degree[(fam, ro, st)] = norm(deg_ctx[(fam, ro, st)] + ALPHA * parent)
        self.approach = norm(appr)
        self.register = norm(reg)

    def logs(self, r):
        """Log of each table for every candidate pitch: 4 x len(CANDS)."""
        iv = np.clip(CANDS - r['prev'], -MAX_IV - 1, MAX_IV + 1) + MAX_IV + 1
        step = np.log(self.step[(r['role'], r['prev_iv'])][iv])
        fam = r['family'] if r['family'] in FAMILIES else '7'
        deg = np.log(self.degree[(fam, r['role'], r['strong'])][(CANDS - r['ref']) % 12])
        if r['next'] is not None:
            tgt = r['next']['bass'] if r['next']['bass'] is not None else r['next']['root']
            appr = np.log(self.approach[(tgt - CANDS + 6) % 12])
        else:
            appr = np.zeros(len(CANDS))
        reg = np.log(self.register)
        return np.stack([step, deg, appr, reg])


def ornaments(tunes):
    """Rhythm cells per (role, bar beat) and the ornament notes relative to the main notes."""
    cells = defaultdict(Counter)
    skip = defaultdict(Counter)      # key: next - cur (clipped) -> Counter of orn - cur
    trip = defaultdict(Counter)      # key: next - cur -> Counter of (o1 - cur, o2 - cur)
    for t in tunes:
        bs = t['beats']
        for i, b in enumerate(bs):
            if b is None or b['chord']['family'] is None:
                continue
            offs = tuple(round(o, 3) for o, _ in b['orn'])
            if b['pitch'] is None:
                cell = 'hold' if not b['orn'] else 'other'
            elif offs == ():
                cell = 'q'
            elif offs == (0.5,):
                cell = 'skip'
            elif offs == (0.333, 0.667):
                cell = 'trip'
            else:
                cell = 'other'
            if cell == 'other':
                continue
            cells['%s|%d' % (role(b), b['bar_beat'])][cell] += 1
            nxt = bs[i + 1] if i + 1 < len(bs) else None
            if b['pitch'] is None or nxt is None or nxt['pitch'] is None:
                continue
            total = clip_iv(nxt['pitch'] - b['pitch'])
            if cell == 'skip':
                skip[total][b['orn'][0][1] - b['pitch']] += 1
            elif cell == 'trip':
                trip[total][(b['orn'][0][1] - b['pitch'], b['orn'][1][1] - b['pitch'])] += 1
    return cells, skip, trip


def fit_weights(tunes, folds=6):
    order = sorted(range(len(tunes)), key=lambda i: tunes[i]['title'])
    L, y = [], []
    for f in range(folds):
        test = [tunes[i] for k, i in enumerate(order) if k % folds == f]
        train = [tunes[i] for k, i in enumerate(order) if k % folds != f]
        tab = Tables(samples(train))
        for r in samples(test):
            if LO <= r['pitch'] <= HI:
                L.append(tab.logs(r))
                y.append(r['pitch'] - LO)
    L = np.stack(L)            # N x 4 x C
    y = np.array(y)
    idx = np.arange(len(y))

    def heldout(w):
        z = np.tensordot(L, np.asarray(w), axes=([1], [0]))     # N x C
        z = z - z.max(axis=1, keepdims=True)
        lse = np.log(np.exp(z).sum(axis=1))
        return float((z[idx, y] - lse).mean())

    grid = [0, 0.5, 0.75, 1.0, 1.25, 1.5]
    results = {}
    for w in itertools.product(grid, grid, grid, [0, 0.25, 0.5, 1.0]):
        results[w] = heldout(w)
    best = max(results, key=results.get)
    report = {
        'uniform': float(-np.log(len(CANDS))),
        'register only': results[(0, 0, 0, 1.0)],
        'step only': results[(1.0, 0, 0, 0)],
        'step + degree': results[(1.0, 1.0, 0, 0)],
        'step + degree + approach': results[(1.0, 1.0, 1.0, 0)],
        'best %s' % (best,): results[best],
    }
    return best, report, len(y)


def to_lists(d):
    return {('%s|%s' % k if isinstance(k, tuple) else str(k)): [round(float(x), 6) for x in v] for k, v in d.items()}


def main(csv_path):
    tunes = FB.load(csv_path)
    weights, report, n = fit_weights(tunes)
    print('held-out log-likelihood per note (%d notes, 6 folds by tune):' % n)
    for k, v in report.items():
        print('  %-40s %.3f  (perplexity %.1f)' % (k, v, np.exp(-v)))
    tab = Tables(samples(tunes))
    cells, skip, trip = ornaments(tunes)
    model = {
        'source': 'FiloBass (Riley & Dixon, ISMIR 2023, CC-BY 4.0): 48 tunes, %d beats' % sum(len(t['beats']) for t in tunes),
        'lo': LO, 'hi': HI, 'max_iv': MAX_IV,
        'weights': {'step': weights[0], 'degree': weights[1], 'approach': weights[2], 'register': weights[3]},
        'step': {('%s|%s' % (ro, 'none' if piv is None else piv)): [round(float(x), 6) for x in v]
                 for (ro, piv), v in tab.step.items()},
        'degree': {'%s|%s|%s' % (fam, ro, 'strong' if st else 'weak'): [round(float(x), 6) for x in v]
                   for (fam, ro, st), v in tab.degree.items()},
        'approach': [round(float(x), 6) for x in tab.approach],
        'register': [round(float(x), 6) for x in tab.register],
        'cells': {k: dict(v) for k, v in cells.items()},
        'skip': {str(k): {str(a): c for a, c in v.items()} for k, v in skip.items()},
        'trip': {str(k): {'%d,%d' % a: c for a, c in v.items()} for k, v in trip.items()},
    }
    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    with open(OUT, 'w') as f:
        json.dump(model, f, separators=(',', ':'))
    print('weights', model['weights'], '->', OUT, '(%.0f KB)' % (os.path.getsize(OUT) / 1e3))


if __name__ == '__main__':
    main(sys.argv[1])
