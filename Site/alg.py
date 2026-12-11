import time
import json
import operator as op
import math
import random
from . import data
from . import difficulty
from collections import defaultdict
from .classes import LessonFactory, Lesson, LessonCreate, Recording, LessonRecording
from itertools import groupby

FOURTH = 5
SMOOTH_RANGE = 50
MELODY = 'melody'
CHORD = 'chord'
BASSLINE = 'bassline'

def demote_random(fac):
    print('demoting')
    demotions = []
    if fac.length > 2:
        demotions.append(demote_note_duration)
    if fac.max_interval > 2:
        demotions.append(demote_interval)
    if fac.length > 2:
        demotions.append(demote_length)
    if fac.span > fac.max_interval + 2:
        demotions.append(demote_span)
    if fac.hint_prefix < fac.length - 1 and fac.hint_prefix < 4:
        demotions.append(demote_hint_prefix)
    if not demotions:
        return fac
    rand = random.randint(0, len(demotions) - 1)
    return demotions[rand](fac)

def promote_random(fac):
    print('promoting')
    promotions = [
        promote_length
    ]
    if fac.span > fac.max_interval + 2:
        promotions.append(promote_interval)
    if fac.length > 3:
        promotions.append(promote_note_duration)
    if fac.span < 6:
        return promote_span(fac)
    if fac.span < 6 or (fac.span < 11 and fac.max_interval > FOURTH * 2 - 1) or (fac.span < 16 and fac.length > 4):
        promotions.append(promote_span)
    if fac.hint_prefix > 1:
        promotions.append(promote_hint_prefix)
    rand = random.randint(0, len(promotions) - 1)
    return promotions[rand](fac)


def demote_note_duration(lesson_factory):
    return scale_note_duration_millis(lesson_factory, 1.10)

def promote_note_duration(lesson_factory):
    return scale_note_duration_millis(lesson_factory, 0.90)

def demote_interval(lesson_factory):
    return change_interval(lesson_factory, -1)

def promote_interval(lesson_factory):
    promoted = change_interval(lesson_factory, 1)
    if promoted.max_interval > lesson_factory.span:
        return promote_span(promoted)
    else:
        return promoted

def demote_length(lesson_factory):
    demoted = change_length(lesson_factory, -1)
    if demoted.hint_prefix == demoted.length:
        return promote_hint_prefix(demoted)
    else:
        return demoted

def promote_length(lesson_factory):
    if lesson_factory.hint_prefix < 4:
        return demote_hint_prefix(change_length(lesson_factory, 1))
    else:
        return change_length(lesson_factory, 1)

def demote_span(lesson_factory):
    return change_span(lesson_factory, -1)

def promote_span(lesson_factory):
    return change_span(lesson_factory, 1)

def demote_hint_prefix(lesson_factory):
    return change_hint_prefix(lesson_factory, 1)

def promote_hint_prefix(lesson_factory):
    return change_hint_prefix(lesson_factory, -1)

def scale_note_duration_millis(lesson_factory, factor):
    as_dict = lesson_factory._asdict()
    as_dict['note_duration_millis'] = int(factor * lesson_factory.note_duration_millis)
    return LessonFactory(
        **as_dict
    )

def change_interval(lesson_factory, change):
    as_dict = lesson_factory._asdict()
    as_dict['max_interval'] = change + lesson_factory.max_interval
    return LessonFactory(
        **as_dict
    )

def change_length(lesson_factory, change):
    as_dict = lesson_factory._asdict()
    as_dict['length'] = change + lesson_factory.length
    return LessonFactory(
        **as_dict
    )

def change_span(lesson_factory, change):
    as_dict = lesson_factory._asdict()
    as_dict['span'] = change + lesson_factory.span
    return LessonFactory(
        **as_dict
    )

def change_hint_prefix(lesson_factory, change):
    as_dict = lesson_factory._asdict()
    as_dict['hint_prefix'] = change + lesson_factory.hint_prefix
    return LessonFactory(
        **as_dict
    )

def get_stats(les_recs):
    count = len(les_recs)
    successes = sum([1 for les_rec in les_recs if les_rec.recording.passed])
    time_sum = sum([les_rec.lesson.note_duration_millis for les_rec in les_recs])
    length_sum = sum([les_rec.lesson.length for les_rec in les_recs])
    success_rate = successes / (1.0 * count)
    avg_time = int(time_sum / count)
    avg_length = int(length_sum / count)
    return dict(
        avg_time=avg_time,
        success_rate=success_rate,
        count=count,
        avg_length=avg_length
    )

def get_base_lesson_factory():
    return LessonFactory(
        max_interval=4,
        note_duration_millis=500,
        length=2,
        hint_prefix=1,
        span=5
    )

def get_smoothed_levels(user_id, mode=MELODY):
    lesrecs = list(reversed(get_lesrecs_for_user(user_id, 500000, mode)))
    score = MODES[mode]['score']
    levels = [score(lesrec) for lesrec in lesrecs]
    smoothed = []
    tot = 0
    for i in range(0, len(levels)):
        tot += levels[i]
        if i < SMOOTH_RANGE:
            smoothed.append(
                    (
                        #lesrecs[i].lesson.create_time,
                        i,
                        int(tot / (1.0 * (i + 1)))
                    )
            )
        else:
            tot -= levels[i - SMOOTH_RANGE]
            smoothed.append(
                    (
                        #lesrecs[i].lesson.create_time,
                        i,
                        int(tot / (1.0 * SMOOTH_RANGE))
                    )
            )
    return smoothed




def get_lesrecs_for_user(user_id, limit, mode=MELODY):
    return [LessonRecording(**lesrec) for lesrec in data.do_select(
        dict(lessons=Lesson, recordings=Recording),
        ' FROM lessons JOIN recordings USING (lesson_id) WHERE user_id = ? AND mode = ? ORDER BY lessons.lesson_id DESC limit ?',
        (user_id, mode, limit)
    )]

def get_lessons_for_user(user_id, mode=MELODY):
    m = MODES[mode]
    lesrecs = get_lesrecs_for_user(user_id, SMOOTH_RANGE, mode)
    factory = get_lesson_factory(lesrecs, mode, user_id)
    print('now (%s): %s' % (mode, str(factory)))
    lessons = get_lesson_set(user_id, factory, 5, mode)
    levels = [m['score'](lesrec) for lesrec in lesrecs]
    level = int(sum(levels)/len(levels)) if len(levels) else m['empty_level']()
    ret = {'lessons': lessons, 'level': level}
    if mode == BASSLINE:
        ret['dials'] = bass_dials(factory)
    return ret


def get_factory_from_lesson(lesson):
    ret = LessonFactory(
            max_interval=lesson.max_interval,
            note_duration_millis=lesson.note_duration_millis,
            length=lesson.length,
            hint_prefix=lesson.hint_prefix,
            span=lesson.span,
            emphasis=lesson.emphasis,
            wait_time_millis=lesson.wait_time_millis if lesson.mode == BASSLINE else None,
            tolerance=lesson.tolerance if lesson.mode == BASSLINE else None
    )
    #print('%s from %s') % (str(ret), str(lesson))
    return ret


def get_lesson_factory(recent_lesson_recordings, mode=MELODY, user_id=None):
    m = MODES[mode]
    demote_random, promote_random = m['demote'], m['promote']
    if user_id is not None and mode == BASSLINE:
        last = recent_lesson_recordings[0].lesson.lesson_id if recent_lesson_recordings else None
        manual = _manual_factory(user_id, mode, last)
        if manual is not None:
            return manual
        if recent_lesson_recordings:
            return choose_bass_factory(user_id, get_factory_from_lesson(recent_lesson_recordings[0].lesson))
    if not recent_lesson_recordings:
        return m['base']()
    by_factory = defaultdict(list)
    latest = get_factory_from_lesson(recent_lesson_recordings[0].lesson)
    print('was: %s' % str(latest))
    for les_rec in recent_lesson_recordings:
        by_factory[get_factory_from_lesson(les_rec.lesson)].append(les_rec)
    stats = get_stats(by_factory[latest])
    print(stats)
    if stats['count'] <= 3:
        return latest
    if stats['count'] > 3 and stats['success_rate'] == 0:
        return demote_random(latest)
    if stats['count'] > 3 and stats['success_rate'] == 1:
        return promote_random(latest)
    if stats['count'] > 10 and stats['success_rate'] > 0.9:
        return promote_random(latest)
    if stats['count'] > 10 and stats['success_rate'] < 0.7:
        return demote_random(latest)
    if stats['count'] <= 30:
        print('not changing')
        return latest
    else:
        print('shifting')
        return demote_random(promote_random(latest))

def get_lesson_set(user_id, factory, n, mode=MELODY):
    make = MODES[mode]['lesson']
    return [make(user_id, factory) for x in range(n)]

def get_lesson(user_id, factory):
    base = random.randint(40, 70)
    seq = get_lesson_sequence(base, factory)
    lesson_create = LessonCreate(
        user_id=user_id,
        create_time=int(time.time()),
        note_duration_millis=factory.note_duration_millis,
        wait_time_millis=20000,
        tolerance=int(max(1, ((factory.length - factory.hint_prefix)) * 0.4 + (factory.hint_prefix * 0.3 * 0.4))),
        span=factory.span,
        base=base,
        spanning_interval=max(seq) - min(seq),
        max_interval = factory.max_interval,
        length=factory.length,
        hint_prefix=factory.hint_prefix,
        sequence=seq,
        mode=MELODY,
        label=None,
        voicings=None
    )
    lesson_id = data.do_insert('lessons', lesson_create)
    return Lesson(lesson_id, **lesson_create._asdict())

def get_rand(start, end):
    gap = (end - start) + 1
    power = 1 + (0.5/gap)
    image = gap**power
    res = (random.random() * image)**(1/power)
    return int(start + res)

def get_rand_up_or_down(intv):
    res = get_rand(1, intv)
    neg = random.randint(0, 1)
    if neg:
        return -1 * res
    return res


def get_lesson_sequence(base, factory):
    span = factory.span
    seq = [0]
    while len(seq) < factory.length:
        intv = get_rand_up_or_down(factory.max_interval)
        nxt = seq[-1] + intv
        if not nxt:
            continue
        candidate = seq + [nxt]
        gap = max(candidate) - min(candidate)
        if gap < span:
            seq = candidate
    bottom = min(seq)
    relative = [n - bottom for n in seq]
    slack = span - (max(seq) - min(seq))
    seq_base_offset = random.randint(0, slack - 1) # randint is inclusive range :(
    return [n + base + seq_base_offset for n in relative]

def get_level_from_factory(factory):
    ret = ((factory.length - factory.hint_prefix) + 0.3 * factory.hint_prefix)
    ret *= (factory.max_interval * factory.span)**0.5
    ret *= (1.0/factory.note_duration_millis)
    return int(ret * 1000)
        


def melody_score(lesrec):
    return get_level_from_factory(get_factory_from_lesson(lesrec.lesson)) * (1 if lesrec.recording.passed else 0.5)


# ----------------------------------------------------------------------------------------------
# Chord mode: a chord drawn from CHORD_TYPES (close voicing, random root and inversion) sounds
# with no hint on the grid; the player has 4 + CHORD_TOLERANCE presses to find every note, in any
# order. There's no difficulty progression: the "level" is the percentage right over the last
# SMOOTH_RANGE chords.

# name: (intervals above the root, inversions used: 0 = root position, 1 = first, ...)
CHORD_TYPES = {
    '6':         ([0, 4, 7, 9], [0, 1, 2, 3]),
    'maj7':      ([0, 4, 7, 11], [0, 1, 2, 3]),
    'dim(maj7)': ([0, 3, 6, 11], [0, 2]),
    'maj7b5':    ([0, 4, 6, 11], [0, 2]),
    'm6':        ([0, 3, 7, 9], [0, 1, 2, 3]),
    'm(maj7)':   ([0, 3, 7, 11], [0, 2]),
}
CHORD_DEGREES = {'6': [1, 3, 5, 6], 'm6': [1, 3, 5, 6]}   # others are 1 3 5 7
CHORD_VOICINGS = [(name, inv) for name, (_, invs) in sorted(CHORD_TYPES.items()) for inv in invs]
CHORD_SPAN = 20              # the full grid, 4 columns x 5, so the chord sits well inside its bounds
CHORD_MILLIS = 2000          # how long the chord sounds
CHORD_TOLERANCE = 2          # wrong presses allowed on top of the chord's notes
LETTERS = 'CDEFGAB'
LETTER_PCS = [0, 2, 4, 5, 7, 9, 11]
ACCIDENTALS = {0: '', 1: '#', 2: '##', 11: 'b', 10: 'bb'}
ROOT_SPELLINGS = [['C'], ['C#', 'Db'], ['D'], ['Eb', 'D#'], ['E'], ['F'], ['F#', 'Gb'], ['G'],
                  ['Ab', 'G#'], ['A'], ['Bb', 'A#'], ['B']]


def chord_voicing(name, inversion):
    """Close-voiced semitones above the lowest note, e.g. ('maj7', 1) -> [0, 3, 7, 8]."""
    ivs = CHORD_TYPES[name][0]
    notes = ivs[inversion:] + [i + 12 for i in ivs[:inversion]]
    return [n - notes[0] for n in notes], ivs[inversion]


def _spell(root_name, degree, pitch_class):
    """The note `degree` (3 = third, ...) above root_name, spelled for its pitch class."""
    letter = LETTERS[(LETTERS.index(root_name[0]) + degree - 1) % 7]
    return letter + ACCIDENTALS.get((pitch_class - LETTER_PCS[LETTERS.index(letter)]) % 12, '?')


def chord_label(root_pitch, name, inversion):
    """e.g. 'Amaj7/C#'; a black-key root gets the spelling with fewer accidentals in the chord."""
    ivs = CHORD_TYPES[name][0]
    degrees = CHORD_DEGREES.get(name, [1, 3, 5, 7])
    best = None
    for root in ROOT_SPELLINGS[root_pitch % 12]:
        tones = [_spell(root, d, (root_pitch + i) % 12) for d, i in zip(degrees, ivs)]
        cost = sum(len(t) for t in tones)   # fewest sharps/flats across the whole chord
        if best is None or cost < best[0]:
            best = (cost, root + name + ('/' + tones[inversion] if inversion else ''))
    return best[1]


def get_base_chord_factory():
    return LessonFactory(max_interval=CHORD_SPAN, note_duration_millis=CHORD_MILLIS, hint_prefix=0,
                         length=4, span=CHORD_SPAN)


def get_chord_lesson(user_id, factory):
    name, inversion = random.choice(CHORD_VOICINGS)
    shape, bass_interval = chord_voicing(name, inversion)
    base = random.randint(40, 70)
    bottom = base + random.randint(0, CHORD_SPAN - 1 - shape[-1])
    seq = [bottom + n for n in shape]
    lesson_create = LessonCreate(
        user_id=user_id,
        create_time=int(time.time()),
        note_duration_millis=CHORD_MILLIS,
        wait_time_millis=20000,
        tolerance=CHORD_TOLERANCE,
        span=CHORD_SPAN,
        base=base,
        spanning_interval=max(seq) - min(seq),
        max_interval=CHORD_SPAN,
        length=len(seq),
        hint_prefix=0,
        sequence=seq,
        mode=CHORD,
        label=chord_label(bottom - bass_interval, name, inversion),
        voicings=None
    )
    lesson_id = data.do_insert('lessons', lesson_create)
    return Lesson(lesson_id, **lesson_create._asdict())


def chord_score(lesrec):
    return 100 if lesrec.recording.passed else 0


def _same(fac):
    return fac


# ----------------------------------------------------------------------------------------------
# Bass-line mode: a sequence of random chords from CHORD_TYPES (chord mode's set and inversions),
# close-voiced; the player plays the bottom notes back in order (the first one shown, as melody
# mode's hint), on the full grid. Scored like melody mode. The difficulty is six dials, which the
# player can set (set_dials); otherwise choose_bass_factory picks them with the model in difficulty.py:
#   length               chords in the sequence
#   note_duration_millis how long each chord sounds (the tempo)
#   wait_time_millis     time allowed to answer
#   tolerance            extra (wrong) notes allowed
#   emphasis             how much louder (dB) the bottom note is than the others
#   max_interval         largest move between consecutive bottom notes (semitones)
# (span is always the full grid and hint_prefix 1)

BOTTOM_LO, BOTTOM_HI = 45, 64      # bottom notes: A2 - E4, low enough to read as a bass, high
                                   # enough that close voicings aren't mud; 20 notes = the grid
BASS_SPAN = 20
# dial: (lowest, highest, easiest end, step); the algorithm's steps are these too
DIALS = {
    'length':               (2, 8, 'low', 1),
    'note_duration_millis': (400, 3000, 'high', None),   # steps of 10%
    'wait_time_millis':     (4000, 40000, 'high', None),  # steps of 15%
    'tolerance':            (0, 4, 'high', 1),
    'emphasis':             (0, 12, 'high', 1),       # dB
    'max_interval':         (2, 19, 'low', 1),
}
EMPHASIS_START = 6


def bass_factory(length, millis, wait, tolerance, emphasis, max_interval):
    return LessonFactory(max_interval=int(max_interval), note_duration_millis=int(millis), hint_prefix=1,
                         length=int(length), span=BASS_SPAN, emphasis=int(emphasis),
                         wait_time_millis=int(wait), tolerance=int(tolerance))


def get_base_bass_factory():
    return bass_factory(3, 1600, 26000, 1, EMPHASIS_START, 7)


def bass_dials(fac):
    """A factory's dial values, filling in old lessons' missing ones."""
    base = get_base_bass_factory()
    out = {}
    for k in DIALS:
        v = getattr(fac, k, None)
        out[k] = getattr(base, k) if v is None else v
    return out


def _clamp(k, v):
    lo, hi = DIALS[k][0], DIALS[k][1]
    return max(lo, min(hi, v))


def _step(k, v, harder):
    lo, hi, easy, step = DIALS[k]
    direction = (1 if easy == 'low' else -1) * (1 if harder else -1)
    if k == 'note_duration_millis':
        nv = v * (0.9 if direction < 0 else 1.1)
    elif k == 'wait_time_millis':
        nv = v * (0.85 if direction < 0 else 1.15)
    else:
        nv = v + direction * step
    nv = _clamp(k, int(round(nv)))
    return None if nv == v else nv


def _bass_move(fac, harder):
    d = bass_dials(fac)
    options = []
    for k in DIALS:
        nv = _step(k, d[k], harder)
        if nv is not None:
            options.append(dict(d, **{k: nv}))
    if not options:
        return fac
    c = random.choice(options)
    return bass_factory(c['length'], c['note_duration_millis'], c['wait_time_millis'], c['tolerance'], c['emphasis'],
                        c['max_interval'])


def choose_bass_factory(user_id, latest):
    """The next dials from the difficulty model (difficulty.py) fitted to all of the player's
    bass-line lessons: Thompson sampling toward a 75% pass rate, a step or two from the last ones."""
    lesrecs = get_lesrecs_for_user(user_id, 100000, BASSLINE)[::-1]   # oldest first
    model = difficulty.fit(lesrecs)
    d, p_draw, p_mean = difficulty.choose(model, bass_dials(latest), _step, list(DIALS))
    print('bass model: %d lessons, next %s, P(pass) %.2f (draw %.2f)' % (len(lesrecs), d, p_mean, p_draw))
    return bass_factory(d['length'], d['note_duration_millis'], d['wait_time_millis'], d['tolerance'], d['emphasis'],
                        d['max_interval'])


def promote_bass(fac):
    print('promoting bass line')
    return _bass_move(fac, True)


def demote_bass(fac):
    print('demoting bass line')
    return _bass_move(fac, False)


def set_dials(user_id, mode, values):
    """The player's own dial settings: the next lessons use them, and the algorithm carries on
    adjusting from there. Returns the (clamped) dials."""
    cur = bass_dials(current_factory(user_id, mode))
    for k in DIALS:
        if k in values:
            cur[k] = _clamp(k, int(values[k]))
    fac = bass_factory(cur['length'], cur['note_duration_millis'], cur['wait_time_millis'], cur['tolerance'], cur['emphasis'],
                       cur['max_interval'])
    c = data.get_cursor()
    newest = c.execute('SELECT MAX(lesson_id) FROM lessons WHERE user_id = ? AND mode = ?',
                       (user_id, mode)).fetchone()[0] or 0
    c.execute('INSERT OR REPLACE INTO settings (user_id, mode, factory, set_time, after_lesson) '
              'VALUES (?, ?, ?, ?, ?)', (user_id, mode, json.dumps(fac._asdict()), time.time(), newest))
    data.commit()
    data.close()
    return bass_dials(fac)


def _manual_factory(user_id, mode, last_lesson_id):
    """The player's dial settings, until a lesson made after they were set has been played."""
    c = data.get_cursor()
    row = c.execute('SELECT factory, after_lesson FROM settings WHERE user_id = ? AND mode = ?',
                    (user_id, mode)).fetchone()
    data.close()
    if row is None or (last_lesson_id is not None and last_lesson_id > row['after_lesson']):
        return None
    return LessonFactory(**json.loads(row['factory']))


def current_factory(user_id, mode):
    """The dials as they stand: the player's setting if it's newer than their last lesson, else
    the last lesson's (without the algorithm's next move, which is random), else the start."""
    c = data.get_cursor()
    last = c.execute('SELECT lesson_id FROM lessons WHERE user_id = ? AND mode = ? ORDER BY lesson_id DESC LIMIT 1',
                     (user_id, mode)).fetchone()
    data.close()
    manual = _manual_factory(user_id, mode, last['lesson_id'] if last else None)
    if manual is not None:
        return manual
    if last is None:
        return MODES[mode]['base']()
    rows = data.do_select(dict(lessons=Lesson), ' FROM lessons WHERE lesson_id = ?', (last['lesson_id'],))
    return get_factory_from_lesson(rows[0]['lesson'])


def get_bass_lesson(user_id, factory):
    dials = bass_dials(factory)
    bottoms, voicings, labels = [], [], []
    while len(bottoms) < dials['length']:
        # a type evenly, then one of its inversions, then any root whose bottom note fits
        name = random.choice(sorted(CHORD_TYPES))
        inversion = random.choice(CHORD_TYPES[name][1])
        shape, bass_interval = chord_voicing(name, inversion)
        cands = []
        for p in range(BOTTOM_LO, BOTTOM_HI + 1):
            if bottoms:
                # never the previous bottom note, nor the first (given) one again
                if p == bottoms[-1] or p == bottoms[0] or abs(p - bottoms[-1]) > dials['max_interval']:
                    continue
            label = chord_label(p - bass_interval, name, inversion)
            if labels and label == labels[-1]:
                continue
            cands.append((p, label))
        if not cands:
            continue
        p, label = random.choice(cands)
        bottoms.append(p)
        voicings.append([p + n for n in shape[1:]])   # the notes above the bottom one
        labels.append(label)
    base = BOTTOM_LO   # the full grid covers every possible bottom note
    lesson_create = LessonCreate(
        user_id=user_id,
        create_time=int(time.time()),
        note_duration_millis=dials['note_duration_millis'],
        wait_time_millis=dials['wait_time_millis'],
        tolerance=dials['tolerance'],
        span=BASS_SPAN,
        base=base,
        spanning_interval=max(bottoms) - min(bottoms),
        max_interval=dials['max_interval'],
        length=dials['length'],
        hint_prefix=1,
        sequence=bottoms,
        mode=BASSLINE,
        label=' '.join(labels),
        voicings=voicings,
        emphasis=dials['emphasis']
    )
    lesson_id = data.do_insert('lessons', lesson_create)
    return Lesson(lesson_id, **lesson_create._asdict())


def get_bass_level(factory):
    """Grows with length, tempo and the largest leap, and as the bottom-note boost, the tolerance
    and the wait time shrink."""
    d = bass_dials(factory)
    ret = (d['length'] - 1 + 0.3) * (1000.0 / d['note_duration_millis']) * 15
    ret *= 1 + 0.5 * (12 - d['emphasis']) / 12.0
    ret *= 1 + 0.3 * (d['max_interval'] - 2) / 17.0
    ret /= 1 + 0.15 * d['tolerance']
    ret *= 1 + 0.2 * (40000 - d['wait_time_millis']) / 36000.0
    return int(ret)


def bass_score(lesrec):
    return get_bass_level(get_factory_from_lesson(lesrec.lesson)) * (1 if lesrec.recording.passed else 0.5)


MODES = {
    MELODY: dict(base=get_base_lesson_factory, promote=promote_random, demote=demote_random,
                 lesson=get_lesson, score=melody_score,
                 empty_level=lambda: int(get_level_from_factory(get_base_lesson_factory()) / 2)),
    CHORD: dict(base=get_base_chord_factory, promote=_same, demote=_same,
                lesson=get_chord_lesson, score=chord_score, empty_level=lambda: 0),
    BASSLINE: dict(base=get_base_bass_factory, promote=promote_bass, demote=demote_bass,
                   lesson=get_bass_lesson, score=bass_score,
                   empty_level=lambda: int(get_bass_level(get_base_bass_factory()) / 2)),
}
