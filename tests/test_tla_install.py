"""Exercise the real installer with an isolated home and offline npm/Node stand-ins."""
import contextlib
import io
import json
import os
from pathlib import Path
import subprocess
import unittest
from unittest.mock import patch

from helpers import TempHome
from honey import find_bugs, install, tla_install


class CheckerInstall(unittest.TestCase):
    def setUp(self):
        home = TempHome(prefix='honey test ')
        self.addCleanup(home.cleanup)
        self.env = install.Env(home.name, only='claude')
        self.env.install_tla = True
        self.home = Path(self.env.honey)
        self.target = self.home / 'cache' / 'tla'
        self.output = io.StringIO()
        self.stack = contextlib.ExitStack()
        self.addCleanup(self.stack.close)
        self.stack.enter_context(contextlib.redirect_stdout(self.output))
        self.stack.enter_context(patch.dict(os.environ, HONEY_HOME=str(self.home)))
        self.stack.enter_context(patch('honey.paths.source_repo', return_value=home.name))
        self.which = self.stack.enter_context(patch('shutil.which', side_effect=lambda name: name))
        self.runner = self.stack.enter_context(patch('subprocess.run', side_effect=self.run_tool))

    def run_tool(self, command, cwd, **options):
        stage = Path(cwd)
        self.assertEqual(stage.parent.parent, self.target.parent)
        self.assertFalse(options.get('shell'))
        if command[0] == 'node':
            self.assertEqual(command[1:], ['node_modules/tla/dist/cli.js', '-help'])
            return subprocess.CompletedProcess(command, 1, stdout=b'TLC - help')
        self.assertEqual(command[1], 'ci')
        self.assertIn('--ignore-scripts', command)
        self.assertIn('--global=false', command)
        deps = json.loads((stage / 'package.json').read_text())['dependencies']
        lock = json.loads((stage / 'package-lock.json').read_text())['packages']
        self.assertEqual(deps['tla'], lock['node_modules/tla']['version'])
        self.assertTrue(all(info.get('integrity') for name, info in lock.items() if name))
        package = stage / 'node_modules/tla'
        (package / 'dist').mkdir(parents=True)
        (package / 'package.json').write_text(json.dumps(dict(version=deps['tla'], name='tla')))
        (package / 'dist/cli.js').touch()
        return subprocess.CompletedProcess(command, 0)

    def test_default_and_opt_out(self):
        with patch('honey.install.install') as apply:
            install.main('install', [])
            self.assertTrue(apply.call_args.args[0].install_tla)
            install.main('install', ['--no-tla'])
            self.assertFalse(apply.call_args.args[0].install_tla)
            install.main('install', ['--home', str(self.home)])
            self.assertFalse(apply.call_args.args[0].install_tla)

    def test_dry_run_and_decline_never_download(self):
        self.assertEqual(install.install(self.env, dry=True, yes=True), 0)
        self.assertIn('TLA-ts', self.output.getvalue())
        with patch.object(install, '_confirm', return_value=False):
            self.assertEqual(install.install(self.env, dry=False, yes=False), 1)
        self.runner.assert_not_called()
        self.assertFalse(self.home.exists())

    def test_install_repeat_and_restore_existing_cache(self):
        self.target.mkdir(parents=True)
        original = self.target / 'existing.txt'
        original.write_text('keep')
        for _ in range(2):
            self.assertEqual(install.install(self.env, False, True), 0)
            self.assertTrue(Path(find_bugs.checker()).is_file())
        self.assertEqual(self.runner.call_count, 2)
        self.assertEqual(install.uninstall(self.env, False, True, False), 0)
        self.assertEqual(original.read_text(), 'keep')
        self.assertFalse(Path(find_bugs.checker()).exists())

    def test_prior_matching_install_is_never_claimed(self):
        record = tla_install.apply(tla_install.plan(self.home))
        self.assertIsNone(tla_install.plan(self.home))
        self.runner.reset_mock()
        self.assertEqual(install.install(self.env, False, True), 0)
        self.assertEqual(install.uninstall(self.env, False, True, False), 0)
        self.assertTrue(Path(record['path']).exists())
        self.runner.assert_not_called()

    def test_failure_keeps_previous_cache_and_retries_on_install(self):
        self.target.mkdir(parents=True)
        original = self.target / 'existing.txt'
        original.write_text('keep')
        for failure in (subprocess.TimeoutExpired('npm', 90), OSError('offline')):
            self.runner.side_effect = failure
            self.assertEqual(install.install(self.env, False, True), 0)
            self.assertEqual(original.read_text(), 'keep')
            actions = json.loads(Path(self.env.manifest).read_text())['actions']
            self.assertNotIn('tla', [action['kind'] for action in actions])
        self.assertIn('Rerun honey install', self.output.getvalue())
        self.runner.side_effect = self.run_tool
        self.assertEqual(install.install(self.env, False, True), 0)
        self.assertTrue(Path(find_bugs.checker()).exists())

    def test_missing_npm_still_installs_honey(self):
        self.which.side_effect = lambda name: name if name == 'node' else None
        self.assertEqual(install.install(self.env, False, True), 0)
        self.runner.assert_not_called()
        self.assertIn('Node.js and npm', self.output.getvalue())
        self.assertTrue((Path(self.env.claude) / 'CLAUDE.md').exists())
        self.assertFalse(self.target.exists())

    def test_bad_node_runtime_rejects_stage(self):
        def incompatible(command, **opts):
            if command[0] == 'node':
                return subprocess.CompletedProcess(command, 1, stdout=b'')
            return self.run_tool(command, **opts)
        self.runner.side_effect = incompatible
        self.assertEqual(install.install(self.env, False, True), 0)
        self.assertIn('checker failed to start', self.output.getvalue())
        self.assertFalse(self.target.exists())


if __name__ == '__main__':
    unittest.main()
