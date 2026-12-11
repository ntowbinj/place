from flask import request, g
from hashids import Hashids
from . import config
from . import data
from .classes import UserCreate
import time

hashids = Hashids(min_length=16, alphabet='abcdefghijklmnop', salt=config.hashids_key)

# Cookie holding the user id; config.cookie_name overrides it (e.g. when mounted under another
# site that already uses 'u')
COOKIE_NAME = getattr(config, 'cookie_name', 'u')


def get_or_create_user():
    maybe_present = request.cookies.get(COOKIE_NAME)
    decoded = hashids.decode(maybe_present) if maybe_present else ()
    if decoded:
        g.user_id = decoded[0]
        return
    if request.headers.getlist('X-Forwarded-For'):
        addr = request.headers.getlist('X-Forwarded-For')[0]
    else:
        addr = request.remote_addr
    user_create = UserCreate(create_time=int(time.time()), addr=addr)
    g.user_id = data.do_insert('users', user_create)
