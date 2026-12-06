#!/usr/bin/env python3
"""Frozen v2 CLI acceptance. Runs only in temporary Honey state; no model or network calls.

python3 evals/v2/acceptance.py --name NAME --model MODEL --baseline SHA --output REPORT
Use --repo PATH to independently check another candidate without changing this harness.
"""
from __future__ import annotations

import argparse
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time


class Probe:
    def __init__(self, repo, root):
        self.repo, self.root = repo, root
        self.home = root / 'honey'
        self.workspace = root / 'project'
        self.workspace.mkdir()
        self.env = dict(os.environ, HONEY_HOME=str(self.home), CODEX_HOME=str(root / 'codex'),
                        CLAUDE_CONFIG_DIR=str(root / 'claude'), HONEY_AGENTS_DIR=str(root / 'agents'),
                        HONEY_NO_AUTOUPDATE='1', HONEY_DISABLE='1', PYTHONDONTWRITEBYTECODE='1',
                        PYTHONPATH=str(repo))
        self.env.pop('RSI_CHILD', None)

    def cli(self, *args, code=0):
        result = subprocess.run([sys.executable, str(self.repo / 'bin/honey'), *args], cwd=self.workspace,
                                env=self.env, capture_output=True, text=True, encoding='utf-8', timeout=30)
        assert result.returncode == code, (result.returncode, result.stdout[-500:], result.stderr[-500:])
        assert 'Traceback' not in result.stderr, result.stderr
        return result.stdout

    def status(self, session='source'):
        return json.loads(self.cli('status', '--session', session, '--json'))

    def task(self, action, *args, session='source', code=0):
        return self.cli('task', action, '--session', session, '--cwd', str(self.workspace), *args, code=code)

    def setup_task(self):
        return json.loads(self.task('set', '--mode', 'execute', '--operation', 'code', '--check', 'tests',
                                    '--constraint', 'Preserve the public API', '--constraint', 'Windows still needs validation'))

    def state_path(self, session='source'):
        return self.home / 'state' / 'sessions' / ('codex-' + session + '.json')

    def seed(self, state, session='source'):
        path = self.state_path(session)
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps(state), encoding='utf-8')

    def snapshot(self):
        return {str(p.relative_to(self.root)): p.read_bytes() for p in self.root.rglob('*') if p.is_file()}

    def checkpoint(self):
        self.setup_task()
        return self.task('checkpoint', '--name', 'first', '--json')

    def report(self, name='one', status='passed', model='fixture-model'):
        return dict(schema_version=1, name=name, task='fixture', baseline='common-baseline', model=model,
                    delusional=True, elapsed_seconds=1.0, checks=[dict(id='behavior', status=status)])

    def compare(self, reports, code=0):
        files = []
        for n, report in enumerate(reports):
            path = self.root / ('report-' + str(n) + '.json')
            path.write_text(json.dumps(report), encoding='utf-8')
            files.append(str(path))
        result = self.cli('experiment', 'compare', *files, '--json', code=code)
        return json.loads(result) if code == 0 else result


def status_schema(p):
    r = p.status()
    assert {'version', 'agent', 'session_id', 'mode', 'delusional', 'health', 'task', 'missing_checks', 'next_actions'} <= set(r), r
    assert r['agent'] == 'codex' and r['session_id'] == 'source' and r['mode'] == 'direct'
    assert r['health']['delivery'] != 'observed' and not r['health']['healthy']
    assert isinstance(r['next_actions'], list) and r['next_actions'], r


def status_readonly(p):
    before = p.snapshot()
    p.status()
    p.cli('status', '--session', 'source')
    assert p.snapshot() == before, 'read-only status wrote local files'


def status_isolation(p):
    p.seed({'mode': 'explain', 'delusional': True}, session='other')
    assert p.status('other')['delusional'] is True
    assert p.status()['delusional'] is False
    assert p.status('other')['mode'] == 'explain'


def status_malformed(p):
    p.seed(['malformed-state'])
    assert p.status()['health']['delivery'] != 'observed'
    p.state_path().write_text('{broken', encoding='utf-8')
    assert p.status()['health']['healthy'] is False


def mode_controls(p):
    for action, expected in [('on', True), ('status', True), ('off', False)]:
        r = json.loads(p.cli('delusional', action, '--session', 'source', '--json'))
        assert r['delusional'] is expected and r['session_id'] == 'source', r
        assert p.status()['delusional'] is expected
        assert p.status()['health']['delivery'] != 'observed', 'mode control fabricated delivery'
    assert p.status('other')['delusional'] is False


def mode_status_readonly(p):
    before = p.snapshot()
    p.cli('delusional', 'status', '--session', 'missing', '--json')
    assert p.snapshot() == before


def task_constraints(p):
    r = p.setup_task()
    assert r['task']['constraints'] == ['Preserve the public API', 'Windows still needs validation'], r
    p.task('set', '--mode', 'execute', '--constraint', '', code=2)
    p.task('set', '--mode', 'execute', '--constraint', 'x' * 301, code=2)
    p.task('set', '--mode', 'execute', *sum((['--constraint', str(n)] for n in range(13)), []), code=2)


def constraint_recall(p):
    p.setup_task()
    result = subprocess.run([sys.executable, '-c',
        'import json,os; from honey import recall; from pathlib import Path; '
        's=json.loads((Path(os.environ["HONEY_HOME"])/"state/sessions/codex-source.json").read_text()); '
        'print(recall.block(s))'], cwd=p.repo, env=p.env, capture_output=True, text=True, encoding='utf-8', timeout=15)
    assert result.returncode == 0, result.stderr
    assert 'Preserve the public API' in result.stdout and 'Windows still needs validation' in result.stdout


def checkpoint_roundtrip(p):
    p.checkpoint()
    listing = json.loads(p.task('checkpoints', '--json'))
    assert any(c['name'] == 'first' for c in listing['checkpoints']), listing
    r = json.loads(p.task('resume', '--name', 'first', '--json', session='destination'))
    assert r['task']['constraints'] == ['Preserve the public API', 'Windows still needs validation']
    assert r['task']['cwd'] == str(p.workspace) and r['missing_checks'] == ['tests'], r


def checkpoint_clears_proof(p):
    p.setup_task()
    state = json.loads(p.state_path().read_text(encoding='utf-8'))
    old = state['task']['id']
    state['task'].update(approved_actions=['deploy'], evidence={'tests': {'success': True, 'mutation': 0}},
                         calls=[{'command': 'do-not-copy-command'}], seen_calls=['old'],
                         check_outcomes={'old': 'passed'})
    p.seed(state)
    p.task('checkpoint', '--name', 'first', '--json')
    r = json.loads(p.task('resume', '--name', 'first', '--json', session='destination'))
    task = r['task']
    assert task['id'] != old and not task['evidence'] and not task['calls']
    assert not task['approved_actions'] and not task['seen_calls'] and not task['check_outcomes'], task
    assert r['missing_checks'] == ['tests'], r


def checkpoint_errors(p):
    p.checkpoint()
    p.task('checkpoint', '--name', 'first', code=2)
    p.task('checkpoint', '--name', '../escape', code=2)
    p.task('resume', '--name', 'missing', code=2)


def checkpoint_workspace(p):
    p.checkpoint()
    p.setup_task()
    before = p.state_path().read_bytes()
    other = p.root / 'other-workspace'
    other.mkdir()
    p.cli('task', 'resume', '--session', 'source', '--cwd', str(other), '--name', 'first', code=2)
    assert p.state_path().read_bytes() == before, 'failed resume changed active task'


def checkpoint_corrupt(p):
    p.checkpoint()
    before = p.state_path().read_bytes()
    files = [f for f in p.home.rglob('*.json') if 'sessions' not in f.parts]
    assert files, 'no checkpoint found'
    for path in files:
        path.write_text('{bad-json', encoding='utf-8')
    p.task('resume', '--name', 'first', code=2)
    assert p.state_path().read_bytes() == before


def handoff(p):
    p.setup_task()
    before = p.snapshot()
    body = p.task('handoff')
    r = json.loads(p.task('handoff', '--json'))
    assert 'Preserve the public API' in body and 'tests' in body and 'Windows' in body, body
    assert 'Preserve the public API' in r['constraints'] and 'tests' in r['missing_checks'], r
    assert p.snapshot() == before, 'handoff changed local state'


def redaction(p):
    secret = 'sk-' + 's' * 30  # synthetic fixture, never a credential
    p.task('set', '--mode', 'execute', '--constraint', 'Do not expose ' + secret)
    body = p.task('handoff')
    assert secret not in body and secret not in p.state_path().read_text(encoding='utf-8')


def handoff_empty(p):
    p.task('handoff', code=2)


def compare_tie(p):
    one, two = p.report(), p.report('two')
    two['elapsed_seconds'] = 0.001
    r = p.compare([one, two])
    assert r['comparable'] is True and r['winner'] is None and len(r['ranking']) == 2, r
    assert r['limitations'] and all(row['passed'] == 1 for row in r['ranking']), r


def compare_winner(p):
    r = p.compare([p.report(), p.report('two', 'failed'), p.report('three', 'skipped')])
    assert r['winner'] == 'one' and r['ranking'][0]['name'] == 'one', r
    assert {row['name']: (row['passed'], row['failed'], row['skipped']) for row in r['ranking']} == {
        'one': (1, 0, 0), 'two': (0, 1, 0), 'three': (0, 0, 1)}, r


def compare_incompatible(p):
    for key, value in [('task', 'different'), ('baseline', 'different'), ('delusional', False)]:
        other = p.report('two')
        other[key] = value
        p.compare([p.report(), other], code=2)
    other = p.report('two')
    other['checks'][0]['id'] = 'different'
    p.compare([p.report(), other], code=2)


def compare_invalid(p):
    for key, value in [('elapsed_seconds', -1), ('elapsed_seconds', float('nan')),
                       ('elapsed_seconds', True), ('delusional', 'yes'), ('schema_version', 99)]:
        other = p.report('two')
        other[key] = value
        p.compare([p.report(), other], code=2)
    other = p.report('two')
    other['checks'].append(dict(other['checks'][0]))
    p.compare([p.report(), other], code=2)
    p.compare([p.report(), p.report()], code=2)


def compare_different_models(p):
    r = p.compare([p.report(), p.report('two', model='other-model')])
    assert r['winner'] is None and r['limitations'], r


CASES = [status_schema, status_readonly, status_isolation, status_malformed, mode_controls,
         mode_status_readonly, task_constraints, constraint_recall, checkpoint_roundtrip,
         checkpoint_clears_proof, checkpoint_errors, checkpoint_workspace, checkpoint_corrupt,
         handoff, redaction, handoff_empty, compare_tie, compare_winner, compare_incompatible,
         compare_invalid, compare_different_models]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--repo', type=Path, default=Path(__file__).resolve().parents[2])
    parser.add_argument('--name', required=True)
    parser.add_argument('--model', required=True)
    parser.add_argument('--baseline', required=True)
    parser.add_argument('--output', type=Path, required=True)
    args = parser.parse_args()
    start, checks = time.monotonic(), []
    for case in CASES:
        with tempfile.TemporaryDirectory(prefix='honey-v2-') as folder:
            probe = Probe(args.repo.resolve(), Path(folder))
            try:
                case(probe)
                check = dict(id=case.__name__, status='passed')
            except Exception as exc:
                check = dict(id=case.__name__, status='failed', detail=str(exc)[:2000])
            checks.append(check)
            print(check['status'] + ' ' + check['id'] + (': ' + check['detail'] if 'detail' in check else ''), flush=True)
    report = dict(schema_version=1, name=args.name, task='honey-v2-workflow', baseline=args.baseline,
                  model=args.model, delusional=True, elapsed_seconds=round(time.monotonic() - start, 3), checks=checks)
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(report, indent=2) + '\n', encoding='utf-8')
    passed = sum(check['status'] == 'passed' for check in checks)
    print(str(passed) + '/' + str(len(checks)) + ' acceptance checks passed')
    return 0 if passed == len(checks) else 1


if __name__ == '__main__':
    raise SystemExit(main())
