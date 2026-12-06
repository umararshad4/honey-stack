"""Compare bounded local acceptance reports by behavior, with explicit ties."""
import argparse
import itertools
import json
import math
import sys

from honey import local

MAX_BYTES = 2 * 1024 * 1024
STATUSES = ('passed', 'failed', 'skipped')


def _string(obj, key):
    value = obj.get(key)
    if not isinstance(value, str) or not value.strip():
        raise ValueError(f'{key} must be nonempty text')
    return value


def load(path):
    data = local.read_object(path, MAX_BYTES)
    if type(data.get('schema_version')) is not int or data['schema_version'] != 1:
        raise ValueError('unsupported schema_version (expected integer 1)')
    for field in ('name', 'task', 'baseline', 'model'):
        _string(data, field)
    if type(data.get('delusional')) is not bool:
        raise ValueError('delusional must be a boolean')
    elapsed = data.get('elapsed_seconds')
    if type(elapsed) not in (float, int) or elapsed < 0 or (type(elapsed) is float and not math.isfinite(elapsed)):
        raise ValueError('elapsed_seconds must be a finite nonnegative number')
    checks = data.get('checks')
    if not isinstance(checks, list) or not checks:
        raise ValueError('checks must be a nonempty list')
    ids = set()
    counts = dict.fromkeys(STATUSES, 0)
    for check in checks:
        if not isinstance(check, dict) or check.get('status') not in STATUSES:
            raise ValueError('each check requires an id and a passed, failed or skipped status')
        ident = _string(check, 'id')
        if ident in ids:
            raise ValueError('duplicate check id')
        ids.add(ident)
        counts[check['status']] += 1
    condition = (data['task'], data['baseline'], data['delusional'], ids)
    row = dict(name=data['name'], model=data['model'], elapsed_seconds=elapsed, **counts)
    return condition, row


def _score(row):
    return row['failed'], row['skipped'], -row['passed']


def compare(files):
    if not 2 <= len(files) <= 20:
        raise ValueError('supply 2–20 local JSON report files')
    rows, names, reference = [], set(), None
    for path in files:
        try:
            condition, row = load(path)
            if reference is None:
                reference = condition
            elif reference != condition:
                raise ValueError('reports must share task, baseline, Delusional setting and check IDs')
            if row['name'] in names:
                raise ValueError('duplicate report name')
        except (ValueError, OSError) as exc:
            raise ValueError(f'{ascii(path)}: {exc}') from exc
        names.add(row['name'])
        rows.append(row)
    rows.sort(key=lambda row: (_score(row), row['name']))
    rank, ties = 1, []
    for _, members in itertools.groupby(rows, key=_score):
        group = list(members)
        for row in group:
            row['rank'] = rank
        if len(group) > 1:
            ties.append([row['name'] for row in group])
        rank += len(group)
    best = rows[0]
    winner = best['name'] if rows[1]['rank'] != 1 and not (best['failed'] or best['skipped']) else None
    limits = ['Reports declare outcomes. The comparison does not independently verify execution.',
              'All reports share one Delusional condition. Mode effects cannot be inferred. Elapsed time does not break ties.']
    if len({row['model'] for row in rows}) > 1:
        limits.append('Models differ across runs, which limits causal comparisons.')
    return {'comparable': True, 'task': reference[0], 'baseline': reference[1], 'delusional': reference[2],
            'ranking': rows, 'ties': ties, 'winner': winner, 'limitations': limits}


def main(argv):
    parser = argparse.ArgumentParser(prog='honey experiment', description=__doc__)
    commands = parser.add_subparsers(dest='action', required=True)
    command = commands.add_parser('compare', help='rank 2–20 local JSON reports')
    command.add_argument('files', nargs='+', metavar='FILE')
    command.add_argument('--json', action='store_true')
    args = parser.parse_args(argv)
    try:
        result = compare(args.files)
    except ValueError as exc:
        print(f'honey experiment compare: {exc}', file=sys.stderr)
        return 2
    if args.json:
        print(json.dumps(result, indent=2))
    else:
        print('Rank  Passed  Failed  Skipped  Report (model)')
        for row in result['ranking']:
            print(f"{row['rank']:>4}  {row['passed']:>6}  {row['failed']:>6}  {row['skipped']:>7}  "
                  f"{ascii(row['name'])} ({ascii(row['model'])})")
        print('Winner: ' + (ascii(result['winner']) if result['winner'] is not None else 'none'))
        print('\n'.join(result['limitations']))
    return 0
