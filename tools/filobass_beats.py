# filobass_beats.py
# Reads FiloBass's note_data.csv (https://aim-qmul.github.io/FiloBass/, CC-BY 4.0: Riley & Dixon,
# ISMIR 2023) into per-beat walking-bass sequences with their chords, for train_bass_model.py.
#
#   tunes = load(path_to_note_data_csv)
#   tune = {'title', 'player', 'beats': [beat, ...]}, each beat:
#     {'pitch': sounding MIDI pitch on the beat (None if nothing starts there),
#      'orn': [(offset within the beat, pitch), ...] notes starting inside the beat,
#      'chord': {'root', 'bass', 'family'}, 'change': chord starts on this beat,
#      'pre': the next beat starts a new chord, 'next': the next chord (or None), 'bar_beat': 0-3}
import csv
from collections import defaultdict
from fractions import Fraction

PCS = {'C': 0, 'D': 2, 'E': 4, 'F': 5, 'G': 7, 'A': 9, 'B': 11}
# music21 chord kinds -> the families build_standards.py uses
FAMILY = {'7': '7', '7b9': '7', '7#11': '7', 'm7': 'm7', 'maj7': 'maj', '6': 'maj', '': 'maj',
          'maj7#11': 'maj', 'm7b5': 'm7b5', 'dim': 'dim', 'minmaj7': 'm'}


def pc(name):
    """music21 spelling ('B-', 'F#', 'E--') -> pitch class."""
    if not name:
        return None
    name = name.lstrip('/')
    return (PCS[name[0]] + name.count('#') - name.count('-')) % 12


def load(path):
    rows = list(csv.DictReader(open(path, encoding='utf-8')))
    by_tune = defaultdict(list)
    for r in rows:
        by_tune[(r['title'], r['player'])].append(r)
    tunes = []
    for (title, player), rs in by_tune.items():
        chords = {}
        notes = []
        for r in rs:
            if r['chord_id'] and r['chord_root']:
                start = Fraction(r['chord_global_offset'])
                chords[start] = {'root': pc(r['chord_root']), 'bass': pc(r['chord_bass']),
                                 'family': FAMILY.get(r['chord_kind']),
                                 'end': start + Fraction(r['chord_duration'])}
            if r['type'] == 'Note':
                notes.append((Fraction(r['note_global_offset']), Fraction(r['note_duration']),
                              int(r['note_midi']) - 12))   # written -> sounding
        if not notes or not chords:
            continue
        starts = sorted(chords)
        total = int(max(n[0] + n[1] for n in notes)) + 1
        onsets = defaultdict(list)
        for o, d, p in notes:
            onsets[int(o)].append((o - int(o), p))

        def chord_at(b):
            cur = None
            for s in starts:
                if s <= b:
                    cur = s
                else:
                    break
            return cur

        beats = []
        for b in range(total):
            cs = chord_at(b)
            if cs is None or chords[cs]['end'] <= b:
                beats.append(None)
                continue
            ch = chords[cs]
            nxt_start = ch['end'] if ch['end'] in chords else None
            on = sorted(onsets.get(b, []))
            pitch = next((p for off, p in on if off == 0), None)
            beats.append({
                'pitch': pitch,
                'orn': [(float(off), p) for off, p in on if off != 0],
                'chord': ch, 'change': cs == b,
                'pre': ch['end'] == b + 1 and nxt_start is not None,
                'next': chords[nxt_start] if nxt_start is not None else None,
                'bar_beat': b % 4,
            })
        tunes.append({'title': title, 'player': player, 'beats': beats})
    return tunes
