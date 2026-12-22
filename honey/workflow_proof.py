"""Read-only pre-reply view. Never store supplied links, text or approvals."""
from __future__ import annotations

from datetime import datetime, timezone
from itertools import product
import os
from pathlib import Path
import re
import subprocess
from urllib.parse import urlsplit

from honey import automatic, check_quality, local, ship, tasks, verification, workflows
from honey.rsi import text


def _label(value):
    if (not isinstance(value, str) or not value.strip() or text.redact(value, 300) != value
            or text.injection_hit(value) or '\n' in value or '\r' in value):
        raise ValueError('use short, non-sensitive handoff text')
    return value


def _ticket(facts):
    ticket = {k: _label(facts[k]) for k in ('ticket', 'title') if k in facts}
    if 'link' in facts:
        value = facts['link']
        if not isinstance(value, str) or text.redact(value, 500) != value:
            raise ValueError('invalid ticket link')
        url = urlsplit(value)
        if (url.scheme != 'https' or not url.hostname or url.username is not None
                or re.search(r'[\s?#\\]', value)):
            raise ValueError('use a public-form HTTPS link without credentials or query')
        ticket['link'] = value
    return ticket


def _remote(branch, head, tested, base):
    """Only on explicit request. Read a pinned repository and cross-check the live head."""
    try:
        if not branch:
            raise ValueError('detached')
        repo = ship.repository()
        remote = ship.remote_head(branch)
        rows = ship._read_gh('pr', 'list', '--repo', repo, '--head', branch, '--state', 'all',
                             '--json', 'url,state,baseRefName,headRefName,headRefOid,isCrossRepository,isDraft')
        if not isinstance(rows, list) or any(not isinstance(r, dict) for r in rows):
            raise ValueError('bad lookup')
        candidates = [r for r in rows if r.get('state') == 'OPEN']
        if not candidates:
            candidates = [r for r in rows if r.get('headRefOid') == (remote or head)]
        result = dict(status='absent' if remote is None else 'matched' if head == remote else 'different',
                      remote_commit=remote, tested_matches=remote == tested if tested and remote else None,
                      pr='no open PR' if not rows else 'unknown')
        if len(candidates) == 1:
            pr = candidates[0]
            if (pr.get('headRefName') == branch and pr.get('isCrossRepository') is False
                    and pr.get('state') in ('OPEN', 'MERGED', 'CLOSED')
                    and re.fullmatch(re.escape(repo) + r'/pull/[1-9]\d*', str(pr.get('url')))
                    and pr.get('headRefOid') == (remote or head) and pr.get('baseRefName')
                    and (remote or pr['state'] != 'OPEN')):
                result.update(pr=pr['state'], base=_label(pr['baseRefName']), link=pr['url'],
                              draft=pr.get('isDraft') is True,
                              base_matches=base == pr['baseRefName'] if base else None)
        return result
    except (OSError, ValueError, subprocess.SubprocessError):
        return dict(status='unavailable', pr='unknown')


def _local():
    try:
        snapshot = verification.snapshot(os.getcwd())
        return dict(snapshot=snapshot, head=ship._git('rev-parse', 'HEAD'),
                    branch=ship._git('branch', '--show-current'),
                    clean=not workflows._git(os.getcwd(), 'status', '--porcelain', '--untracked-files=all'))
    except (OSError, ValueError, subprocess.SubprocessError):
        return dict(snapshot=None, head=None, branch=None, clean=False)


def _runs(task, snapshot):
    # Include a check only once, even if two cells claim the same attempt.
    runs = {}
    last = {c['cell']: c['id'] for c in task.get('calls', []) if c.get('cell')}
    for call in task.get('calls', []):
        cell = call.get('cell')
        if cell and (call.get('scope_revision') != task.get('scope_revision') or last[cell] != call['id']):
            continue
        fp = call.get('fingerprint')
        if (snapshot and call.get('source') == 'runner' and call.get('cwd') == task['cwd']
                and call.get('success') is True and call.get('snapshot') == snapshot
                and call.get('mutation', -1) >= task.get('source_mutation', 0)
                and task.get('latest_attempts', {}).get(fp) == call.get('id')
                and task.get('check_outcomes', {}).get(fp) == 'passed'
                and call.get('quality') in ('tests', 'suite', 'assertion', 'controlled')
                and check_quality.reusable(call)):
            runs[call['id']] = dict(id=call['id'], quality=call['quality'], count=call.get('test_count'), cell=cell)
    return runs


def _artifact(name):
    if not isinstance(name, str) or len(name) > 300 or Path(name).is_absolute():
        return None
    file = Path(name).resolve()
    if (not file.is_relative_to(Path.cwd().resolve()) or file.suffix.lower() not in ('.png', '.jpg', '.jpeg', '.webp')
            or not file.is_file() or not os.access(file, os.R_OK)):
        return None
    with file.open('rb') as f:
        prefix = f.read(12)
    if prefix.startswith((b'\x89PNG\r\n\x1a\n', b'\xff\xd8\xff')) or prefix[8:] == b'WEBP':
        return local.display_path(name)
    return None


def _expected(settings):
    dimensions = [settings[key] or ['default'] for key in ('environments', 'portals', 'roles')]
    expected = ['/'.join(parts) for parts in product(*dimensions)]
    if len(expected) > 256:
        raise ValueError('limit the matrix to 256 combinations')
    return expected


def validate_cell(state, cell):
    task = state['task']
    settings = workflows.get(task['cwd'])
    if not (settings.get('enabled') and 'engineering' in settings['groups']
            and automatic.enabled(state) and cell in _expected(settings)):
        raise ValueError('choose a configured environment/portal/role from the handoff')


def _coverage(settings, facts, runs, stale):
    expected = _expected(settings)
    mapped = {r['cell']: key for key, r in runs.items() if r['cell']}
    rows = facts.get('cells', [])
    if not isinstance(rows, list) or len(rows) > len(expected):
        raise ValueError('invalid coverage list')
    indexed, used = {}, set()
    for row in rows:
        if (not isinstance(row, dict) or row.get('id') not in expected or row['id'] in indexed
                or set(row) - {'id', 'run', 'reason', 'status', 'screenshot'}):
            raise ValueError('unknown or duplicate coverage cell')
        indexed[row['id']] = row
    result = []
    for name in expected:
        row = indexed.get(name, {})
        status = row.get('status', 'unchecked')
        if status not in ('passed', 'failed', 'blocked', 'excluded', 'unchecked'):
            raise ValueError('invalid coverage status')
        item = dict(id=name, status=status)
        if 'reason' in row or status == 'excluded':
            item['reason'] = _label(row.get('reason'))
        if stale and row:
            item = dict(id=name, status='stale')
        elif 'run' in row or (name in mapped and status in ('unchecked', 'passed')):
            run = row.get('run', mapped.get(name))
            if isinstance(run, str) and run in runs and runs[run]['cell'] != name:
                raise ValueError('test was not recorded for this cell')
            if not isinstance(run, str) or run in used or status not in ('unchecked', 'passed'):
                raise ValueError('one distinct test run per cell')
            used.add(run)
            item.update(run=run if run in runs else None, status='passed' if run in runs else 'stale')
        elif status == 'passed':
            item['status'] = 'reported'
        if 'screenshot' in row and item['status'] == 'passed':
            item['reported_screenshot'] = _artifact(row['screenshot'])
        result.append(item)
    return result


def _requirements(view, facts, coverage, gaps):
    supplied = facts.get('requirements', [])
    if not isinstance(supplied, list):
        raise ValueError('expected a list of requirements')
    expected = {r['id']: r for r in view.get('requirements', [])}
    matrix = {cell['id']: cell for cell in coverage}
    mapped = {}
    for item in supplied:
        if (not isinstance(item, dict) or not isinstance(item.get('id'), str)
                or item['id'] not in expected or item['id'] in mapped
                or set(item) - {'id', 'before', 'change', 'deviation', 'surfaces', 'cells'}):
            raise ValueError('expected one entry per known requirement')
        mapped[item['id']] = item
    result = []
    for ident, req in expected.items():
        item = mapped.get(ident, {})
        record = dict(id=ident, title=req['title'], missing_checks=req['missing_checks'])
        for label in ('before', 'change', 'deviation'):
            record[label] = _label(item[label]) if label in item else None
        cells, surfaces = item.get('cells', []), item.get('surfaces', [])
        if (not isinstance(cells, list) or any(not isinstance(c, str) or c not in matrix for c in cells)
                or not isinstance(surfaces, list) or len(surfaces) > 50):
            raise ValueError('invalid requirement surfaces or checks')
        record.update(surfaces=[_label(v) for v in surfaces], checks=[matrix[c] for c in cells])
        missing = [k for k in ('before', 'change', 'surfaces', 'checks', 'deviation') if not record[k]]
        if missing:
            gaps.append(ident + ' missing ' + ', '.join(missing))
        result.append(record)
    return result


def build(state, view, facts, remote):
    task = state['task']
    if os.path.realpath(task['cwd']) != os.path.realpath(os.getcwd()) or tasks.ownership_lost(state):
        raise ValueError('use the current task owner and workspace')
    settings = workflows.get(os.getcwd())
    if not (settings.get('enabled') and 'engineering' in settings['groups'] and automatic.enabled(state)):
        raise ValueError('engineering workflows disabled here')
    current = _local()
    binding = dict(task_id=task['id'], revision=task.get('scope_revision', 0),
                   mutation=task.get('mutation'), snapshot=current['snapshot'], branch=current['branch'])
    if facts is not None:
        if (set(facts) - {'binding', 'ticket', 'title', 'link', 'work', 'cells', 'surfaces', 'requirements'}
                or not isinstance(facts.get('binding'), dict)
                or any(facts['binding'].get(k) != binding[k] for k in ('task_id', 'revision'))):
            raise ValueError('unexpected fields or facts from another task revision')
    facts = facts or {}
    stale = bool(facts) and (not current['snapshot'] or facts['binding'] != binding)
    runs = _runs(task, current['snapshot'])
    turn = state.get('workflow_contract') or {}
    if turn.get('task_id') != task['id'] or turn.get('revision') != binding['revision']:
        turn = {}
    coverage = _coverage(settings, facts, runs, stale)
    required = [row for row in coverage if row['status'] != 'excluded']
    gaps = [row['id'] + ' — ' + row['status'] + ' ' + row.get('reason', '') for row in required
            if row['status'] != 'passed']
    gaps.extend(view['missing_checks'])
    if 'screenshot' in turn.get('required', []) and not any(r.get('reported_screenshot') for r in required):
        gaps.append('No accessible screenshot reported')
    passed = bool(required and not gaps and not stale)
    tested = current['head'] if current['clean'] and runs and not view['missing_checks'] else None
    base = turn.get('expected_base')
    delivery = _remote(current['branch'], current['head'], tested, base) if remote else dict(status='unchecked')
    requirements = _requirements(view, facts if not stale else {}, coverage, gaps)
    ticket = _ticket(facts)
    surfaces = facts.get('surfaces', [])
    if not isinstance(surfaces, list) or len(surfaces) > 50:
        raise ValueError('invalid surface list')
    if stale:
        gaps.append('Recheck facts after source or branch changes')
    if turn.get('kind') == 'delivery':
        if delivery.get('base_matches') is not True:
            gaps.append('PR base mismatched or unverified')
        if not ticket.get('link'):
            gaps.append('Ticket link missing')
        if delivery.get('tested_matches') is not True:
            gaps.append('Tested revision on remote unconfirmed')
        if not delivery.get('link'):
            gaps.append('PR link unavailable')
    result = dict(binding=binding, expected_base=base, requirements=requirements,
                  action=turn.get('kind', task['mode']), local=current,
                  observed_at=datetime.now(timezone.utc).isoformat(), tested_commit=tested, remote=delivery,
                  coverage=coverage, runs=list(runs.values()), all_stages=passed, gaps=gaps,
                  reported_ticket=ticket, reported_surfaces=[_label(s) for s in surfaces] if not stale else [],
                  deployment='unverified', ci='unverified',
                  limits='Cell assignments and screenshots are reported. A passing check only proves the named command.')
    if not stale and 'reports' in settings['groups'] and facts.get('work') and ticket.get('ticket'):
        from honey import workflow_operations
        row = dict(at=result['observed_at'], ticket=ticket['ticket'], work=facts['work'],
                   revision=current['snapshot'], tested_revision=current['snapshot'],
                   test='Required checks', result='passed' if passed else 'unchecked')
        result['drafts'] = workflow_operations.evaluate('reports', dict(rows=[row]), settings)
    if current != _local():
        raise ValueError('workspace changed during handoff')
    return result
