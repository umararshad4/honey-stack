"""Opt-in project preferences. Profiles contain data, never commands or permissions."""
from __future__ import annotations

import argparse
import json
import os
import re
import subprocess
import sys

from honey import automatic, filelock, local, paths
from honey.hashing import sha256
from honey.rsi import store, text

LIMIT = 32768
GROUPS = {
    'engineering': ('ticket', 'review', 'implementation', 'delivery', 'status', 'design'),
    'production': ('production',), 'reports': ('reports',), 'access': ('access', 'release'),
    'automation': ('sync', 'schedule'), 'business': ('leads', 'proposal'),
    'personal': ('profile', 'usage', 'finance'), 'metrics': ('metrics',),
}
EVALUATORS = {kind: group for group, kinds in GROUPS.items() if group != 'engineering' for kind in kinds}
DEFAULTS = dict(enabled=True, adaptive=False, gate=False, groups=list(GROUPS), browser='default', timezone='UTC', lines=1,
                country='', excluded_countries=[], excluded_companies=[], excluded_employers=[],
                portals=[], roles=[], environments=['local'])


def _file():
    return paths.path('state', 'workflow-preferences.json')


def _git(cwd, *args):
    return subprocess.run(['git', '-C', cwd, *args], check=True, capture_output=True,
                          timeout=3).stdout


def project(cwd):
    """Trust a canonical checkout, including only worktrees registered by that repo."""
    if not cwd or not os.path.isabs(cwd) or not os.path.isdir(cwd):
        raise ValueError('expected an existing workspace')
    root = os.path.realpath(cwd)
    while not os.path.lexists(os.path.join(root, '.git')):
        if root == os.path.dirname(root):
            return sha256(os.fsencode('local:' + os.path.realpath(cwd))).hexdigest()
        root = os.path.dirname(root)
    common = os.fsdecode(_git(root, 'rev-parse', '--git-common-dir')).strip()
    common = os.path.realpath(os.path.join(root, common))
    registered = _git(root, 'worktree', 'list', '--porcelain', '-z').split(b'\0')
    if not any(os.path.realpath(os.fsdecode(row[9:])) == root for row in registered if row.startswith(b'worktree ')):
        raise ValueError('unregistered checkout')
    return sha256(os.fsencode('git:' + common)).hexdigest()


def validate(values):
    if not isinstance(values, dict) or values.keys() - DEFAULTS.keys():
        raise ValueError('unknown workflow setting')
    for key, value in values.items():
        if type(value) is not type(DEFAULTS[key]):
            raise ValueError('incorrect type for ' + key)
        for label in value if isinstance(value, list) else [value]:
            if isinstance(label, str) and (text.injection_hit(label) or text.redact(label) != label):
                raise ValueError('use non-sensitive labels only')
        if isinstance(value, list):
            if len(value) > 32 or any(not isinstance(v, str) or not re.fullmatch(
                    r"[\w][\w .&'()-]{0,63}", v) for v in value) or len(set(value)) != len(value):
                raise ValueError('invalid list for ' + key)
            if key == 'groups' and set(value) - GROUPS.keys():
                raise ValueError('unknown workflow group')
        elif key == 'timezone':
            from zoneinfo import ZoneInfo
            try:
                ZoneInfo(value)
            except (ValueError, KeyError):
                if value != 'UTC':
                    raise ValueError('unknown timezone or no local timezone database') from None
        elif key == 'lines' and value not in (1, 2):
            raise ValueError('choose one or two lines per ticket')
        elif key in ('browser', 'country') and not re.fullmatch(r'[\w .-]{0,48}', value):
            raise ValueError('invalid ' + key)
    return values


def profiles():
    local.session_file('codex', 'workflow')  # reject linked state directories
    try:
        data = local.read_object(_file(), LIMIT, no_links=True)
    except FileNotFoundError:
        return {}
    if set(data) != {'version', 'projects'} or data['version'] != 1 or not isinstance(data['projects'], dict):
        raise ValueError('invalid workflow preferences')
    for key, entry in data['projects'].items():
        if not re.fullmatch('[a-f0-9]{64}', key) or not isinstance(entry, dict) or set(entry) != {'current', 'previous'}:
            raise ValueError('invalid project preferences')
        validate(entry['current'])
        if entry['previous'] is not None:
            validate(entry['previous'])
    return data['projects']


def get(cwd):
    rows = profiles()
    if rows:
        key = project(cwd)
        if key in rows:
            return dict(DEFAULTS, **rows[key]['current'], project=key)
    return {}


def update(key, action, changes=None, apply=True):
    rows = profiles()
    if apply:
        store.ensure_dir(paths.path('state'))
    from contextlib import nullcontext
    with filelock.exclusive(_file() + '.lock') if apply else nullcontext():
        if apply:
            rows = profiles()
        previous = rows.get(key, {}).get('current')
        if previous is None and action != 'setup':
            raise ValueError('no workflow profile for this project')
        if action == 'undo':
            current = rows[key]['previous']
        elif action == 'forget':
            current = None
        else:
            current = dict(previous or {}, **validate(changes or {}))
            if action == 'format' and (not previous.get('enabled') or 'reports' not in previous.get('groups', GROUPS)):
                raise ValueError('reporting is disabled')
            current['enabled'] = action != 'disable'
            size = 1
            for field in ('roles', 'portals', 'environments'):
                size *= max(1, len(current.get(field, [])))
            if size > 256:
                raise ValueError('limit the matrix to 256 combinations')
        if current is None:
            rows.pop(key, None)
        elif current != previous:
            rows[key] = dict(current=current, previous=previous)
        if apply:
            if os.path.exists(paths.path('.git')):
                _git(paths.home(), 'check-ignore', '-q', 'state/workflow-preferences.json')
            record = dict(version=1, projects=rows)
            if len(json.dumps(record, indent=1, ensure_ascii=False).encode()) > LIMIT:
                raise ValueError('workflow preferences too large')
            store.write_json(_file(), record)
        return dict(applied=apply, project=key, settings=dict(DEFAULTS, **current) if current is not None else None)


def read_input():
    raw = sys.stdin.buffer.read(1024 * 1024 + 1)
    if len(raw) > 1024 * 1024:
        raise ValueError('input exceeds 1 MiB')
    try:
        value = json.loads(raw.decode(), object_pairs_hook=local._unique, parse_constant=local._invalid_constant)
    except (ValueError, RecursionError):
        raise ValueError('expected one valid JSON object on stdin') from None
    if not isinstance(value, dict):
        raise ValueError('expected one JSON object')
    return value


def weekly():
    if not os.path.lexists(_file()) or not automatic.enabled({}):
        return ''
    from honey import workflow_outcomes
    return workflow_outcomes.weekly([key for key, entry in profiles().items()
                                     if entry['current'].get('enabled') and
                                     'metrics' in entry['current'].get('groups', GROUPS)])


def _module(kind):
    if kind in ('sync', 'schedule', 'metrics'):
        from honey import workflow_outcomes as module
    elif kind in ('production', 'reports', 'access', 'release'):
        from honey import workflow_operations as module
    else:
        from honey import workflow_business as module
    return module


def main(argv):
    parser = argparse.ArgumentParser(prog='honey workflows')
    sub = parser.add_subparsers(dest='action', required=True)
    for name in ('setup', 'status', 'undo', 'disable', 'forget'):
        p = sub.add_parser(name)
        p.add_argument('--json', action='store_true', help='JSON is the default')
        if name == 'setup':
            p.add_argument('--apply', action='store_true', help='save the previewed project preferences')
            p.add_argument('--input', choices=['-'], help='read settings as JSON on stdin')
    sub.add_parser('gate', help='preflight optional work from stdin before launching')
    for name in ('evaluate', 'help'):
        p = sub.add_parser(name)
        p.add_argument('kind', choices=sorted(EVALUATORS) + (['handoff'] if name == 'help' else []))
        p.add_argument('--json', action='store_true', help='evaluations always return JSON')
    a = parser.parse_args(argv)
    try:
        cwd = os.getcwd()
        if a.action == 'help':
            name = _module(a.kind).__name__.split('_')[-1]
            guide = 'workflows.md' if a.kind == 'handoff' else f'workflow-{name}.md'
            with open(os.path.join(paths.REPO, 'docs', guide), encoding='utf8') as f:
                print(f.read())
            return 0
        if a.action == 'gate':
            from honey import workflow_outcomes
            settings = get(cwd)
            active = bool(settings.get('enabled') and settings['gate']
                          and 'automation' in settings['groups'] and automatic.enabled({}))
            result = workflow_outcomes.gate(read_input(), active)
            print(json.dumps(result))
            return 0 if result['decision'] == 'allow' else 3
        if a.action == 'evaluate':
            settings = get(cwd)
            if not (settings.get('enabled') and automatic.enabled({}) and EVALUATORS[a.kind] in settings['groups']):
                raise ValueError('workflow disabled for this project')
            result = _module(a.kind).evaluate(a.kind, read_input(), settings)
        elif a.action == 'status':
            settings = get(cwd)
            result = dict(enabled=bool(settings.get('enabled') and automatic.enabled({})), settings=settings,
                          disable='honey workflows disable', coverage='Check honey status for host coverage')
        elif a.action == 'setup':
            result = update(project(cwd), 'setup', read_input() if a.input else {}, a.apply)
        else:
            key = project(cwd)
            if a.action == 'forget':
                from honey import workflow_outcomes
                workflow_outcomes.clear(key)
            result = update(key, a.action)
        print(json.dumps(result, indent=2, allow_nan=False))
        return 0
    except (ValueError, OSError, subprocess.SubprocessError, OverflowError, RecursionError) as exc:
        parser.exit(2, 'honey workflows: ' + (str(exc) if isinstance(exc, ValueError)
                                             else 'could not process local workflow data') + '\n')
