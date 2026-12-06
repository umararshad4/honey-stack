"""Portable task scope and redacted read-only views. Never serialize an entire session."""
import os

from honey import local, tasks
from honey.rsi import text

FIELDS = {'request', 'mode', 'operation', 'read_only', 'checks', 'targets', 'constraints'}


def _strings(value, count, length):
    return isinstance(value, list) and len(value) <= count and all(
        isinstance(item, str) and 0 < len(item) <= length and '\x00' not in item for item in value)


def validate(scope):
    if not isinstance(scope, dict) or set(scope) != FIELDS:
        raise ValueError('invalid task scope fields')
    if scope['mode'] not in ('inspect', 'execute') or scope['operation'] not in tuple(tasks.CHECKS):
        raise ValueError('invalid task mode or operation')
    if type(scope['read_only']) is not bool or (scope['read_only'] and scope['mode'] == 'execute'):
        raise ValueError('invalid read-only task setting')
    if not isinstance(scope['request'], str) or len(scope['request']) > 300:
        raise ValueError('invalid task request')
    if not _strings(scope['targets'], 20, 4096) or not all(os.path.isabs(t) for t in scope['targets']):
        raise ValueError('invalid task target paths')
    checks = scope['checks']
    if (not _strings(checks, 12, 40) or not all(tasks.NAME.fullmatch(c) for c in checks)
            or (scope['mode'] == 'execute') != bool(checks)):
        raise ValueError('invalid required task checks')
    return dict(scope, request=text.redact(scope['request']), constraints=tasks.constraints(scope['constraints']))


def from_task(task):
    if not isinstance(task, dict):
        raise ValueError('no active task. Use honey task set first')
    scope = {field: task.get(field) for field in sorted(FIELDS)}
    scope['constraints'] = task.get('constraints', [])
    scope['read_only'] = task.get('read_only', task.get('mode') == 'inspect')
    return validate(scope)


def handoff(state):
    task = state.get('task')
    scope = from_task(task)
    if not isinstance(task.get('cwd'), str) or not os.path.isabs(task['cwd']):
        raise ValueError('invalid task workspace')
    pending = tasks.missing(state)
    checks = list(dict.fromkeys(scope['checks'] + pending))
    return dict(scope, workspace=local.display_path(task['cwd']), targets=[local.display_path(t) for t in scope['targets']],
                checks=[text.redact(name) for name in scope['checks']],
                missing_checks=[text.redact(name) for name in pending],
                check_status=[{'name': text.redact(name), 'status': 'missing' if name in pending else 'fresh'}
                              for name in checks],
                limits=['Fresh describes evidence Honey can observe in this session. Unobserved edits can invalidate it.',
                        'Recheck after resuming. Recorded scope grants no permissions.'])


def markdown(view):
    lines = ['# Task handoff', '']
    for heading, rows in [('Request', [view['request'] or '(No request recorded)']),
                          ('Workspace', [view['workspace']]), ('Mode', [view['mode']]),
                          ('Constraints', view['constraints']), ('Targets', view['targets']),
                          ('Checks', [r['name'] + ' — ' + r['status'] for r in view['check_status']]),
                          ('Limits', view['limits'])]:
        lines.extend(['## ' + heading, ''])
        # Render recorded text as literals, including newlines, links and Markdown headings.
        for row in rows or ['None recorded']:
            lines.extend('    ' + part for part in row.splitlines())
        lines.append('')
    return '\n'.join(lines)
