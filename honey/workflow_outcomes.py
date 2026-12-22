"""Private, project-scoped observations. No scheduler, connector or model calls."""
from __future__ import annotations

from collections import Counter
from contextlib import contextmanager
import json
import os
import re
import stat
import time

from honey import filelock, local, paths
from honey.hashing import sha256
from honey.rsi import store

DAY = 86400
RETENTION = 30 * DAY


def _key(*parts):
    return sha256(json.dumps(parts).encode()).hexdigest()


def _identifier(value):
    if not isinstance(value, str) or value.strip().casefold() in ('', 'unknown') or len(value) > 256:
        raise ValueError('expected a short nonempty identifier')
    return value


def _time(value):
    if type(value) is not int or not 0 <= value <= 253402300799:
        raise ValueError('expected integer Unix seconds')
    return value


def _file(project, create=False):
    for folder in (paths.path('state'), paths.path('state', 'workflow-outcomes')):
        if create:
            os.makedirs(folder, mode=0o700, exist_ok=True)
        if os.path.lexists(folder):
            info = os.lstat(folder)
            if local.linked(info) or not stat.S_ISDIR(info.st_mode):
                raise ValueError('unsafe outcomes directory')
    path = os.path.join(folder, _key(_identifier(project)) + '.json')
    if os.path.lexists(path + '.lock'):
        lock = os.lstat(path + '.lock')
        if local.linked(lock) or not stat.S_ISREG(lock.st_mode):
            raise ValueError('unsafe outcomes lock')
    return path


def _valid_metric(row):
    if row.get('outcome') in ('excluded', 'unobserved'):
        return type(row.get('violation', False)) is bool
    counts = row.get('by_field')
    return (row.get('outcome') == 'handoff' and type(row.get('violation')) is bool
            and isinstance(row.get('id'), str) and re.fullmatch('[a-f0-9]{64}', row['id'])
            and isinstance(row.get('missing'), list) and all(isinstance(k, str) and k in _FIELDS for k in row['missing'])
            and isinstance(counts, dict) and counts.keys() <= _FIELDS.keys()
            and all(type(n) is int and n >= 0 for n in [*counts.values(), row.get('repeats'),
                                                       row.get('unknown'), row.get('unsupported'), row.get('uncertain')]))


def _read(path):
    try:
        journal = local.read_object(path, 2 * 1024 * 1024, no_links=True)
    except FileNotFoundError:
        return {'sync': [], 'metrics': []}
    if set(journal) != {'sync', 'metrics'}:
        raise ValueError('invalid outcomes journal')
    cutoff = time.time() - RETENTION
    for name, rows in journal.items():
        if not isinstance(rows, list) or any(not isinstance(r, dict) or type(r.get('at')) is not int for r in rows):
            raise ValueError('invalid outcomes history')
        journal[name] = [r for r in rows if r['at'] >= cutoff]
    if not all(_valid_metric(row) for row in journal['metrics']):
        raise ValueError('invalid workflow metrics')
    return journal


@contextmanager
def _edit(project, name):
    path = _file(project, create=True)
    with filelock.exclusive(path + '.lock'):
        journal = _read(path)
        yield journal[name]
        del journal[name][:-1500]
        store.write_json(path, journal)


def clear(project):
    path = _file(project)
    if os.path.exists(path):
        with filelock.exclusive(path + '.lock'):
            os.unlink(path)


def _coverage(read, data):
    if not isinstance(read, dict):
        return 'unknown'
    status = read.get('status')
    if status != 'ok':
        return status if status in ('failed', 'blocked', 'partial') else 'unknown'
    if any(read.get(field) != data[field] for field in ('account', 'scope')):
        return 'blocked'
    if read.get('complete') is not True or read.get('through') != data['checked_at']:
        return 'partial'
    return 'ok' if isinstance(read.get('snapshot'), str) and read['snapshot'].strip() else 'unknown'


def _sync(data, project):
    at = _time(data.get('checked_at'))
    if not time.time() - RETENTION <= at <= time.time():
        raise ValueError('observation outside retention window')
    mode, status = data.get('mode', 'sync'), data.get('run_status')
    if mode not in ('sync', 'search') or status not in ('completed', 'cancelled', 'interrupted', 'failed'):
        raise ValueError('invalid mode or run_status')
    if mode == 'search' and (type(data.get('qualified')) is not int or data['qualified'] < 0):
        raise ValueError('search requires a nonnegative qualified count')
    stream = _key(mode, *(_identifier(data.get(k)) for k in ('stream', 'account', 'scope')))
    run = _key(_identifier(data.get('run_id')))
    sides = ['source', 'destination'] if mode == 'sync' else ['source']
    coverage = {k: _coverage(data.get(k), data) for k in sides}
    with _edit(project, 'sync') as rows:
        history = [r for r in rows if r.get('stream') == stream]
        previous = history[-1] if history else {}
        baseline = next((r for r in reversed(history) if r.get('digest')), {})
        result = dict(run_status=status, coverage=coverage, last_verified_at=baseline.get('at'), notify=False)
        if any(r.get('run') == run for r in history):
            return dict(result, outcome='duplicate')
        if at <= previous.get('at', -1):
            return dict(result, outcome='out-of-order')
        outcome = next((s for s in coverage.values() if s != 'ok'), 'ok')
        digest, action = None, ''
        if status != 'completed' and outcome in ('ok', 'unknown'):
            outcome = 'failed' if status == 'failed' else 'unknown'
        elif outcome == 'ok':
            value = data['source']['snapshot']
            if mode == 'sync' and value != data['destination']['snapshot']:
                outcome = 'failed'
                action = 'Reconcile the source and destination snapshots.'
            else:
                digest = _key(value, data.get('qualified') if mode == 'search' else None)
                outcome = 'baseline' if not baseline else 'unchanged' if baseline['digest'] == digest else 'changed'
                result.update(last_verified_at=at, compared_to=baseline.get('at'))
                if outcome == 'changed':
                    action = 'Review the changed snapshot before acting.'
        empty = bool(digest and mode == 'search' and data['qualified'] == 0)
        if empty and previous.get('empty'):
            action = 'Review search sources or buyer criteria while keeping exclusions.'
        repeated = previous.get('outcome') == outcome and previous.get('coverage') == coverage
        notify = outcome == 'changed' or (outcome != 'unchanged' and not repeated)
        if outcome == 'unchanged' and not previous.get('digest'):
            notify = True  # restored coverage
        if empty and previous.get('empty') and (len(history) < 2 or not history[-2].get('empty')):
            notify = True
        rows.append(dict(at=at, stream=stream, run=run, run_status=status, outcome=outcome,
                         coverage=coverage, digest=digest, empty=empty))
        return dict(result, outcome=outcome, notify=notify, summary=f'{mode} {outcome} at {at}', next=action)


def _identity(event):
    pair = (event.get('provider'), event.get('account'))
    if all(isinstance(v, str) and v.strip() and v.strip().casefold() != 'unknown' for v in pair):
        return _key(*pair)
    return None


def gate(data, enabled):
    """An explicit launcher preflight. Never execute commands from observations."""
    candidate = data.get('candidate')
    if not isinstance(candidate, dict):
        raise ValueError('expected a candidate object')
    allow = dict(decision='allow', enabled=enabled)
    if not enabled or candidate.get('kind') != 'optional':
        return allow
    now = int(time.time())
    if candidate.get('workspace_ok') is not True:
        return dict(decision='check-routing', enabled=True)
    identity = _identity(candidate)
    if not identity:
        return allow
    runs = data.get('runs', [])
    replay = _schedule(dict(runs=runs, candidate=dict(candidate, at=now)))
    if replay['recommendation'] == 'duplicate':
        return dict(decision='duplicate', enabled=True)
    until = replay['until']
    window = data.get('window')
    if isinstance(window, dict) and _identity(window) == identity:
        checked, reset = _time(window.get('checked_at')), _time(window.get('reset_at'))
        # A newer successful direct run supersedes an older cache sample.
        recovered = any(_identity(r) == identity and r.get('kind') == 'direct'
                        and r.get('result') == 'completed' and r.get('workspace_ok', True) is True
                        and checked < r.get('finished_at', r['at']) <= now for r in runs)
        if (not recovered and now - 300 <= checked <= now < reset
                and type(window.get('remaining')) in (float, int) and window['remaining'] == 0):
            if not until:
                return dict(decision='exhausted', enabled=True, until=min(reset, checked + 300))
            until = min(until, reset)
    return dict(decision='cooldown', enabled=True, until=until) if until else allow


def _schedule(data):
    """Observe only. A run cannot influence decisions until its terminal event."""
    runs, candidate = data.get('runs'), data.get('candidate')
    if not isinstance(runs, list) or not isinstance(candidate, dict):
        raise ValueError('expected runs and candidate')
    now = _time(candidate.get('at'))
    events = []
    for i, run in enumerate(runs):
        if not isinstance(run, dict):
            raise ValueError('expected a run object')
        start = _time(run.get('at'))
        end = _time(run.get('finished_at', start))
        if end < start:
            raise ValueError('invalid run ordering')
        # End an earlier run before a simultaneous launch. Keep instantaneous
        # events together in input order.
        events.extend([(start, 1, i, False), (end, int(end == start), i, True)])
    pauses, seen, skipped, duplicates = {}, set(), set(), set()
    suppressed = lost = 0
    for at, _, i, finished in sorted(events):
        if at > now:
            break
        run = runs[i]
        key, kind, result = _identity(run), run.get('kind'), run.get('result')
        if not key or kind not in ('optional', 'direct'):
            continue
        token = (key, _identifier(run.get('run_id')))
        if not finished:
            if token in seen:
                duplicates.add(i)
                continue
            seen.add(token)
            if kind == 'optional' and at < pauses.get(key, 0):
                skipped.add(i)
        elif i in skipped:
            suppressed += result in ('limit', 'failed', 'routing')
            lost += result == 'completed'
        elif i not in duplicates and run.get('workspace_ok', True) is True:
            if result == 'limit':
                pauses[key] = min(at + 6 * 3600, _time(run.get('reset_at', at + 6 * 3600)))
            elif kind == 'direct' and result == 'completed':
                pauses.pop(key, None)

    until = pauses.get(_identity(candidate), 0)
    decision = 'observe'
    if candidate.get('workspace_ok') is False:
        decision = 'check-routing'
    elif (candidate.get('kind') == 'optional' and isinstance(candidate.get('run_id'), str)
          and (_identity(candidate), candidate['run_id']) in seen):
        decision = 'duplicate'
    elif candidate.get('kind') == 'optional' and now < until:
        decision = 'would-defer'
    return dict(recommendation=decision, until=until if decision == 'would-defer' else None,
                enforced=False, suppressed_failures=suppressed, lost_completions=lost)


# Only measure explicit requests for omitted facts. Ambiguous follow-ups stay
# unclassified. Never put the prompt, answer, ticket number or URL in the journal.
_FIELDS = {
    'link': r'\b(?:links?|urls?)\b',
    'push': r'\b(?:push(?:ed)?|remote)\b',
    'screenshot': r'\bscreen\s*shots?\b|\.(?:png|webp|jpe?g)\b',
    'tests': r'\b(?:test(?:s|ed|ing)?|checks|all stages)\b',
}
_POSITIVE = {
    'tests': r'\b(?:all )?(?:tests?|checks|stages) (?:have )?(?:pass(?:ed)?|succeed(?:ed)?)\b',
    'push': r'\bpushed\b|\bpush (?:succeeded|successful)\b',
    'screenshot': r'\bscreenshots? (?:attached|captured)\b',
}
_NON_RECOVERY = re.compile(
    r'\b(?:format|rewrite|plain text|new|change|broken|wrong|failed|fix|bug|issue|instead|'
    r'implement|deploy|merge|create|add|remove|rerun|run|take|capture|update|push it)\b')
_HANDOFFS = ('implementation', 'delivery')


def _scope(turn):
    return _key(turn.get('project'), turn.get('task_id'), turn.get('revision'))


def on_prompt(state, prompt, project):
    task = state.get('task') or {}
    turn = state.get('workflow_turn') or dict(project=project, task_id=task.get('id'),
                                               revision=task.get('scope_revision', 0))
    if turn.get('project') != project:
        return
    pending = state.pop('workflow_pending', None)
    if pending == project:
        with _edit(project, 'metrics') as rows:
            rows.append(dict(at=int(time.time()), outcome='unobserved'))
    if turn.get('kind') in _HANDOFFS:
        state['workflow_pending'] = project
        state.pop('workflow_last', None)
        return
    prior = state.get('workflow_last') or {}
    if prior.get('scope') != _scope(turn):
        state.pop('workflow_last', None)
        return
    text = ' '.join(prompt.lower().split())
    if (not text or len(text) > 140 or _NON_RECOVERY.search(text)
            or re.search(r"\b(?:thanks?|thank you|do not|don['’]?t|without|test this|test it)\b", text)):
        return
    fields = {k for k, pattern in _FIELDS.items() if re.search(pattern, text)}
    unclear = re.match(r'^(?:what|where|how|did|are|is|was|were|which|any)\b', text)
    if not fields and not unclear:
        return
    with _edit(project, 'metrics') as rows:
        row = next((r for r in reversed(rows) if r.get('id') == prior.get('id')), None)
        if row is None:
            return
        omitted = fields.intersection(row['missing'])
        if omitted:
            row['repeats'] += 1
            for field in omitted:
                counts = row['by_field']
                counts[field] = counts.get(field, 0) + 1
        elif not fields:
            row['uncertain'] += 1


def on_stop(state, message, project):
    turn = state.get('workflow_turn') or {}
    if turn.get('project') != project:
        return
    state.pop('workflow_pending', None)
    eligible = turn.get('kind') in _HANDOFFS and not turn.get('synthetic') and not turn.get('cancelled')
    now = int(time.time())
    violation = bool(turn.get('read_only_violation'))
    with _edit(project, 'metrics') as rows:
        if not eligible or not message or not message.strip() or not turn.get('task_id') or not turn.get('delivered_revision'):
            rows.append(dict(at=now, outcome='unobserved' if eligible else 'excluded', violation=violation))
            return
        scope = _scope(turn)
        revision = _key(turn['delivered_revision'])
        state['workflow_last'] = dict(scope=scope, id=revision)
        if any(r.get('id') == revision for r in rows):
            return
        text = message.lower()
        covered = {k for k, pattern in _FIELDS.items() if re.search(pattern, text)}
        if re.search(r'https?://|\bno (?:open )?(?:pr|pull request)\b|\bpr (?:unknown|unavailable)\b', text):
            covered.add('link')
        positive = {k for k, pattern in _POSITIVE.items()
                    for clause in re.split(r'[.!?\n]', text)
                    if re.search(pattern, clause) and not re.search(r"\b(?:not|never|unverified|stale)\b", clause)}
        unsupported = positive.intersection(turn.get('stale', []))
        unknown = positive.difference(unsupported, turn.get('verified', []))
        missing = set(_FIELDS).intersection(turn.get('required', [])) - covered
        rows.append(dict(at=now, outcome='handoff', id=revision, missing=sorted(missing),
                         unsupported=len(unsupported), unknown=len(unknown), violation=violation,
                         repeats=0, by_field={}, uncertain=0))


def _metrics(rows):
    handoffs = [r for r in rows if r.get('outcome') == 'handoff']
    by_field = Counter()
    for row in handoffs:
        by_field.update(row['by_field'])
    pilot = 'incomplete'
    if len(handoffs) >= 5:
        first = handoffs[:5]
        pilot_rows = rows[:rows.index(first[-1]) + 1]
        safe = not any(r.get('violation') or r.get('unsupported') for r in pilot_rows)
        if not safe or sum(r['repeats'] for r in first) > 1:
            pilot = 'failed'
        elif not any(r['unknown'] for r in first):
            pilot = 'passed'
    return dict(handoffs=len(handoffs), clean=sum(r['repeats'] == 0 for r in handoffs),
                repeats=sum(r['repeats'] for r in handoffs), by_field=dict(by_field),
                unsupported_claims=sum(r['unsupported'] for r in handoffs),
                unobserved_claims=sum(r['unknown'] for r in handoffs),
                uncertain=sum(r['uncertain'] for r in handoffs),
                read_only_violations=sum(bool(r.get('violation')) for r in rows),
                excluded=sum(r['outcome'] == 'excluded' for r in rows),
                unobserved=sum(r['outcome'] == 'unobserved' for r in rows),
                suggestions=sorted(k for k in _FIELDS if by_field[k] >= 2), pilot=pilot)


def focus(project, required):
    """Promote only known fields missed on distinct recent handoffs in this project."""
    cutoff = time.time() - 7 * DAY
    counts = Counter()
    for row in _read(_file(project))['metrics']:
        if row['at'] >= cutoff and row['outcome'] == 'handoff':
            counts.update(k for k, n in row['by_field'].items() if n > 0)
    return sorted(k for k in required if k in _FIELDS and counts[k] >= 2)


def weekly(projects=None):
    """Only aggregate counts from enabled projects go into the coach report."""
    rows = []
    for project in projects or []:
        try:
            rows.extend(r for r in _read(_file(project))['metrics'] if r['at'] >= time.time() - 7 * DAY)
        except (OSError, ValueError):
            continue
    if not rows:
        return ''
    report = _metrics(rows)
    suggestions = ', '.join(report['suggestions'])
    return ('## Workflow handoffs · last 7 days\n'
            '{handoffs} handoffs, {clean} without repeats, {repeats} repeat requests, '
            '{unsupported_claims} contradicted claims, {unobserved_claims} unobserved claims, '
            '{unobserved} missing deliveries, {excluded} excluded, {uncertain} uncertain.').format(**report) + (
                f'\nConsider including these fields by default — {suggestions}.' if suggestions else '')


def evaluate(kind, data, settings):
    if kind == 'metrics':
        return _metrics(_read(_file(settings.get('project')))['metrics'])
    if kind == 'schedule':
        return _schedule(data)
    if kind == 'sync':
        return _sync(data, settings.get('project'))
    raise ValueError("unsupported observation")
