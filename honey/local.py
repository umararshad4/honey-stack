"""CLI-only helpers for reading local JSON and addressing an exact session."""
import json
import os
import re
import stat

from honey import paths


def _unique(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError('duplicate JSON field')
        result[key] = value
    return result


def _invalid_constant(_):
    raise ValueError('nonfinite JSON number')


def read_object(path, limit, *, no_links=False, dir_fd=None):
    """Open a regular UTF-8 file, bound the actual read even if it grows during inspection."""
    info = os.stat(path, follow_symlinks=not no_links, dir_fd=dir_fd)
    if not stat.S_ISREG(info.st_mode) or (no_links and linked(info)):
        raise ValueError('expected a regular local JSON file')
    flags = os.O_RDONLY | getattr(os, 'O_BINARY', 0) | getattr(os, 'O_NONBLOCK', 0)
    if no_links:
        flags |= getattr(os, 'O_NOFOLLOW', 0)
    with os.fdopen(os.open(path, flags, dir_fd=dir_fd), 'rb') as stream:
        current = os.fstat(stream.fileno())
        if not stat.S_ISREG(current.st_mode) or (no_links and not os.path.samestat(info, current)):
            raise ValueError('local JSON file changed during open')
        if current.st_size > limit:
            raise ValueError(f'JSON file exceeds {limit} bytes')
        body = stream.read(limit + 1)
    if len(body) > limit:
        raise ValueError(f'JSON file exceeds {limit} bytes')
    try:
        value = json.loads(body.decode('utf-8'), object_pairs_hook=_unique, parse_constant=_invalid_constant)
    except RecursionError as exc:
        raise ValueError('JSON nesting is too deep') from exc
    if not isinstance(value, dict):
        raise ValueError('expected a JSON object')
    return value


def linked(info):
    # Includes Windows junctions, which Python 3.9 does not report as symlinks.
    return stat.S_ISLNK(info.st_mode) or bool(getattr(info, 'st_file_attributes', 0) &
                                              getattr(stat, 'FILE_ATTRIBUTE_REPARSE_POINT', 0))


def session_args(parser):
    parser.add_argument('--agent', choices=('codex', 'claude'), default='codex')
    parser.add_argument('--session', help='session ID (defaults to the selected host environment)')
    parser.add_argument('--json', action='store_true', help='print machine-readable JSON')


def session_id(args):
    if args.session is not None:
        return args.session
    return os.environ.get('CODEX_THREAD_ID' if args.agent == 'codex' else 'CLAUDE_SESSION_ID')


def session_file(agent, sid):
    if not sid or not re.fullmatch(r'[A-Za-z0-9_-]{1,80}', sid):
        raise ValueError('supply a valid --session ID (1–80 letters, digits, underscores or hyphens)')
    for folder in (paths.path('state'), paths.path('state', 'sessions')):
        try:
            info = os.lstat(folder)
        except FileNotFoundError:
            break
        if linked(info) or not stat.S_ISDIR(info.st_mode):
            raise ValueError('unsafe Honey session directory')
    return paths.path('state', 'sessions', paths.session_key(agent, sid) + '.json')


def read_session(file):
    try:
        return read_object(file, 4 * 1024 * 1024, no_links=True)
    except FileNotFoundError:
        return {}


def display_path(path, abbreviate_home=True):
    """Redact filenames independently so a long ordinary path is still recognizable."""
    from honey.rsi import text
    home = os.path.expanduser('~')
    if abbreviate_home and (path == home or path.startswith(home + os.sep)):
        path = '~' + path[len(home):]
    return os.sep.join(text.redact(part, 4096) for part in path.split(os.sep))
