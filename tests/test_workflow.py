"""Local workflow CLI contracts, exercised with isolated session and workspace state."""
from concurrent.futures import ThreadPoolExecutor
import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

from helpers import REPO
from honey import recall


class Workflow(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name).resolve()
        self.home = self.root / 'honey'
        self.env = dict(os.environ, HONEY_HOME=str(self.home), CODEX_HOME=str(self.root / 'codex'),
                        CLAUDE_CONFIG_DIR=str(self.root / 'claude'), CODEX_THREAD_ID='source')

    def invoke(self, *args, code=0, raw=False):
        proc = subprocess.run([sys.executable, os.path.join(REPO, 'bin', 'honey'), *args],
                              cwd=self.root, env=self.env, capture_output=True, text=True, encoding='utf-8',
                              timeout=10)
        self.assertEqual(proc.returncode, code, proc.stderr)
        self.assertNotIn('Traceback', proc.stderr)
        if code:
            self.assertTrue(proc.stderr.strip())
            return proc.stderr
        return proc.stdout if raw else json.loads(proc.stdout)

    def session(self, name='source'):
        return self.home / 'state' / 'sessions' / ('codex-' + name + '.json')

    def test_mode_changes_are_scoped_preserve_other_keys_and_fail_closed(self):
        self.session().parent.mkdir(parents=True)
        self.session().write_text('{"mode":"explain","custom":42}', encoding='utf-8')
        self.invoke('delusional', 'on', '--json')
        self.assertEqual(json.loads(self.session().read_text(encoding='utf-8')),
                         {'mode': 'explain', 'custom': 42, 'delusional': True})
        self.assertFalse(self.invoke('delusional', 'status', '--agent', 'claude',
                                     '--session', 'source', '--json')['delusional'])
        self.invoke('delusional', 'off', '--session', '../source', code=2)
        self.session().write_bytes(b'{truncated')
        self.invoke('delusional', 'off', code=2)
        self.assertEqual(self.session().read_bytes(), b'{truncated')

    def test_checkpoint_ignores_new_evidence_fields_and_revalidates_before_replacing(self):
        self.invoke('task', 'set', '--mode', 'execute', '--target', 'one', '--check', 'tests')
        state = json.loads(self.session().read_bytes())
        old = state['task']['id']
        state['task'].update(unexpected_private='PRIVATE_RUNTIME_DETAIL', approved_actions=['deploy'])
        self.session().write_text(json.dumps(state), encoding='utf-8')
        self.invoke('task', 'checkpoint', '--name', 'first', '--json')
        checkpoint, = [p for p in self.home.rglob('*.json') if p != self.session()]
        self.assertNotIn('PRIVATE_RUNTIME_DETAIL', checkpoint.read_text(encoding='utf-8'))
        self.assertNotIn('deploy', checkpoint.read_text(encoding='utf-8'))
        resumed = self.invoke('task', 'resume', '--session', 'other', '--name', 'first', '--json')
        self.assertNotEqual(resumed['task']['id'], old)
        self.assertEqual(resumed['task']['targets'], [str(self.root / 'one')])
        self.assertEqual(resumed['missing_checks'], ['tests'])
        original = self.session('other').read_bytes()
        payload = json.loads(checkpoint.read_bytes())
        for change in ({'schema_version': True}, {'schema_version': 2}, {'approved_actions': ['push']}):
            checkpoint.write_text(json.dumps(dict(payload, **change)), encoding='utf-8')
            self.invoke('task', 'resume', '--session', 'other', '--name', 'first', code=2)
            self.assertEqual(self.session('other').read_bytes(), original)

    def test_handoff_rechecks_live_targets_and_omits_tool_text(self):
        target = self.root / 'result.txt'
        target.touch()
        self.invoke('task', 'set', '--mode', 'execute', '--check', 'output', '--target', str(target))
        self.invoke('task', 'verify', '--check', 'output', '--present', str(target))
        state = json.loads(self.session().read_bytes())
        state['task']['calls'] = [{'command': 'private unrelated shell input'}]
        self.session().write_text(json.dumps(state), encoding='utf-8')
        fresh = self.invoke('task', 'handoff', '--json')
        self.assertEqual(fresh['missing_checks'], [])
        self.assertNotIn('private unrelated', json.dumps(fresh))
        target.unlink()
        missing = self.invoke('task', 'handoff', '--json')
        self.assertEqual(missing['missing_checks'], ['output'])
        self.assertIn('missing', self.invoke('task', 'handoff', raw=True).lower())

    def test_status_problems_are_actionable_and_never_borrow_codex_for_claude(self):
        self.invoke('delusional', 'on', '--json')
        self.env.pop('CLAUDE_SESSION_ID', None)
        other = self.invoke('status', '--agent', 'claude', '--json')
        self.assertIsNone(other['session_id'])
        self.assertFalse(other['delusional'])
        self.assertTrue(other['next_actions'])
        self.session().write_text('{"task":{"mode":"execute","evidence":[]}}', encoding='utf-8')
        bad = self.invoke('status', '--json')
        self.assertIsNone(bad['task'])
        self.assertFalse(bad['health']['healthy'])
        self.assertIn('task', ' '.join(bad['next_actions']).lower())

    def test_concurrent_saves_publish_one_complete_immutable_record(self):
        for session in ('red', 'blue'):
            self.invoke('task', 'set', '--session', session, '--mode', 'inspect', '--constraint', session)
        def save(session):
            return subprocess.run([sys.executable, str(Path(REPO, 'bin/honey')), 'task', 'checkpoint',
                                   '--session', session, '--name', 'shared'], cwd=self.root,
                                  env=self.env, capture_output=True, text=True, timeout=10)
        with ThreadPoolExecutor(max_workers=2) as pool:
            results = list(pool.map(save, ('red', 'blue')))
        self.assertEqual(sorted(p.returncode for p in results), [0, 2])
        winner = ('red', 'blue')[0 if results[0].returncode == 0 else 1]
        restored = self.invoke('task', 'resume', '--name', 'shared', '--json')['task']
        self.assertEqual(restored['constraints'], [winner])

    def test_file_and_directory_links_cannot_redirect_checkpoint_io(self):
        self.invoke('task', 'set', '--mode', 'execute')
        self.invoke('task', 'checkpoint', '--name', 'good', '--json')
        checkpoint, = [p for p in self.home.rglob('*.json') if p != self.session()]
        original = self.session().read_bytes()
        external = self.root / 'external.json'
        checkpoint.rename(external)
        try:
            checkpoint.symlink_to(external)
        except OSError as exc:
            self.skipTest('symlink creation unavailable: ' + str(exc))
        self.invoke('task', 'resume', '--name', 'good', code=2)
        self.invoke('task', 'checkpoints', code=2)
        self.assertEqual(self.session().read_bytes(), original)
        checkpoint.unlink()
        external.rename(checkpoint)
        folder = checkpoint.parent
        outside = self.root / 'moved'
        folder.rename(outside)
        folder.symlink_to(outside, target_is_directory=True)
        self.invoke('task', 'checkpoint', '--name', 'escape', code=2)
        self.invoke('task', 'resume', '--name', 'good', code=2)
        self.assertEqual(len(list(outside.iterdir())), 1)
        self.assertEqual(self.session().read_bytes(), original)

    def test_unrelated_task_in_destination_survives_failed_resume(self):
        other = self.root / 'another-project'
        other.mkdir()
        self.invoke('task', 'set', '--mode', 'execute')
        self.invoke('task', 'checkpoint', '--name', 'draft', '--json')
        self.invoke('task', 'set', '--session', 'busy', '--cwd', str(other), '--mode', 'inspect')
        before = self.session('busy').read_bytes()
        self.invoke('task', 'resume', '--session', 'busy', '--name', 'draft', code=2)
        self.assertEqual(self.session('busy').read_bytes(), before)

    def test_handoff_only_reports_named_checks_and_recognized_evidence(self):
        self.invoke('task', 'set', '--mode', 'execute', '--check', 'tests')
        state = json.loads(self.session().read_bytes())
        state['task']['evidence'] = {'tests': {'mutation': 0, 'success': True, 'observation': 'unexpected'},
                                     'never include this tool output': {'path': []}}
        self.session().write_text(json.dumps(state), encoding='utf-8')
        view = self.invoke('task', 'handoff', '--json')
        self.assertEqual(view['missing_checks'], ['tests'])
        self.assertNotIn('never include', json.dumps(view))

    def test_resume_across_workspace_alias_keeps_relative_target_verifiable(self):
        work = self.root / 'real'
        alias = self.root / 'alias'
        work.mkdir()
        try:
            alias.symlink_to(work, target_is_directory=True)
        except OSError as exc:
            self.skipTest('symlink creation unavailable: ' + str(exc))
        (work / 'output').touch()
        self.invoke('task', 'set', '--mode', 'execute', '--cwd', str(alias), '--target', 'output')
        self.invoke('task', 'checkpoint', '--name', 'first', '--cwd', str(alias), '--json')
        self.invoke('task', 'resume', '--session', 'dest', '--name', 'first', '--cwd', str(work), '--json')
        view = self.invoke('task', 'verify', '--session', 'dest', '--check', 'verification', '--present', 'output')
        self.assertEqual(view['missing_checks'], [])

    def test_workspace_listing_without_any_session_creates_nothing(self):
        self.env.pop('CODEX_THREAD_ID', None)
        self.assertEqual(self.invoke('task', 'checkpoints', '--json'), {'checkpoints': []})
        self.assertFalse(self.home.exists())

    def test_status_handles_unreadable_global_default_without_creating_a_session(self):
        self.home.mkdir()
        config = self.home / 'config.json'
        config.write_bytes(b'[' * 3000 + b']' * 3000)
        result = self.invoke('status', '--json')
        self.assertFalse(result['health']['healthy'])
        self.assertIn('config', ' '.join(result['next_actions']))
        self.assertFalse(self.session().exists())

    def test_constraints_survive_full_ledger_and_redact_before_save(self):
        limits = [str(i) + ' ' + ('x ' * 147) for i in range(12)]
        limits[0] = 'Keep password=highlyprivate out of output'
        flags = [arg for limit in limits for arg in ('--constraint', limit)]
        self.invoke('task', 'set', '--mode', 'execute', *flags)
        saved = self.session().read_text(encoding='utf-8')
        self.assertNotIn('highlyprivate', saved)
        recalled = recall.block(json.loads(saved), ledger='prior asks ' * 600)
        for item in json.loads(saved)['task']['constraints']:
            self.assertIn(item, recalled)


if __name__ == '__main__':
    unittest.main()
