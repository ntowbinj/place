# build_standards.py
# Builds Site/data/standards.json, the chord charts the "changes" mode cuts excerpts from, from
# the iReal Pro playlists in ChoCo (https://github.com/smashub/choco, partitions/ireal-pro).
# Only swing and ballad tunes in 4/4. Get the partition with a sparse checkout:
#
#   git clone --depth 1 --filter=blob:none --sparse https://github.com/smashub/choco.git
#   (cd choco && git sparse-checkout set partitions/ireal-pro)
#   python3 tools/build_standards.py choco/partitions/ireal-pro/choco/playlists
#
# Each chord is stored as [beat, beats, symbol, root, bass, family, tones, scale]:
#   beat    0-3 within the bar; beats: how long it lasts
#   symbol  the chart's spelling, made readable ("Bb^7" -> "Bbmaj7", "Ah7" -> "Am7b5")
#   root, bass  pitch classes (bass is null unless it's a slash chord)
#   family  maj | m7 | m | 7 | sus | m7b5 | dim | aug  (what a listener is asked to name)
#   tones   intervals above the root for voicing: [third, seventh, fifth, ninth, thirteenth]
#   scale   the chord-scale the walking bass draws passing notes from (intervals, sorted)
# A bar is a list of chords; a bar with no chord ("N.C.") is null.
import csv
import json
import os
import re
import sys

PCS = {'C': 0, 'D': 2, 'E': 4, 'F': 5, 'G': 7, 'A': 9, 'B': 11}
SYMBOL = re.compile(r'^([A-G])([b#]?)([^/]*)(?:/([A-G])([b#]?))?$')
STYLE_TEMPO = {'Ballad': 70, 'Slow Swing': 100, 'Medium Swing': 140, 'Medium Up Swing': 180,
               'Up Tempo Swing': 230}   # for charts with no tempo
OUT = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), 'Site', 'data', 'standards.json')


def pc(letter, acc):
    return (PCS[letter] + {'b': -1, '#': 1, '': 0}[acc]) % 12


def readable(q):
    """iReal quality -> lead-sheet spelling."""
    q = q.replace('7at', '7alt').replace('^', 'maj').replace('h7', 'm7b5').replace('h', 'm7b5')
    q = q.replace('-', 'm').replace('o', 'dim')
    return q


def family(q):
    if 'sus' in q:
        return 'sus'
    if q.startswith('h'):
        return 'm7b5'
    if q.startswith('o'):
        return 'dim'
    if q.startswith('+'):
        return 'aug'
    if q.startswith('-'):
        rest = q[1:]
        return 'm7' if re.match(r'^(7|9|11|13)', rest) else 'm'   # -6, -^7, -69, bare - are tonic minor
    if q.startswith('^') or q in ('', '6', '69', 'add9') or q.startswith('6'):
        return 'maj'
    if re.match(r'^(7|9|11|13)', q):
        return '7'
    return None


def tones(fam, q):
    """[third, seventh, fifth, ninth, thirteenth] above the root, mod 12."""
    third, seventh, fifth, ninth, thirteenth = 4, 10, 7, 2, 9
    if fam == 'maj':
        seventh = 11 if '^' in q else 9   # 6 and triads voice the 6th
        if '#11' in q:
            fifth = 6
        if '#5' in q:
            fifth = 8
    elif fam == 'm7':
        third, seventh = 3, 10
        thirteenth = 5                      # use the 11th
    elif fam == 'm':
        third = 3
        seventh = 11 if '^' in q else 9
    elif fam == '7':
        if 'b9' in q:
            ninth = 1
        if '#9' in q:
            ninth = 3
        if 'b13' in q or '#5' in q:
            thirteenth = 8
        if '#5' in q:
            fifth = 8
        if 'b5' in q or '#11' in q:
            fifth = 6
        if 'alt' in q or '7at' in q:
            ninth, fifth, thirteenth = 3, 8, 1   # #9, #5, b9
    elif fam == 'sus':
        third = 5
        if 'b9' in q:
            ninth = 1
    elif fam == 'm7b5':
        third, seventh, fifth, ninth, thirteenth = 3, 10, 6, 5, 8   # voices the 11th, b13
    elif fam == 'dim':
        third, seventh, fifth, ninth, thirteenth = 3, 9, 6, 2, 11
    elif fam == 'aug':
        fifth = 8
        thirteenth = 8
    return [third, seventh, fifth, ninth, thirteenth]


def scale(fam, t):
    third, seventh, fifth, ninth, thirteenth = t
    if fam == 'dim':
        return [0, 2, 3, 5, 6, 8, 9, 11]
    fourth = 5
    if fam in ('maj', '7') and fifth == 6:
        fourth, fifth = 6, 7   # lydian / lydian dominant: #11 plus a natural 5th
    sixth = thirteenth if fam != 'm7' else 9
    if fam == 'm7b5':
        sixth = 8
        ninth = 1
    if fam == '7' and ninth in (1, 3):
        sixth = 8 if thirteenth == 8 else 9
    return sorted({0, ninth, third, fourth, fifth, sixth, seventh})


def parse(sym):
    m = SYMBOL.match(sym)
    if not m:
        return None
    root = pc(m.group(1), m.group(2))
    q = m.group(3)
    fam = family(q)
    if fam is None:
        return None
    bass = pc(m.group(4), m.group(5)) if m.group(4) else None
    t = tones(fam, q)
    name = m.group(1) + m.group(2) + readable(q) + ('/' + m.group(4) + m.group(5) if m.group(4) else '')
    return name, root, bass, fam, t, scale(fam, t)


def main(playlists):
    meta = list(csv.DictReader(open(os.path.join(playlists, 'meta.csv'), encoding='utf-8')))
    tunes, skipped = [], {}
    for m in meta:
        if not ('Swing' in m['genre'] or m['genre'] == 'Ballad') or m['time_signature'] != '(4, 4)':
            continue
        with open(os.path.join(playlists, 'jams', m['id'] + '.jams'), encoding='utf-8') as f:
            d = json.load(f)
        ann = {a['namespace']: a['data'] for a in d['annotations']}
        key = (ann.get('key_mode') or [{}])[0].get('value') or ''
        km = re.match(r'^([A-G])([b#]?)(-?)$', key)
        if not km:
            continue
        bars = {}
        for c in ann.get('chord_ireal', []):
            bar, beat = int(c['time']), round((c['time'] % 1) * 10)
            sym = str(c['value'])
            p = None if sym == 'N' else parse(sym)
            if sym != 'N' and p is None:
                skipped[sym] = skipped.get(sym, 0) + 1
            bars.setdefault(bar, []).append(None if p is None else [beat, int(c['duration'])] + list(p))
        if not bars:
            continue
        out = []
        for b in range(min(bars), max(bars) + 1):
            chords = bars.get(b, [])
            out.append(None if not chords or any(c is None for c in chords) else chords)
        tunes.append({
            'title': m['title'], 'composer': m['artists'], 'style': m['genre'],
            'tempo': int(m['tempo'] or 0) or STYLE_TEMPO.get(m['genre'], 140),
            'key': [pc(km.group(1), km.group(2)), 'minor' if km.group(3) else 'major'],
            'bars': out,
        })
    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    with open(OUT, 'w', encoding='utf-8') as f:
        json.dump(tunes, f, ensure_ascii=False, separators=(',', ':'))
    print(f"{len(tunes)} tunes, {sum(len(t['bars']) for t in tunes)} bars -> {OUT} "
          f"({os.path.getsize(OUT) / 1e6:.1f} MB); unparsed symbols: "
          f"{sorted(skipped.items(), key=lambda kv: -kv[1])[:15]}")


if __name__ == '__main__':
    main(sys.argv[1])
