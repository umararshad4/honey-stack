"""Integration regressions found after comparing the three delivered candidates."""
import json
import os
from pathlib import Path
import subprocess
import sys
import unittest
from unittest.mock import patch

from helpers import REPO, TempHome
from honey import dispatch, recall, tasks


class Integration(unittest.TestCase):
    def setUp(self):
        self.tmp = TempHome()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.home = self.root / 'honey'
        self.project = self.root / 'project'
        self.project.mkdir()
        self.env = dict(os.environ, HONEY_HOME=str(self.home), CODEX_HOME=str(self.root / 'codex'),
                        CLAUDE_CONFIG_DIR=str(self.root / 'claude'), HONEY_NO_AUTOUPDATE='1')
        self.env.pop('RSI_CHILD', None)
        self.env.pop('HONEY_DISABLE', None)
        self.state = self.home / 'state/sessions/codex-integration.json'

    def cli(self, *args, code=0):
        result = subprocess.run([sys.executable, str(Path(REPO, 'bin/honey')), *args,
                                 '--session', 'integration', '--json'], cwd=self.project, env=self.env,
                                capture_output=True, text=True, encoding='utf-8', timeout=20)
        self.assertEqual(result.returncode, code, result.stderr)
        self.assertNotIn('Traceback', result.stderr)
        return json.loads(result.stdout) if code == 0 else result.stderr

    def seed(self, value):
        self.state.parent.mkdir(parents=True, exist_ok=True)
        self.state.write_text(json.dumps(value), encoding='utf-8')

    def test_invalid_saved_modes_are_unknown_without_a_traceback_or_write(self):
        for value in ([], {}, 42):
            self.seed({'mode': value})
            before = self.state.read_bytes()
            result = self.cli('status')
            self.assertFalse(result['health']['healthy'])
            self.assertIn('mode', ' '.join(result['next_actions']).lower())
            self.assertEqual(self.state.read_bytes(), before)

    def test_invalid_task_checks_never_look_complete_or_crash(self):
        self.cli('task', 'set', '--mode', 'execute', '--check', 'tests')
        valid = json.loads(self.state.read_bytes())
        for checks in ('tests', [{}], None, []):
            state = json.loads(json.dumps(valid))
            state['task']['checks'] = checks
            self.assertTrue(tasks.missing(state), checks)
        self.assertTrue(tasks.missing({'task': 'invalid'}))

    def test_explicit_scope_limits_reject_input_instead_of_dropping_obligations(self):
        self.cli('task', 'set', '--mode', 'execute', '--check', 'tests')
        before = self.state.read_bytes()
        checks = [arg for n in range(13) for arg in ('--check', 'check-' + str(n))]
        targets = [arg for n in range(21) for arg in ('--target', 'target-' + str(n))]
        for flags in (checks, targets):
            self.cli('task', 'set', '--mode', 'execute', *flags, code=2)
            self.assertEqual(self.state.read_bytes(), before)

    def test_explicit_summary_and_rebinding_preserve_only_the_same_workspace_constraints(self):
        first = self.cli('task', 'set', '--mode', 'execute', '--request', 'Release the parser',
                         '--constraint', 'Keep the public API', '--check', 'tests')
        self.assertEqual(first['task']['request'], 'Release the parser')
        rebound = self.cli('task', 'set', '--mode', 'execute', '--check', 'lint')
        self.assertEqual(rebound['task']['constraints'], ['Keep the public API'])
        self.assertNotEqual(rebound['task']['id'], first['task']['id'])
        cleared = self.cli('task', 'set', '--mode', 'execute', '--clear-constraints')
        self.assertEqual(cleared['task']['constraints'], [])
        self.cli('task', 'set', '--mode', 'execute', '--constraint', 'Only this workspace')
        other = self.root / 'other'
        other.mkdir()
        moved = self.cli('task', 'set', '--mode', 'execute', '--cwd', str(other))
        self.assertEqual(moved['task']['constraints'], [])
        before = self.state.read_bytes()
        for request in (' ', '\u200b', 'x' * 301):
            self.cli('task', 'set', '--mode', 'execute', '--request', request, code=2)
            self.assertEqual(self.state.read_bytes(), before)

    def test_corrupt_scope_is_unknown_on_recall_and_recoverable_on_the_next_request(self):
        with patch.dict(os.environ, self.env):
            self.seed(['invalid state'])
            ctx = dispatch.Ctx('codex', {'session_id': 'integration', 'cwd': str(self.project)})
            self.assertEqual(ctx.state, {})
            for task in ('invalid', {'mode': 'execute', 'checks': 42}):
                ctx.state = {'task': task}
                tasks.advance(ctx, 'Continue')
                self.assertIsInstance(ctx.state['task'], dict)
                self.assertEqual(ctx.state['task']['evidence'], {})
            for state in ({'task': 'invalid'}, {'task': {'mode': 'execute', 'checks': 42}},
                          {'standing': 42, 'guide': [], 'jit_ids': {}, 'tail': 42}):
                self.assertIsInstance(recall.block(state), str)


if __name__ == '__main__':
    unittest.main()
