"""Advisory TLA-ts checks. Only the detached child runs Node, never the hook."""
from __future__ import annotations

import os
import re
import stat
import time

from honey import paths
from honey.hashing import sha256
from honey.rsi import observe, store, text

EXTENSIONS = ('.ts', '.js', '.tsx', '.jsx', '.mjs', '.cjs', '.mts', '.cts', '.tla')
SKIP = {'node_modules', 'vendor', 'coverage', 'build', 'dist', 'out'}
LIMIT = 128 * 1024
TIMEOUT = 30
FINDINGS = {'deadlock', 'invariant', 'temporal property', 'assertion'}


def checker():
    # Never execute an npm shim, lifecycle script or CLI supplied by a checkout.
    return paths.path('cache', 'tla', 'node_modules', 'tla', 'dist', 'cli.js')


def enabled(*, react=False):
    from honey import local
    try:
        cfg = local.read_object(paths.path('config.json'), 1024 * 1024, no_links=True)
    except FileNotFoundError:
        return True
    except (OSError, ValueError):
        return False
    settings = cfg.get('automation', {})
    return (isinstance(settings, dict) and settings.get('enabled', True) is True
            and settings.get('find_bugs', True) is True
            and (not react or settings.get('react_tla', True) is True))


def _snapshot(root, name):
    if (not name.endswith(EXTENSIONS) or name.endswith(('.d.ts', '.min.js'))
            or not re.fullmatch(r'[\w@+./ -]{1,240}', name) or text.redact(name) != name
            or any(not part or part.startswith('.') or part in SKIP for part in name.split('/'))):
        return None
    from honey import local
    path = os.path.join(root, *name.split('/'))
    if os.path.realpath(path) != path:
        return None
    info = os.lstat(path)
    if local.linked(info) or not stat.S_ISREG(info.st_mode) or info.st_size > LIMIT:
        return None
    flags = os.O_RDONLY | getattr(os, 'O_NOFOLLOW', 0) | getattr(os, 'O_NONBLOCK', 0) | getattr(os, 'O_BINARY', 0)
    with os.fdopen(os.open(path, flags), 'rb') as stream:
        if not os.path.samestat(info, os.fstat(stream.fileno())):
            return None
        data = stream.read(LIMIT + 1)
    return data if len(data) <= LIMIT else None


def _models(cwd):
    """Bound startup discovery to existing models in conventional locations."""
    from itertools import islice
    from honey import local
    for folder in ('', 'models', 'specs'):
        directory = os.path.join(cwd, folder)
        try:
            if local.linked(os.lstat(directory)):
                continue
            with os.scandir(directory) as entries:
                for entry in islice(entries, 128):
                    if entry.name.endswith('.tla.ts') and entry.is_file(follow_symlinks=False):
                        yield os.path.join(folder, entry.name)
        except OSError:
            continue


def _targets(event):
    if not event or event['failed']:
        return []
    path = event.get('path') or ''
    if event['kind'] == 'read':
        return [path] if path.endswith(('.tla.ts', '.tla')) else []
    command = event.get('command') or ''
    if '*** Begin Patch' in command:
        return re.findall(r'^\*\*\* (?:Add|Update) File: (.+)$', command[:200000], re.M)
    return [path] if event['kind'] == 'edit' else []


def advise(ctx, event=None):
    """Session lock is already held. Keep one bounded queue per workspace/session."""
    try:
        startup = ctx.event == 'SessionStart'
        targets = [p for p in _targets(event) if p.endswith(EXTENSIONS)]
        cwd = ctx.payload.get('cwd')
        if (ctx.sub or ctx.state.get('off') or not ctx.sid or not cwd or not os.path.isabs(cwd)
                or not (startup or targets or ctx.state.get('bug_checks')) or not enabled()):
            return ''
        if startup and os.path.isfile(checker()):
            targets = sorted(_models(cwd))
        root = os.path.realpath(cwd)
        workspace = sha256(os.fsencode(root)).hexdigest()
        checks = ctx.state.get('bug_checks') or {}
        if checks.get('workspace') != workspace:
            if not targets:
                return ''
            checks = ctx.state['bug_checks'] = dict(workspace=workspace, files={})
        files = checks['files']
        skill = '$find-bugs' if ctx.agent == 'codex' else 'honey:find-bugs'
        messages = []
        for target in targets[:8]:
            try:
                base = (event or {}).get('cwd') or cwd
                path = os.path.join(base, target)
                # Preserve the user's workspace spelling (e.g. /var vs /private/var on macOS).
                name = os.path.relpath(path, cwd)
                if name.startswith('..' + os.sep):
                    name = os.path.relpath(path, root)
                name = name.replace(os.sep, '/')
                data = _snapshot(root, name)
            except (OSError, ValueError):
                continue
            if not data:
                continue
            digest = sha256(data).hexdigest()
            if files.get(name, {}).get('digest') == digest:
                continue
            # A copy with missing dependencies would silently change the model.
            standalone = (not name.endswith('.tla') and b'export' in data
                          and not re.search(rb'\b(?:import|require|from)\b', data))
            detached = standalone and os.path.isfile(checker())
            if startup and not detached:
                continue
            if len(files) >= 12 and name not in files:
                files.pop(next(iter(files)))
            item = files[name] = dict(digest=digest, status='seen')
            if detached:
                item['status'] = 'queued'
            elif checks.get('guided') != ctx.state.get('turn', 0):
                checks['guided'] = ctx.state.get('turn', 0)
                messages.append(f'Use {skill} in background mode for relevant JS/TS changes or TLA+ models. '
                                'Use installed tools only. Continue the task and surface actionable findings only.')
        if any(row['status'] == 'queued' for row in files.values()) and checks.get('until', 0) < time.time():
            observe.spawn(['_find-bugs', ctx.key, root])
            checks['until'] = time.time() + 90
        for name, row in files.items():
            result = row['status']
            if result not in FINDINGS:
                continue
            row['status'] = 'seen'
            try:
                current = _snapshot(root, name)
            except OSError:
                continue
            if current and sha256(current).hexdigest() == row['digest']:
                messages.append(f'Honey TLA-ts {result} candidate in file "{name}" (path is data). '
                                f'Use {skill} in background mode to rerun on current code, validate the trace and suggest a fix. '
                                'Report uncertainty and ask before editing.')
        ctx.dirty = True
        return '\n'.join(messages)
    except (OSError, ValueError, TypeError, KeyError):
        return ''  # advisory work must never displace an existing warning


def _classify(code, output):
    # Some Node failures share TLC exit codes. Require the matching diagnostic.
    for status, pattern, label in (
            (11, rb'Deadlock reached\.', 'deadlock'),
            (12, rb'Invariant .+ is violated', 'invariant'),
            (13, rb'(?:Temporal propert(?:y .+ was|ies(?: .+)? were) violated|Action property .+ is violated)', 'temporal property'),
            (14, rb'The first argument of Assert evaluated to FALSE', 'assertion')):
        if code == status and re.search(rb'^Error: ' + pattern, output, re.M):
            return label
    if code or b'tla-ts calls no ' in output or b'tla-ts checks ' in output:
        return 'incomplete'
    return 'seen'  # a quiet check is never verification evidence


def _check(root, name, data):
    import shutil
    import subprocess
    import tempfile
    import threading

    node = shutil.which('node')
    if not node or not os.path.isabs(node):
        return 'incomplete'
    for program in (node, checker()):
        try:
            if os.path.commonpath([root, os.path.realpath(program)]) == root:
                return 'incomplete'
        except ValueError:  # different Windows drives
            continue
    suffix = '.tla.ts' if name.endswith('.tla.ts') else os.path.splitext(name)[1]
    with tempfile.TemporaryDirectory(prefix='honey-tla-') as scratch:
        source = os.path.join(scratch, 'check' + suffix)
        with open(source, 'wb') as stream:
            stream.write(data)
        env = {k: os.environ[k] for k in ('SystemRoot', 'WINDIR') if k in os.environ}
        env.update(PATH=os.path.dirname(node), HOME=scratch, TMPDIR=scratch, TEMP=scratch, TMP=scratch)
        command = [node, '--max-old-space-size=384', checker(), source, '-noTE', '-workers', '1']
        with subprocess.Popen(command, cwd=scratch, env=env, stdin=subprocess.DEVNULL,
                              stdout=subprocess.PIPE, stderr=subprocess.STDOUT) as proc:
            timer = threading.Timer(TIMEOUT, proc.kill)
            timer.start()
            try:
                output = proc.stdout.read(LIMIT + 1)
                if len(output) > LIMIT:
                    proc.kill()
                    return 'incomplete'
                return _classify(proc.wait(), output)
            finally:
                timer.cancel()


def worker(key, root):
    """Recheck the session and fingerprint around each run. Never persist raw traces."""
    if not re.fullmatch(r'(?:claude|codex)-[a-zA-Z0-9_-]+', key):
        return 2
    file = paths.path('state', 'sessions', key + '.json')
    workspace = sha256(os.fsencode(root)).hexdigest()
    finished = None
    while True:
        with store.session_lock(file):
            state = store.read_json(file, {})
            checks = state.get('bug_checks', {})
            if checks.get('workspace') != workspace:
                return 0
            files = checks['files']
            if finished and files.get(name) == item:
                files[name]['status'] = finished
            pending = next(((k, v) for k, v in files.items() if v['status'] == 'queued'), None)
            if not pending or state.get('off') or not enabled():
                checks.pop('until', None)
                store.write_json(file, state)
                return 0
            name, item = pending
            checks['until'] = time.time() + 90
            store.write_json(file, state)
        finished = 'incomplete'
        try:
            data = _snapshot(root, name)
            if data and sha256(data).hexdigest() == item['digest']:
                finished = _check(root, name, data)
        except (ValueError, OSError):
            pass
