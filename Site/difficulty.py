# difficulty.py
# Bass-line mode's difficulty model and the choice of the next dials.
#
#   P(pass) = sigmoid(skill - difficulty(x))
#
# x is a lesson: its dials and what was actually generated (chord types, inversions, leaps,
# register). difficulty(x) is linear in features of x, including pairwise products of the dial
# features and a couple of squares, so the effect of one dial can depend on another and needn't be
# monotonic. The prior means of the weights hold the assumptions (faster is harder, a bigger boost is
# easier, ...) with enough uncertainty that the player's results can overturn them.
#
# Fitting is online Bayesian logistic regression: a Gaussian belief over (skill, weights), updated
# lesson by lesson with the Laplace / extended-Kalman step. Skill gets extra variance between lessons
# and more between sessions, so it can drift; the weights don't. Nothing is stored: fit() replays
# the player's history each time (a few hundred lessons is a few milliseconds).
#
# The next dials (choose()) come from Thompson sampling: draw one (skill, weights) from the belief,
# and among the dials within a step or two of the current ones, pick those whose predicted pass rate
# is nearest TARGET. The randomness of the draw is the exploration.
import json
import math
import random

TARGET = 0.75
SESSION_GAP = 3 * 3600         # seconds between lessons that start a new session
SKILL_DRIFT_LESSON = 0.01      # variance added to skill per lesson ...
SKILL_DRIFT_SESSION = 0.15     # ... and per new session (warm-up, forgetting, or practice elsewhere)
VELOCITY_FIX_TIME = 1796924146  # before this, MIDI.js ignored velocity: every boost was really 0 dB
MOVE_COST = 0.015              # per dial moved: among near-equal choices, prefer fewer changes

TYPES = ['6', 'maj7', 'dim(maj7)', 'maj7b5', 'm6', 'm(maj7)']
_TEMPLATES = {
    '6': [0, 4, 7, 9], 'maj7': [0, 4, 7, 11], 'dim(maj7)': [0, 3, 6, 11],
    'maj7b5': [0, 4, 6, 11], 'm6': [0, 3, 7, 9], 'm(maj7)': [0, 3, 7, 11],
}
# share of inverted chords the generator makes: types drawn evenly, then one of their inversions
# (6, maj7, m6: 3 of 4 inverted; dim(maj7), maj7b5, m(maj7): 1 of 2) - keep in step with alg.CHORD_TYPES
EXPECTED_INVERTED = (3 * 0.75 + 3 * 0.5) / 6

# dial features: (name, prior mean, prior sd). Positive weight = makes it harder.
DIAL_FEATURES = [
    ('chords', 0.5, 0.4),      # length - 3
    ('tempo', 1.5, 1.0),       # log2(1600 / ms per chord): +1 is twice as fast as the start
    ('wait', 0.3, 0.4),        # log2(26000 / wait ms)
    ('tolerance', -0.4, 0.4),  # tolerance - 1
    ('no_boost', 0.5, 0.5),    # (6 - dB) / 6: +1 is no boost at all
    ('leap', 0.4, 0.5),        # (mean |leap| - 4) / 4, in semitones
]
OTHER_FEATURES = [
    ('maj7', 0.0, 0.5),        # share of the chords to find of each type (6 chords: the baseline)
    ('dim(maj7)', 0.0, 0.5),
    ('maj7b5', 0.0, 0.5),
    ('m6', 0.0, 0.5),
    ('m(maj7)', 0.0, 0.5),
    ('other_type', 0.0, 0.7),  # chords outside the set (the earlier standards-excerpt lessons)
    ('inverted', 0.3, 0.5),    # share inverted, less the generator's average
    ('register', 0.0, 0.4),    # (mean bottom note - 54.5) / 6
    ('tempo^2', 0.0, 0.4),
    ('leap^2', 0.0, 0.3),
]
INTERACTION_SD = 0.2
SKILL_PRIOR = (1.1, 1.0)       # sigmoid(1.1) = 0.75 at the starting dials


def feature_names(interactions=True):
    names = ['skill'] + [n for n, _, _ in DIAL_FEATURES] + [n for n, _, _ in OTHER_FEATURES]
    if interactions:
        d = [n for n, _, _ in DIAL_FEATURES]
        names += ['%s*%s' % (d[i], d[j]) for i in range(len(d)) for j in range(i + 1, len(d))]
    return names


def prior(interactions=True):
    mean = [SKILL_PRIOR[0]] + [m for _, m, _ in DIAL_FEATURES] + [m for _, m, _ in OTHER_FEATURES]
    sds = [SKILL_PRIOR[1]] + [s for _, _, s in DIAL_FEATURES] + [s for _, _, s in OTHER_FEATURES]
    if interactions:
        k = len(DIAL_FEATURES) * (len(DIAL_FEATURES) - 1) // 2
        mean += [0.0] * k
        sds += [INTERACTION_SD] * k
    n = len(mean)
    cov = [[(sds[i] ** 2 if i == j else 0.0) for j in range(n)] for i in range(n)]
    return mean, cov


# ---- features -----------------------------------------------------------------------------------

def chord_type(bottom, upper):
    """(type, inverted) of a voicing, or ('other', None) for one outside the set."""
    pcs = sorted({(p - bottom) % 12 for p in [bottom] + list(upper)})
    for name in TYPES:
        for root in range(12):
            if sorted((root + i) % 12 for i in _TEMPLATES[name]) == pcs:
                return name, root != 0
    return 'other', None


def dial_vector(length, millis, wait, tolerance, boost_db, mean_leap):
    return [
        length - 3,
        math.log2(1600.0 / millis),
        math.log2(26000.0 / wait),
        tolerance - 1,
        (6.0 - boost_db) / 6.0,
        (mean_leap - 4.0) / 4.0,
    ]


def lesson_features(lesson, interactions=True):
    """Feature vector (without the skill term) of a played lesson."""
    seq = lesson.sequence if isinstance(lesson.sequence, list) else json.loads(lesson.sequence)
    voi = lesson.voicings
    if isinstance(voi, str):
        voi = json.loads(voi)
    voi = voi or [[] for _ in seq]
    boost = lesson.emphasis or 0
    if lesson.create_time < VELOCITY_FIX_TIME:
        boost = 0
    leaps = [abs(b - a) for a, b in zip(seq, seq[1:])]
    mean_leap = sum(leaps) / len(leaps) if leaps else 4.0
    dials = dial_vector(lesson.length, lesson.note_duration_millis, lesson.wait_time_millis or 26000,
                        lesson.tolerance if lesson.tolerance is not None else 1, boost, mean_leap)
    # the chords to find: all but the first (shown)
    kinds = [chord_type(b, u) for b, u in zip(seq[1:], voi[1:])] or [('6', True)]
    n = float(len(kinds))
    share = lambda name: sum(1 for k, _ in kinds if k == name) / n
    inv = [i for _, i in kinds if i is not None]
    other = [
        share('maj7'), share('dim(maj7)'), share('maj7b5'), share('m6'), share('m(maj7)'), share('other'),
        (sum(inv) / len(inv) - EXPECTED_INVERTED) if inv else 0.0,
        (sum(seq) / len(seq) - 54.5) / 6.0,
        dials[1] ** 2,
        dials[5] ** 2,
    ]
    return _assemble(dials, other, interactions)


def _assemble(dials, other, interactions):
    x = dials + other
    if interactions:
        x += [dials[i] * dials[j] for i in range(len(dials)) for j in range(i + 1, len(dials))]
    return x


_leap_cache = {}


def expected_mean_leap(max_interval, lo=45, hi=64, length=4, n=3000):
    """Mean |leap| between consecutive bottom notes the generator makes under a largest-leap dial
    (simulated once, ignoring the rule against repeating a chord name, which barely matters)."""
    if max_interval not in _leap_cache:
        rng = random.Random(max_interval)
        tot = cnt = 0
        for _ in range(n):
            p = first = rng.randint(lo, hi)
            for _ in range(length - 1):
                q = rng.choice([c for c in range(lo, hi + 1) if c not in (p, first) and abs(c - p) <= max_interval])
                tot += abs(q - p)
                cnt += 1
                p = q
        _leap_cache[max_interval] = tot / cnt
    return _leap_cache[max_interval]


def dials_features(d, interactions=True):
    """Expected feature vector of lessons made with dials d (the generator's averages for what's
    random: chord types, inversions, register)."""
    dials = dial_vector(d['length'], d['note_duration_millis'], d['wait_time_millis'], d['tolerance'],
                        d['emphasis'], expected_mean_leap(d['max_interval']))
    share = 1.0 / len(TYPES)
    other = [share] * (len(TYPES) - 1) + [0.0, 0.0, 0.0, dials[1] ** 2, dials[5] ** 2]
    return _assemble(dials, other, interactions)


# ---- the model ----------------------------------------------------------------------------------

def sigmoid(z):
    if z < -30:
        return 0.0
    if z > 30:
        return 1.0
    return 1.0 / (1.0 + math.exp(-z))


def _matvec(m, v):
    return [sum(a * b for a, b in zip(row, v)) for row in m]


def _dot(a, b):
    return sum(x * y for x, y in zip(a, b))


class Model:
    def __init__(self, interactions=True):
        self.interactions = interactions
        self.mean, self.cov = prior(interactions)
        self.last_time = None

    @staticmethod
    def design(x):
        """Row for the logit: skill - w.x"""
        return [1.0] + [-v for v in x]

    def predict(self, x, moderated=True):
        """P(pass) for feature vector x, averaging over the uncertainty (probit approximation)."""
        a = self.design(x)
        mu = _dot(a, self.mean)
        if not moderated:
            return sigmoid(mu)
        var = _dot(a, _matvec(self.cov, a))
        return sigmoid(mu / math.sqrt(1 + math.pi * var / 8))

    def drift(self, t):
        if self.last_time is not None:
            self.cov[0][0] += SKILL_DRIFT_SESSION if t - self.last_time > SESSION_GAP else SKILL_DRIFT_LESSON
        self.last_time = t

    def update(self, x, passed, t=None):
        if t is not None:
            self.drift(t)
        a = self.design(x)
        sa = _matvec(self.cov, a)
        s2 = _dot(a, sa)
        p = sigmoid(_dot(a, self.mean))
        h = max(p * (1 - p), 1e-6)
        k = h / (1 + h * s2)
        n = len(a)
        for i in range(n):
            for j in range(n):
                self.cov[i][j] -= k * sa[i] * sa[j]
        # Newton step from the prior mean: m' = m + S' a (y - p) = m + S a (y - p) / (1 + h s2)
        g = (1.0 if passed else 0.0) - p
        for i in range(n):
            self.mean[i] += sa[i] * g / (1 + h * s2)

    def sample(self, rng=random):
        """One draw of (skill, weights) from the belief."""
        n = len(self.mean)
        L = _cholesky(self.cov)
        z = [rng.gauss(0, 1) for _ in range(n)]
        return [self.mean[i] + sum(L[i][j] * z[j] for j in range(i + 1)) for i in range(n)]

    def weights(self):
        names = feature_names(self.interactions)
        return [(names[i], self.mean[i], math.sqrt(max(self.cov[i][i], 0))) for i in range(len(names))]


def _cholesky(a):
    n = len(a)
    L = [[0.0] * n for _ in range(n)]
    for i in range(n):
        for j in range(i + 1):
            s = a[i][j] - sum(L[i][k] * L[j][k] for k in range(j))
            if i == j:
                L[i][j] = math.sqrt(max(s, 1e-12))
            else:
                L[i][j] = s / L[j][j]
    return L


def fit(lesrecs, interactions=True):
    """The model after the player's lesson/recording pairs, oldest first."""
    m = Model(interactions)
    for lr in lesrecs:
        m.update(lesson_features(lr.lesson, interactions), lr.recording.passed, lr.lesson.create_time)
    return m


# ---- choosing the next dials --------------------------------------------------------------------

def candidates(d, step, dial_names):
    """d, every single-dial step from it, and every two-dial step."""
    singles = []
    for k in dial_names:
        for harder in (True, False):
            nv = step(k, d[k], harder)
            if nv is not None:
                singles.append((k, nv))
    out = [(d, 0)]
    for i, (k, v) in enumerate(singles):
        out.append((dict(d, **{k: v}), 1))
        for k2, v2 in singles[i + 1:]:
            if k2 != k:
                out.append((dict(d, **{k: v, k2: v2}), 2))
    return out


def choose(model, d, step, dial_names, rng=random, target=TARGET):
    """Thompson sampling: the candidate dials whose pass rate under one draw from the model is
    nearest the target. Returns (dials, that predicted pass rate, its mean-model pass rate)."""
    theta = model.sample(rng)
    best = None
    for c, moves in candidates(d, step, dial_names):
        x = dials_features(c, model.interactions)
        p = sigmoid(_dot(Model.design(x), theta))
        cost = abs(p - target) + MOVE_COST * moves
        if best is None or cost < best[0]:
            best = (cost, c, p)
    return best[1], best[2], model.predict(dials_features(best[1], model.interactions))
