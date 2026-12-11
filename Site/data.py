import json
import os
import sqlite3

from . import config

# SQLite file; config.db_path overrides the default (ear.db next to wsgi.py)
DB_PATH = getattr(config, 'db_path', None) or os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), 'ear.db')

SCHEMA = """
CREATE TABLE IF NOT EXISTS users (
    user_id INTEGER PRIMARY KEY AUTOINCREMENT,
    create_time INTEGER,
    addr TEXT
);
CREATE TABLE IF NOT EXISTS lessons (
    lesson_id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER,
    create_time INTEGER,
    note_duration_millis INTEGER,
    wait_time_millis INTEGER,
    tolerance INTEGER,
    span INTEGER,
    base INTEGER,
    spanning_interval INTEGER,
    max_interval INTEGER,
    hint_prefix INTEGER,
    length INTEGER,
    sequence TEXT,
    mode TEXT NOT NULL DEFAULT 'melody',
    label TEXT,
    voicings TEXT,
    emphasis INTEGER
);
CREATE INDEX IF NOT EXISTS lessons_user ON lessons (user_id, lesson_id);
CREATE TABLE IF NOT EXISTS recordings (
    recording_id INTEGER PRIMARY KEY AUTOINCREMENT,
    lesson_id INTEGER,
    passed INTEGER,
    notes TEXT,
    note_times TEXT
);
CREATE INDEX IF NOT EXISTS recordings_lesson ON recordings (lesson_id);
CREATE TABLE IF NOT EXISTS settings (
    user_id INTEGER,
    mode TEXT,
    factory TEXT,
    set_time REAL,
    after_lesson INTEGER,          -- newest lesson when the dials were set
    PRIMARY KEY (user_id, mode)
);
CREATE TABLE IF NOT EXISTS events (
    user_id INTEGER,
    timestamp REAL,
    event_value_id INTEGER
);
"""


def init_db():
    c = sqlite3.connect(DB_PATH)
    c.executescript(SCHEMA)
    cols = [r[1] for r in c.execute("PRAGMA table_info(lessons)")]
    if 'mode' not in cols:   # databases from before lesson modes
        c.execute("ALTER TABLE lessons ADD COLUMN mode TEXT NOT NULL DEFAULT 'melody'")
        c.commit()
    if 'label' not in cols:   # chord names, from chord mode on
        c.execute("ALTER TABLE lessons ADD COLUMN label TEXT")
        c.commit()
    if 'voicings' not in cols:   # upper notes of each chord, from bass-line mode on
        c.execute("ALTER TABLE lessons ADD COLUMN voicings TEXT")
        c.commit()
    if 'emphasis' not in cols:   # bass-line mode's bottom-note emphasis
        c.execute("ALTER TABLE lessons ADD COLUMN emphasis INTEGER")
        c.commit()
    if 'after_lesson' not in [r[1] for r in c.execute("PRAGMA table_info(settings)")]:
        c.execute("ALTER TABLE settings ADD COLUMN after_lesson INTEGER NOT NULL DEFAULT 0")
        c.commit()
    c.close()


def get_cursor():
    global conn
    conn = sqlite3.connect(DB_PATH, timeout=10)
    conn.row_factory = sqlite3.Row
    return conn.cursor()

def close():
    global conn
    conn.close()



def get_insert(table, fields):
    cols = ', '.join(fields)
    params = ', '.join(['?' for i in range(len(fields))])
    return 'INSERT INTO ' + table + ' (' + cols + ') VALUES (' + params + ')'

def get_select_clause(table_classes):
    col_list = []
    for table, clas in table_classes.items():
        for field in clas._fields:
            col_list.append(table + '.' + field + ' AS ' + get_alias(table, field))
    cols = ', '.join(col_list)
    return 'SELECT ' + cols

def get_alias(table, field):
    return table + '__' + field

def do_select(table_classes, from_where, args):
    sql = get_select_clause(table_classes) + from_where
    cursor = get_cursor();
    cursor.execute(sql, args)
    rows = cursor.fetchall()
    ret = []
    for row in rows:
        row_dict = {}
        for table, clas in table_classes.items():
            asdict = {field: row[get_alias(table, field)] for field in clas._fields}
            row_dict[clas.__name__.lower()] = clas(**asdict)
        ret.append(row_dict)
    close();
    return ret



def do_insert(table, obj):
    sql = get_insert(table, obj._fields)
    values = tuple(obj)
    values = tuple([serialize(v) for v in values])
    cursor = get_cursor();
    cursor.execute(sql, values)
    conn.commit()
    ret = cursor.lastrowid
    close()
    return ret

def commit():
    conn.commit()

def serialize(v):
    if type(v) is list:
        return json.dumps(v)
    return v
