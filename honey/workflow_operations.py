"""Evaluate supplied evidence locally. Never execute a command, submit a draft or probe a host."""
from datetime import date, datetime, timedelta, timezone
import re
import shlex
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from honey.rsi import text


def _label(value):
    return isinstance(value, str) and 0 < len(value) <= 200 and value.isprintable() and value == value.strip()


def _strings(items):
    if not isinstance(items, list) or not all(map(_label, items)):
        raise ValueError('expected a list of nonempty strings')
    return set(items)


def _date(value):
    if not isinstance(value, str) or not re.fullmatch(r'[0-9]{4}-[0-9]{2}-[0-9]{2}', value):
        raise ValueError('use YYYY-MM-DD')
    return date.fromisoformat(value)


def _production(data):
    phase = data.get('phase')
    if phase not in ('inspect', 'simulate', 'apply', 'verify'):
        raise ValueError('specify inspect, simulate, apply or verify')
    if data.get('access') is not True:
        return dict(phase=phase, status='blocked', gaps=['access'])
    plan, current = data.get('plan'), data.get('current')
    if not isinstance(plan, dict) or not isinstance(current, dict):
        raise ValueError('provide plan and current manifests')
    gaps = []
    fields = ('environment', 'revision', 'scope', 'day', 'shell')
    for field in fields:
        if not _label(plan.get(field)) or plan[field] != current.get(field):
            gaps.append(field)
    if 'day' not in gaps:
        _date(plan['day'])
    if type(plan.get('backup_required')) is not bool or plan['backup_required'] is not current.get('backup_required'):
        gaps.append('backup_required')
    for key in ('targets', 'exclusions'):
        before, after = _strings(plan.get(key)), _strings(current.get(key))
        if before != after or len(before) != len(plan[key]) or len(after) != len(current[key]):
            gaps.append(key)
    targets, actual = set(plan['targets']), set(current['targets'])
    if targets.intersection(plan['exclusions']):
        gaps.append('excluded target')
    result = dict(phase=phase, planned=len(targets), missing=len(targets - actual), added=len(actual - targets))
    if data.get('inspected') is not True:
        gaps.append('inspected')
    expected = _strings(plan.get('expected_notifications', []))
    if (expected != _strings(current.get('expected_notifications', []))
            or len(expected) != len(plan.get('expected_notifications', []))
            or len(expected) != len(current.get('expected_notifications', []))
            or expected.intersection(plan['exclusions'])):
        gaps.append('expected_notifications')
    for key in ('writes', 'paid', 'notifications'):
        if type(data.get(key)) is not bool or (phase != 'apply' and data[key]):
            gaps.append(key)
    recovery = data.get('recovery')
    if recovery not in ('none', 'backup', 'partial', 'reversible'):
        gaps.append('recovery')
    else:
        result['recovery'] = recovery
    if phase == 'apply':
        if data.get('notifications') is not bool(expected):
            gaps.append('changed notifications')
        if data.get('paid') is not plan.get('paid', False) or data.get('paid') is not current.get('paid', False):
            gaps.append('changed charges')
        if data.get('argv') != plan.get('argv') or data.get('argv') != current.get('argv'):
            gaps.append('changed command')
        if data.get('authorized') is not True:
            gaps.append('authorization')
        if data.get('interrupted', False) is not False:
            gaps.append('reconcile before retry')
        if plan.get('backup_required') and recovery != 'backup':
            gaps.append('backup')
        if data.get('writes') is not True:
            gaps.append('write scope')
    if phase == 'verify':
        changed, notified = _strings(data.get('changed')), _strings(data.get('notified'))
        duplicates = len(data['changed']) - len(changed) + len(data['notified']) - len(notified)
        result.update(unchanged=len(targets - changed), unexpected_changes=len(changed - targets),
                      excluded_changed=len(changed.intersection(plan['exclusions'])), duplicates=duplicates,
                      unexpected_notifications=len(notified - expected), unsent=len(expected - notified))
        if changed != targets or notified != expected or duplicates:
            gaps.append('effects')
    if not gaps and targets and 'argv' in data:
        command = _command(data['argv'], plan['shell'], targets.union(plan['exclusions'], expected), phase)
        if command:
            result['command'] = command
        else:
            gaps.append('provide a reviewed, non-sensitive argv for a supported shell')
    if gaps or not targets:
        return dict(result, status='blocked' if gaps else 'empty', gaps=gaps)
    result['expected'] = {
        'inspect': 'Read the scoped records and exclusions without changes.',
        'simulate': 'Compare intended targets without writes, notifications or provider charges.',
        'apply': 'Apply exactly the reviewed changes, then reconcile the results.',
        'verify': 'Find no unexpected or missing effects.',
    }[phase]
    return dict(result, status='matched', gaps=[])


def _command(args, shell, private, phase):
    """Format only the supplied public arguments. No guessed flags or shell programs."""
    if shell not in ('bash', 'sh', 'zsh') or not isinstance(args, list) or not 1 <= len(args) <= 32:
        return None
    for arg in args:
        if (not _label(arg) or not re.fullmatch(r'[\w./ -]+', arg) or text.redact(arg) != arg
                or re.search(r'(?i)secret|password|passwd|token|credential|api.?key|authorization|bearer', arg)
                or any(part in private for part in [arg] + re.split(r'[ /]', arg))):
            return None
        if arg in ('-c', '-e', '--eval', '--command') or arg.rsplit('/', 1)[-1] in (
                'sh', 'bash', 'zsh', 'dash', 'fish', 'eval', 'exec', 'source'):
            return None
        if phase != 'apply' and arg.casefold() in ('--apply', '--execute', '--write', '--commit'):
            return None
    command = shlex.join(args)
    if any(identifier in command for identifier in private if len(identifier) >= 4):
        return None
    return command


def _public(value):
    return (_label(value) and value[0].isalnum() and text.redact(value) == value
            and not text.injection_hit(value) and not re.search(r'@|://|[/\\]|(?i:\b(?:password|token|secret)\b)', value))


def _local_day(value, zone):
    if not _label(value):
        return None
    try:
        instant = datetime.fromisoformat(value.removesuffix('Z') + ('+00:00' if value.endswith('Z') else ''))
        if instant.tzinfo:
            return instant.astimezone(zone).date()
    except (ValueError, OverflowError):
        return None


def _reports(data, settings):
    scope = settings.get('project')
    project, rows = data.get('project', scope), data.get('rows')
    if scope and project != scope:
        raise ValueError('report belongs to a different project')
    lines = data.get('lines', settings.get('lines', 1))
    if not _label(project) or not isinstance(rows, list) or type(lines) is not int or lines not in (1, 2):
        raise ValueError('specify project, rows and one or two lines per ticket')
    name = settings.get('timezone', 'UTC')
    try:
        zone = timezone.utc if name == 'UTC' else ZoneInfo(name)
    except (TypeError, ValueError, ZoneInfoNotFoundError):
        raise ValueError('reporting timezone unavailable') from None
    day = datetime.now(zone).date() if data.get('day', 'today') == 'today' else _date(data['day'])
    missing = []
    if 'since' in data:
        start = _date(data['since'])
        recorded = {_date(value) for value in _strings(data.get('recorded'))}
        if not 0 <= (day - start).days <= 365:
            raise ValueError('specify an inclusive range of up to 366 days')
        for offset in range((day - start).days + 1):
            check = start + timedelta(days=offset)
            if check.weekday() < 5 and check not in recorded:
                missing.append(check.isoformat())

    groups, gaps = {}, []
    for i, row in enumerate(rows, 1):
        if not isinstance(row, dict) or not _label(row.get('project', scope)):
            gaps.append(f'Row {i} lacks a project')
            continue
        if row.get('project', scope) != project:
            continue
        observed = _local_day(row.get('at'), zone)
        if observed is None:
            gaps.append(f'Row {i} needs a timestamp with offset')
            continue
        if observed != day:
            continue
        ticket, revision, work = row.get('ticket'), row.get('revision'), row.get('work')
        if not (_public(ticket) and re.fullmatch(r'[\w-]{1,40}', ticket) and _label(revision) and _public(work)):
            gaps.append(f'Row {i} needs a ticket, revision and audience-safe summary')
            continue
        changes, tests, issues = groups.setdefault(ticket, ({}, {}, {}))
        changes.setdefault(revision, work.rstrip('.'))
        result, test = row.get('result'), row.get('test')
        if result in ('passed', 'failed') and _public(test) and row.get('tested_revision') == revision:
            tests.setdefault((revision, test), set()).add(result)
        elif result or test:
            issues[revision] = 'Tests ' + (result if result in ('blocked', 'unchecked') else 'stale or unverified')

    asana, resourcehub = {}, []
    for ticket, (changes, tests, issues) in groups.items():
        work = '. '.join(dict.fromkeys(changes.values()))
        summary = f'{work} ({ticket}).'
        checked = set()
        results = []
        for (revision, test), outcomes in tests.items():
            checked.add(revision)
            if len(outcomes) > 1:
                issues[revision] = 'Conflicting test results'
            else:
                results.append(f'{test.rstrip(".")} {next(iter(outcomes))}.')
        for revision in changes:
            if revision not in checked:
                issues.setdefault(revision, 'Tests unverified')
        notes = list(dict.fromkeys(issues.values()))
        gaps.extend(f'{ticket} — {note}' for note in notes)
        sentences = [summary] + list(dict.fromkeys(results))
        asana[ticket] = ' '.join(sentences + [note + '.' for note in notes])
        if lines == 2 and len(sentences) == 1:
            resourcehub.extend([work + '.', ticket])
        elif lines == 2:
            resourcehub.extend([summary, ' '.join(sentences[1:])])
        else:
            resourcehub.append(' '.join(sentences))
    return dict(missing_days=missing, day=day.isoformat(), gaps=gaps, asana=asana, resourcehub=resourcehub)


def _access(data, settings):
    requested = data.get('requested', settings.get('browser', 'default'))
    method = data.get('method')
    if not all(_public(v) and re.fullmatch(r'[\w .-]{1,48}', v) for v in (requested, method)):
        raise ValueError('supply browser names without account or host details')
    fallback = requested != 'default' and method.casefold() != requested.casefold()
    gaps = [key for key in ('signed_in', 'host_matches', 'account_matches', 'readable') if data.get(key) is not True]
    if data.get('human_required') is not False:
        gaps.append('human interaction')
    if fallback and (data.get('unavailable') is not True or data.get('fallback') != method):
        gaps.append('method')
    return dict(requested=requested, method=method, fallback=fallback,
                gaps=gaps, status='blocked' if gaps else 'matched')


def _build(item):
    if item is None:
        return None
    if not isinstance(item, dict):
        raise ValueError('expected build metadata')
    revision, version = item.get('revision'), item.get('version')
    if not _label(revision) or not re.fullmatch(r'[0-9a-f]{7,64}', revision):
        raise ValueError('specify a hexadecimal revision')
    if not _label(version) or not re.fullmatch(r'(?:0|[1-9][0-9]*)(?:\.(?:0|[1-9][0-9]*)){2}', version):
        raise ValueError('specify the stable major.minor.patch version')
    return dict(revision=revision, version=version)


def _release(data):
    builds = {key: _build(data.get(key)) for key in ('source', 'published', 'installed', 'running')}
    gaps = [key for key, value in builds.items() if not value or value != builds['source']]
    hosts = data.get('hosts', {})
    if not isinstance(hosts, dict) or set(hosts) - {'codex', 'claude'}:
        raise ValueError('specify observations for codex or claude')
    builds['hosts'] = {}
    for name, host in hosts.items():
        if not isinstance(host, dict):
            raise ValueError('expected host evidence')
        cache = _build(host.get('cache'))
        if not cache or cache != builds['source']:
            gaps.append(name + '.cache')
        builds['hosts'][name] = dict(cache=cache)
        for key in ('trusted', 'events'):
            value = host.get(key)
            builds['hosts'][name][key] = value if type(value) is bool else None
            if value is not True:
                gaps.append(name + '.' + key)
    if data.get('visual', False) is not False:
        if not all(data.get(key) is True for key in ('relaunch_authorized', 'relaunched', 'surface_checked')):
            gaps.append('surface')
    if not _strings(data.get('required_icons', [])) <= _strings(data.get('icons', [])):
        gaps.append('icons')
    if 'changelog' in data and data['changelog'] is not True:
        gaps.append('changelog')
    return dict(builds, status='incomplete' if gaps else 'matched', gaps=gaps)


def evaluate(kind, data, settings):
    if not isinstance(data, dict) or not isinstance(settings, dict):
        raise ValueError('expected objects')
    if kind == 'access':
        return _access(data, settings)
    if kind == 'release':
        return _release(data)
    if kind == 'reports':
        return _reports(data, settings)
    if kind == 'production':
        return _production(data)
    raise ValueError('unsupported operations workflow')
