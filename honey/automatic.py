"""Bounded lifecycle use of local workflow features. Never grants permission."""
import contextlib
import json
import os
import re
import stat
import time

from honey import checkpoints, filelock, local, paths, recall, scope, tasks
from honey.hashing import sha256
from honey.rsi import store, text

MAX_SCOPES = 8
MAX_BYTES = 4 * 1024 * 1024
BOUNDARIES = {'Stop', 'PreCompact', 'PostCompact', 'Interrupt', 'SessionEnd'}
CONTINUE = re.compile(r'^\s*(?:please\s+)?(?:continue|resume|carry on|pick up where we left off|'
                      r'(?:continue|resume) (?:the |our )?(?:previous task|work|task))\s*[.!?]?\s*$', re.I)
ENTRY_FIELDS = {'agent', 'session_id', 'task_id', 'scope', 'updated_at', 'event', 'event_count', 'unfinished'}


def _state(ctx):
    value = ctx.state.get('automation')
    if not isinstance(value, dict):
        value = {}
        ctx.state['automation'] = value
    if not isinstance(value.get('errors'), dict):
        value['errors'] = {}
    return value


def enabled(state):
    if state.get('off') or os.environ.get('HONEY_DISABLE') == '1' or os.environ.get('RSI_CHILD') == '1':
        return False
    try:
        config = local.read_object(paths.path('config.json'), 1024 * 1024, no_links=True)
    except FileNotFoundError:
        return True
    settings = config.get('automation', {})
    if not isinstance(settings, dict) or type(settings.get('enabled', True)) is not bool:
        raise ValueError('invalid automation settings')
    return settings.get('enabled', True)


def _attempt(ctx, operation, *args):
    try:
        if not enabled(ctx.state) or ctx.sub:
            return ''
        result = operation(ctx, *args)
        _state(ctx).setdefault('errors', {}).pop(operation.__name__, None)
        ctx.dirty = True
        return result or ''
    except (OSError, ValueError, RecursionError) as exc:
        note = text.redact(str(exc), 200)
        _state(ctx).setdefault('errors', {})[operation.__name__] = note
        ctx.dirty = True
        return 'Honey automatic workflow could not complete ' + operation.__name__.strip('_') + ': ' + note


def _capture(ctx, prompt):
    task = ctx.state.get('task')
    if not isinstance(task, dict):
        return ''
    values = tasks.constraints(task.get('constraints', []))
    seen = {value.casefold() for value in values}
    for value in recall.directives(prompt):
        if value.casefold() not in seen:
            if len(values) == 12:
                raise ValueError('at most 12 task constraints; consolidate the requirements without dropping any')
            values.append(value)
            seen.add(value.casefold())
    task['constraints'] = values
    ctx.dirty = True
    info = _state(ctx)
    lines = []
    if info.get('announced_task') != task.get('id'):
        lines.append(_task_status(task, ctx.state))
        info['announced_task'] = task.get('id')
    try:
        comparisons = _cached_comparisons(info.get('comparisons', []))
    except ValueError as exc:
        comparisons = []
        info['comparisons'] = []
        info['errors']['cached_reports'] = str(exc)
    generation = json.dumps([comparisons, info.get('reports_limited', False)], sort_keys=True)
    if generation != info.get('announced_reports'):
        if info.get('reports_limited'):
            lines.append('Automatic report discovery was incomplete; no winner was selected.')
        else:
            for result in comparisons[:4]:
                winner = ascii(result['winner']) if result['winner'] is not None else 'none (tie or incomplete checks)'
                lines.append(f"Saved report comparison for {ascii(result['task'])}: {result['reports']} reports; winner {winner}.")
            if comparisons:
                lines.append('Reports declare outcomes; these comparisons do not prove execution or a mode effect.')
        info['announced_reports'] = generation
    if info['errors']:
        lines.append('Automatic workflow diagnostics: ' + '; '.join(text.redact(str(v), 160) for v in info['errors'].values()))
    return '\n'.join(lines)


def on_prompt(ctx, prompt):
    return _attempt(ctx, _capture, prompt)


def _cached_comparisons(values):
    if not isinstance(values, list) or len(values) > 10:
        raise ValueError('invalid cached report comparisons; they will be recomputed at Stop')
    fields = {'task', 'reports', 'winner', 'ties', 'limitations'}
    for row in values:
        if (not isinstance(row, dict) or set(row) != fields or not isinstance(row['task'], str) or
                len(row['task']) > 320 or type(row['reports']) is not int or not 2 <= row['reports'] <= 20 or
                row['winner'] is not None and (not isinstance(row['winner'], str) or len(row['winner']) > 160) or
                not isinstance(row['ties'], list) or len(row['ties']) > 20 or
                not all(isinstance(tie, list) and len(tie) <= 20 and all(isinstance(name, str) and len(name) <= 160 for name in tie)
                        for tie in row['ties']) or not isinstance(row['limitations'], list) or
                len(row['limitations']) > 4 or not all(isinstance(value, str) and len(value) <= 300 for value in row['limitations'])):
            raise ValueError('invalid cached report comparison; it will be recomputed at Stop')
    return values


def _workspace(cwd):
    if not isinstance(cwd, str) or not os.path.isabs(cwd) or not os.path.isdir(cwd):
        raise ValueError('automatic recovery requires an existing absolute workspace')
    canonical = checkpoints._canonical(cwd)
    return canonical, sha256(os.fsencode(canonical)).hexdigest()


def _filename(path, fd, name):
    return name if fd is not None else os.path.join(path, name)


@contextlib.contextmanager
def _storage(key, create):
    with checkpoints._directory(key, create, bucket='workflows') as (path, directory_fd):
        lock = _filename(path, directory_fd, 'workflow.lock')
        try:
            prior = os.stat(lock, dir_fd=directory_fd, follow_symlinks=False)
        except FileNotFoundError:
            prior = None
        if prior and (local.linked(prior) or not stat.S_ISREG(prior.st_mode)):
            raise ValueError('unsafe automatic workflow lock')
        flags = os.O_RDWR | getattr(os, 'O_NOFOLLOW', 0)
        try:
            fd = os.open(lock, flags | os.O_CREAT | os.O_EXCL, 0o600, dir_fd=directory_fd)
        except FileExistsError:
            fd = os.open(lock, flags, dir_fd=directory_fd)
        try:
            current = os.fstat(fd)
            if not stat.S_ISREG(current.st_mode) or (prior and not os.path.samestat(prior, current)):
                raise ValueError('automatic workflow lock changed during open')
            deadline = time.monotonic() + 0.5
            while not filelock.try_lock(fd):
                if time.monotonic() >= deadline:
                    raise BlockingIOError('workspace is busy; the next lifecycle event will retry')
                time.sleep(0.01)
            try:
                yield _filename(path, directory_fd, 'recovery.json'), directory_fd
            finally:
                filelock.unlock(fd)
        finally:
            os.close(fd)


def _read(file, fd, key):
    try:
        record = local.read_object(file, MAX_BYTES, no_links=True, dir_fd=fd)
    except FileNotFoundError:
        return []
    if (set(record) != {'schema_version', 'workspace', 'scopes'} or
            type(record['schema_version']) is not int or record['schema_version'] != 1 or
            record['workspace'] != key or not isinstance(record['scopes'], list) or
            len(record['scopes']) > MAX_SCOPES):
        raise ValueError('invalid automatic recovery record')
    return _validate_rows(record['scopes'])


def _validate_rows(rows):
    owners = set()
    for row in rows:
        if (not isinstance(row, dict) or set(row) != ENTRY_FIELDS or row['agent'] not in ('claude', 'codex') or
                not isinstance(row['session_id'], str) or not re.fullmatch(r'[A-Za-z0-9_-]{1,80}', row['session_id']) or
                not isinstance(row['task_id'], str) or not re.fullmatch(r'[A-Za-z0-9_-]{1,100}', row['task_id']) or
                type(row['updated_at']) not in (float, int) or not 0 <= row['updated_at'] <= 10 ** 12 or
                type(row['event_count']) is not int or not 0 <= row['event_count'] <= 10 ** 9 or
                row['event'] not in tuple(BOUNDARIES) + ('UserPromptSubmit',) or type(row['unfinished']) is not bool):
            raise ValueError('invalid automatic recovery scope metadata')
        row['scope'] = scope.validate(row['scope'])
        owner = row['agent'], row['session_id']
        if owner in owners:
            raise ValueError('duplicate automatic recovery session')
        owners.add(owner)
    return rows


def _write(file, fd, key, rows):
    _validate_rows(rows)
    rows = sorted(rows, key=lambda row: (row['updated_at'], row['task_id']))[-MAX_SCOPES:]
    store.write_json(file, {'schema_version': 1, 'workspace': key, 'scopes': rows}, dir_fd=fd)


def _contract(task, cwd):
    contract = scope.from_task(task)
    contract['targets'] = [checkpoints._unpack_target(checkpoints._portable_target(t, task['cwd']), cwd)
                           for t in contract['targets']]
    return contract


def _entry(ctx, task, cwd):
    return {'agent': ctx.agent, 'session_id': ctx.sid, 'task_id': task['id'], 'scope': _contract(task, cwd),
            'updated_at': time.time(), 'event': ctx.event,
            'event_count': ctx.state.get('health', {}).get('received_events', 0),
            'unfinished': bool(tasks.missing(ctx.state))}


def _save(ctx):
    task = ctx.state.get('task')
    if not isinstance(task, dict) or task.get('mode') not in ('execute', 'inspect'):
        return ''
    cwd, key = _workspace(task.get('cwd'))
    local.session_file(ctx.agent, ctx.sid)
    row = _entry(ctx, task, cwd)
    with _storage(key, True) as (file, fd):
        rows = _read(file, fd, key)
        rows = [old for old in rows if (old['agent'], old['session_id']) != (ctx.agent, ctx.sid)]
        info = _state(ctx)
        rows = [old for old in rows if not (old['agent'] == ctx.agent and old['session_id'] == info.get('source_session')
                                             and old['task_id'] == info.get('source_task'))]
        _write(file, fd, key, rows + [row])
    _state(ctx).update(saved_task=task['id'], saved_at=row['updated_at'], workspace=local.display_path(cwd),
                       handoff=scope.markdown(scope.handoff(ctx.state)))
    return ''


def save(ctx):
    return _attempt(ctx, _save)


def _recover(ctx, prompt):
    if ctx.state.get('task') is not None or not CONTINUE.fullmatch(prompt):
        return ''
    cwd, key = _workspace(ctx.payload.get('cwd'))
    local.session_file(ctx.agent, ctx.sid)
    try:
        with _storage(key, False) as (file, fd):
            rows = _read(file, fd, key)
            candidates = [row for row in rows if row['agent'] == ctx.agent and row['session_id'] != ctx.sid
                          and row['unfinished'] and row['scope']['mode'] == 'execute' and row['event'] in BOUNDARIES]
            if len(candidates) != 1:
                _state(ctx)['recovery'] = 'ambiguous' if candidates else 'none'
                return ('Multiple unfinished tasks match this workspace; no scope was restored. '
                        'Resolve which task the user means before resuming.') if candidates else ''
            old = candidates[0]
            if not _source_available(old, cwd):
                _state(ctx)['recovery'] = 'unavailable'
                return 'Saved work has newer or active scope; no older task was restored. Follow the current user intent.'
            contract = old['scope']
            restored = {'turn': ctx.state.get('turn', 0)}
            task = tasks.create(restored, contract['request'], contract['mode'], contract['operation'], cwd,
                                contract['targets'], contract['checks'], read_only=contract['read_only'],
                                task_constraints=contract['constraints'])
            ctx.state['task'] = task
    except FileNotFoundError:
        _state(ctx)['recovery'] = 'none'
        return ''
    _state(ctx).update(recovery='resumed', source_session=old['session_id'], source_task=old['task_id'], resumed_task=task['id'])
    return ('Recovered unfinished task scope automatically. Rerun all required checks; saved scope grants no '
            'permissions and no old proof was restored.\n' + recall.block(ctx.state))


def recover(ctx, prompt):
    prior = ctx.state.get('task')
    message = _attempt(ctx, _recover, prompt)
    return ctx.state.get('task') is not prior, message


def _source_available(row, cwd):
    """An old boundary save cannot supersede newer, active or read-only source scope."""
    source = local.read_session(local.session_file(row['agent'], row['session_id']))
    if not source:  # session files can expire; the validated durable scope remains usable
        return True
    if source.get('off'):
        return False
    task = source.get('task')
    if (not isinstance(task, dict) or task.get('id') != row['task_id'] or
            _workspace(task.get('cwd'))[0] != cwd or _contract(task, cwd) != row['scope'] or
            not tasks.missing(source)):
        return False
    observed = source.get('health')
    if not isinstance(observed, dict) or type(observed.get('received_events')) is not int:
        return False
    return observed['received_events'] <= row['event_count'] or observed.get('last_event') in BOUNDARIES


def _compact(ctx):
    return recall.block(ctx.state)


def compact(ctx):
    return _attempt(ctx, _compact)


def _task_status(task, state):
    pending = tasks.missing(state)
    request = text.redact(task.get('request') or 'Unnamed task', 160)
    return 'Task scope (' + str(task.get('mode')) + '): ' + ascii(request) + '. Missing checks: ' + (', '.join(pending) if pending else 'none observed') + '.'


def _pending_recovery_hint(ctx):
    """Read-only hint at SessionStart when exactly one unfinished workspace task can be resumed."""
    if ctx.state.get('task') is not None:
        return ''
    cwd = ctx.payload.get('cwd')
    if not isinstance(cwd, str) or not os.path.isabs(cwd) or not os.path.isdir(cwd):
        return ''
    try:
        canonical, key = _workspace(cwd)
        local.session_file(ctx.agent, ctx.sid)
        with _storage(key, False) as (file, fd):
            rows = _read(file, fd, key)
            candidates = [row for row in rows if row['agent'] == ctx.agent and row['session_id'] != ctx.sid
                          and row['unfinished'] and row['scope']['mode'] == 'execute' and row['event'] in BOUNDARIES
                          and _source_available(row, canonical)]
    except (FileNotFoundError, OSError, ValueError):
        return ''
    if len(candidates) != 1:
        return ''
    scope_row = candidates[0]['scope']
    request = text.redact(scope_row.get('request') or 'Unnamed task', 90)
    checks = ', '.join(scope_row.get('checks') or ['verification'])
    return f"Saved unfinished task: {ascii(request)} (checks: {checks}). Say \"continue\" to resume its scope."


def _start(ctx):
    from honey import status
    result = status.report(ctx.agent, ctx.sid, state=ctx.state)
    observed = result['health']
    info = _state(ctx)
    info['enabled'] = True
    lines = [f"Automatic workflow on · hooks {observed['delivery']} · coverage {observed['coverage']['status']}."]
    task = ctx.state.get('task')
    if isinstance(task, dict):
        lines.append(_task_status(task, ctx.state))
    else:
        hint = _pending_recovery_hint(ctx)
        if hint:
            lines.append(hint)
    opaque_unsupported = any(not name.startswith('mcp__')
                             for name in observed['coverage'].get('unsupported_tools') or [])
    if result['session_state'] == 'invalid' or (observed['coverage']['status'] == 'partial' and opaque_unsupported):
        lines.append('Inspect Honey diagnostics before relying on automatic scope or checks.')
    return '\n'.join(lines)


def start(ctx):
    return _attempt(ctx, _start)


def _report_directories(cwd):
    """Only conventional report locations, one level below evals; never follow links."""
    names = ['reports', os.path.join('evals', 'reports'), os.path.join('.honey', 'experiments')]
    limited = False
    evals = os.path.join(cwd, 'evals')
    if os.path.lexists(evals):
        info = os.lstat(evals)
        if local.linked(info):
            limited = True
        elif stat.S_ISDIR(info.st_mode):
            with os.scandir(evals) as entries:
                for number, entry in enumerate(entries):
                    if number >= 32:
                        limited = True
                        break
                    if entry.is_symlink():
                        limited = True
                    elif entry.name != 'reports' and entry.is_dir(follow_symlinks=False):
                        names.append(os.path.join('evals', entry.name, 'reports'))
    directories = []
    for name in names:
        directory = cwd
        for part in name.split(os.sep):
            directory = os.path.join(directory, part)
            try:
                info = os.lstat(directory)
            except FileNotFoundError:
                break
            if local.linked(info) or not stat.S_ISDIR(info.st_mode):
                limited = True
                break
        else:
            directories.append(directory)
    return directories, limited


def _compare(ctx):
    from honey import experiment
    info = _state(ctx)
    info.update(comparisons=[], reports_limited=False)
    task = ctx.state.get('task')
    cwd, _ = _workspace(task.get('cwd') if isinstance(task, dict) else ctx.payload.get('cwd'))
    directories, limited = _report_directories(cwd)
    if not directories and not limited:
        return ''
    files = []
    for directory in directories:
        with os.scandir(directory) as entries:
            for number, entry in enumerate(entries):
                if number >= 100:
                    limited = True
                    break
                if not entry.name.endswith('.json'):
                    continue
                if not entry.is_file(follow_symlinks=False):
                    limited = True
                    continue
                files.append(entry.path)
                if len(files) > 20:
                    limited = True
                    break
        if limited:
            break
    groups = {}
    if not limited:
        for file in files:
            data = local.read_object(file, experiment.MAX_BYTES, no_links=True)
            if not {'schema_version', 'checks', 'model', 'task', 'baseline'} <= set(data):
                continue
            condition, _ = experiment.validate(data)
            key = condition[:3] + (tuple(sorted(condition[3])),)
            groups.setdefault(key, []).append((file, data))
        results = []
        for group in groups.values():
            if len(group) < 2:
                continue
            result = experiment.compare_data(group)
            results.append({'task': text.redact(result['task'], 160), 'reports': len(group),
                            'winner': text.redact(result['winner'], 80) if result['winner'] is not None else None,
                            'ties': [[text.redact(name, 80) for name in tie] for tie in result['ties']],
                            'limitations': result['limitations']})
        info['comparisons'] = results
        info['errors'].pop('cached_reports', None)
    info['reports_limited'] = limited
    return ''


def compare(ctx):
    return _attempt(ctx, _compare)
