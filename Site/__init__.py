import json
import logging
import os
import datetime
import time
from flask import Flask, render_template, jsonify, request, g, make_response, session, send_file
from collections import namedtuple
from . import config
from . import alg
from . import standards
from .data import do_insert, get_cursor, close, commit, init_db
from .events import event_value_ids
from .classes import Recording
from .usercookie import get_or_create_user, hashids, COOKIE_NAME

app = Flask(__name__)
init_db()
app.secret_key = config.secret_key
if app.debug:
    app.logger.addHandler(logging.StreamHandler())
else:
    gunicorn_error_logger = logging.getLogger('gunicorn.error')
    app.logger.handlers.extend(gunicorn_error_logger.handlers)
app.logger.setLevel(logging.INFO)



@app.before_request
def ensure_user():
    get_or_create_user()

@app.after_request
def set_user_cookie(resp):
    expire_date = datetime.datetime.now() + datetime.timedelta(days=200)
    user_id = g.user_id
    resp.set_cookie(COOKIE_NAME, hashids.encode(user_id), expires=expire_date,
                    path=request.script_root or '/', samesite='Lax')
    return resp

@app.route("/")
def hello():
    return render_template('template.html', is_mobile=is_mobile())

def make_safe(lesson):
    return dict(
        lessonKey=hashids.encode(lesson.lesson_id),
        restMillis=lesson.note_duration_millis/3,
        noteDurationMillis=lesson.note_duration_millis,
        sequence=lesson.sequence,
        hintPrefix=lesson.hint_prefix,
        base=lesson.base,
        span=lesson.span,
        waitTimeMillis=lesson.wait_time_millis,
        tolerance=lesson.tolerance,
        mode=lesson.mode,
        label=lesson.label,
        voicings=lesson.voicings,
        emphasis=lesson.emphasis
    )

def from_safe_buffer(recording_buffer):
    res = []
    for k, v in recording_buffer.items():
        res.append(from_safe(k, v))
    return res

def from_safe(lesson_key, safe_recording):
    return Recording(
        lesson_id=hashids.decode(lesson_key)[0],
        passed=safe_recording['passed'],
        notes=safe_recording['notes'],
        note_times=safe_recording['noteTimes']
    )

@app.route("/exc123")
def exc123():
    raise Exception('dogs')


@app.route("/lessons")
def lessons():
    user_id = g.user_id
    lesson_result = alg.get_lessons_for_user(user_id, request_mode())
    lessons = [make_safe(l) for l in lesson_result['lessons']]
    ret = dict(lessonList=lessons, level=lesson_result['level'], dials=lesson_result.get('dials'))
    return jsonify(ret)


@app.route("/dials", methods=['POST'])
def dials():
    """The player sets a mode's difficulty dials (bass-line mode); the next lessons use them."""
    mode = request.form.get('mode', '')
    if mode != alg.BASSLINE:
        return jsonify(error='no dials for this mode'), 400
    try:
        values = json.loads(request.form.get('values', '{}'))
        values = {k: float(v) for k, v in values.items() if k in alg.DIALS}
    except (ValueError, TypeError, AttributeError):
        return jsonify(error='bad dial values'), 400
    return jsonify(dials=alg.set_dials(g.user_id, mode, values))


@app.route("/dials")
def get_dials():
    mode = request_mode()
    if mode != alg.BASSLINE:
        return jsonify(error='no dials for this mode'), 400
    return jsonify(dials=alg.bass_dials(alg.current_factory(g.user_id, mode)))


@app.route("/recording", methods=['POST'])
def recording():
    recordings = hack_json()
    for rec in recordings:
        do_insert('recordings', rec)
    return 'OK';

@app.route("/event/<ev>", methods=['POST'])
def post_event(ev):
    event(g.user_id, ev)
    return 'OK'

@app.route("/progress")
def progress():
    return render_template('progress.html')


@app.route("/excerpt")
def excerpt():
    """A random 2- or 4-bar excerpt of a standard, for the band (static/js/band/)."""
    bars = request.args.get('bars', 4, type=int)
    ex = standards.random_excerpt(bars if bars in (1, 2, 4, 8) else 4)
    if ex is None:
        return jsonify(error='no standards data (run tools/build_standards.py)'), 503
    return jsonify(ex)


@app.route("/root-pair")
def root_pair():
    """Two consecutive chords from a standard, root motion drawn evenly (static/js/roots.js)."""
    p = standards.random_pair()
    if p is None:
        return jsonify(error='no standards data (run tools/build_standards.py)'), 503
    return jsonify(p)


@app.route("/roots")
def roots():
    """Root-motion ear training: two chords over held bass roots; name the interval."""
    return render_template('roots.html')


@app.route("/pitch")
def pitch():
    """Test page for the microphone pitch detection (static/js/mic.js) with its internals shown."""
    return render_template('pitch.html')


@app.route("/bass-model")
def bass_model():
    """The learned walking-bass model (tools/train_bass_model.py), for static/js/band/arranger.js."""
    path = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'data', 'bass_model.json')
    if not os.path.exists(path):
        return jsonify(error='no bass model (run tools/train_bass_model.py)'), 404
    return send_file(path, mimetype='application/json', max_age=3600)


@app.route("/band")
def band():
    """Test page for the generated band: plays random excerpts with their changes shown."""
    return render_template('band.html')

@app.route("/get-progress")
def get_progress():
    return jsonify(alg.get_smoothed_levels(g.user_id, request_mode()))


def event(user_id, event_name):
    sql = "INSERT INTO events (user_id, timestamp, event_value_id) VALUES (?, ?, ?)"
    cursor = get_cursor();
    cursor.execute(sql, (user_id, time.time(), event_value_ids[event_name]))
    commit()
    close()

def hack_json():
    return from_safe_buffer(json.loads(request.form['json']))

def request_mode():
    mode = request.args.get('mode', alg.MELODY)
    return mode if mode in alg.MODES else alg.MELODY

def is_mobile():
    # Werkzeug no longer parses the platform out of the user agent; look at the raw string
    ua = (request.user_agent.string or '').lower()
    if not ua:
        return True
    return any((s in ua for s in ['iphone', 'ipad', 'android']))
