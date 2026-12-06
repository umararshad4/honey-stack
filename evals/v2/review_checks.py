#!/usr/bin/env python3
"""Additional parent review probes, separate from the frozen implementation acceptance.

All state and damaged fixtures live in temporary directories. No model or network calls are made.
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import time

from acceptance import Probe


def checkpoint_file(probe):
    files = [file for file in probe.home.rglob('*.json') if 'sessions' not in file.parts]
    assert len(files) == 1, files
    return files[0]


def change_checkpoint(probe, key, value):
    probe.checkpoint()
    file = checkpoint_file(probe)
    record = json.loads(file.read_text(encoding='utf-8'))
    scope = record.get('task', record.get('scope'))
    assert isinstance(scope, dict), 'review fixture cannot locate checkpoint scope'
    scope[key] = value
    file.write_text(json.dumps(record), encoding='utf-8')


def malformed_checkpoint_operation(probe):
    change_checkpoint(probe, 'operation', [])
    before = probe.state_path().read_bytes()
    probe.task('resume', '--name', 'first', code=2)
    assert probe.state_path().read_bytes() == before


def no_check_execution_checkpoint(probe):
    change_checkpoint(probe, 'checks', [])
    probe.task('resume', '--name', 'first', code=2)


def malformed_handoff_constraints(probe):
    probe.setup_task()
    state = json.loads(probe.state_path().read_text(encoding='utf-8'))
    state['task']['constraints'] = 42
    probe.seed(state)
    probe.task('handoff', code=2)


def huge_integer_elapsed(probe):
    other = probe.report('two')
    other['elapsed_seconds'] = 10 ** 400
    files = []
    for n, report in enumerate((probe.report(), other)):
        file = probe.root / ('large-time-' + str(n) + '.json')
        file.write_text(json.dumps(report), encoding='utf-8')
        files.append(str(file))
    result = subprocess.run([sys.executable, str(probe.repo / 'bin/honey'), 'experiment', 'compare',
                             *files, '--json'], cwd=probe.workspace, env=probe.env,
                            text=True, capture_output=True, encoding='utf-8', timeout=15)
    assert 'Traceback' not in result.stderr, result.stderr
    assert result.returncode in (0, 2), (result.returncode, result.stderr)
    if result.returncode == 2:
        assert result.stderr.strip() and not result.stdout.strip(), 'invalid timing must produce a useful error'
    else:
        view = json.loads(result.stdout)
        row = next(row for row in view['ranking'] if row['name'] == 'two')
        assert row['elapsed_seconds'] == 10 ** 400 and view['winner'] is None, 'finite integer timing was corrupted'


def symlink_checkpoint_directory(probe):
    probe.checkpoint()
    directory = checkpoint_file(probe).parent
    outside = probe.root / 'outside-checkpoints'
    directory.rename(outside)
    directory.symlink_to(outside, target_is_directory=True)
    before = probe.state_path().read_bytes()
    probe.task('resume', '--name', 'first', code=2)
    assert probe.state_path().read_bytes() == before


def invalid_task_session(probe):
    probe.setup_task()
    before = probe.state_path().read_bytes()
    probe.task('set', '--mode', 'execute', session='so/urce', code=2)
    assert probe.state_path().read_bytes() == before


def constraints_in_long_recall(probe):
    probe.setup_task()
    state = json.loads(probe.state_path().read_text(encoding='utf-8'))
    state['standing'] = ['standing ' + str(n) + ': ' + 's' * 200 for n in range(8)]
    state['guide'] = 'g' * 900
    probe.seed(state)
    code = ('import json,os; from pathlib import Path; from honey import recall; '
            's=json.loads((Path(os.environ["HONEY_HOME"])/"state/sessions/codex-source.json").read_text()); '
            'print(recall.block(s,"previous ask\\n"*80))')
    result = subprocess.run([sys.executable, '-c', code], cwd=probe.repo, env=probe.env,
                            text=True, capture_output=True, encoding='utf-8', timeout=15)
    assert result.returncode == 0, result.stderr
    assert 'Preserve the public API' in result.stdout, 'API constraint absent from long compaction recall'
    assert 'Windows still needs validation' in result.stdout, 'Windows constraint absent from long compaction recall'


def malformed_rsi_queue(probe):
    queue = probe.home / 'proposals'
    queue.mkdir(parents=True)
    (queue / 'p-corrupt.json').write_text('[' * 5000, encoding='utf-8')
    probe.status()


HARDENING = (malformed_checkpoint_operation, no_check_execution_checkpoint, malformed_handoff_constraints,
             huge_integer_elapsed, symlink_checkpoint_directory, invalid_task_session)
CONTEXT = (constraints_in_long_recall, malformed_rsi_queue)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--repo', type=Path, required=True)
    parser.add_argument('--name', required=True)
    parser.add_argument('--model', required=True)
    parser.add_argument('--baseline', required=True)
    parser.add_argument('--group', choices=('hardening', 'context', 'all'), default='all')
    parser.add_argument('--output', type=Path, required=True)
    args = parser.parse_args()
    cases = HARDENING if args.group == 'hardening' else CONTEXT if args.group == 'context' else HARDENING + CONTEXT
    start, checks = time.monotonic(), []
    for case in cases:
        with tempfile.TemporaryDirectory(prefix='honey-v2-review-') as folder:
            probe = Probe(args.repo.resolve(), Path(folder))
            try:
                case(probe)
                check = {'id': case.__name__, 'status': 'passed'}
            except Exception as exc:
                check = {'id': case.__name__, 'status': 'failed', 'detail': str(exc)[:2000]}
            checks.append(check)
            print(json.dumps(check), flush=True)
    report = {'schema_version': 1, 'name': args.name, 'model': args.model, 'baseline': args.baseline,
              'task': 'honey-v2-review-' + args.group, 'delusional': True,
              'elapsed_seconds': round(time.monotonic() - start, 3), 'checks': checks}
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(report, indent=2) + '\n', encoding='utf-8')
    return int(any(check['status'] == 'failed' for check in checks))


if __name__ == '__main__':
    raise SystemExit(main())
