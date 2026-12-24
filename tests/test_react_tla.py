"""Test React routing and the isolated consumer without downloads or project executables."""
import json
import os
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import subprocess
import unittest
from unittest.mock import patch

from helpers import TempHome, ctx_text
from honey import dispatch, paths, react_tla


class ReactTla(unittest.TestCase):
    def setUp(self):
        home = TempHome(prefix='honey react ')
        self.addCleanup(home.cleanup)
        self.root = Path(home.name).resolve() / 'app'
        self.root.mkdir()
        env = patch.dict(os.environ, HONEY_HOME=str(self.root.parent / 'home'), TLA_CHECKER='external',
                         REACT_TLA_REVISION='external', NODE_OPTIONS='--require=external')
        env.start()
        self.addCleanup(env.stop)
        self.manifest = self.root / 'package.json'
        self.manifest.write_text('{"dependencies":{"react":"18"}}')
        self.base = dict(session_id='test', cwd=str(self.root))
        self.cache = Path(react_tla._cache())
        worker = patch('honey.rsi.observe.spawn')
        self.spawn = worker.start()
        self.addCleanup(worker.stop)

    def prompt(self, text, agent='codex', **extra):
        event = dict(self.base, hook_event_name='UserPromptSubmit', prompt=text, **extra)
        return ctx_text(dispatch.handle(agent, event))

    def skill(self, name):
        event = dict(self.base, hook_event_name='PostToolUse', tool_name='Skill',
                     tool_input={'skill': name}, tool_response={})
        return ctx_text(dispatch.handle('claude', event))

    def jobs(self):
        return [call.args[0] for call in self.spawn.call_args_list if call.args[0][0] == '_react-tla']

    def test_request_routing_and_cache_on_both_hosts(self):
        for host, alias in [('codex', '$'), ('claude', '/honey:')]:
            for prompt in ('Can you test this?', 'test it', 'please run the tests', 'run npm test',
                           'fix this and test the component', 'I want you to test it', 'use ' + alias + 'qa', alias + 'qa', alias + 'find-bugs'):
                with self.subTest(host=host, prompt=prompt):
                    self.spawn.reset_mock()
                    message = self.prompt(prompt, host)
                    self.assertIn('honey react-tla', message)
                    self.assertIn('find-bugs', message)
                    self.assertEqual(self.jobs(), [['_react-tla', str(self.root)]])
        self.cache_files(self.cache)
        self.spawn.reset_mock()
        self.assertIn('honey react-tla', self.prompt('run the integration tests'))
        self.assertFalse(self.jobs())

    def test_skill_activation_and_deduplication(self):
        self.prompt('inspect it', 'claude')
        self.assertIn('honey react-tla', self.skill('honey:qa'))
        self.assertNotIn('honey react-tla', self.skill('find-bugs'))
        self.assertEqual(len(self.jobs()), 1)
        self.prompt('inspect this component', 'claude')
        dispatch.handle('claude', dict(self.base, hook_event_name='UserPromptExpansion',
                                       command_source='plugin', command_name='honey:qa'))
        self.assertEqual(len(self.jobs()), 2)
        self.assertNotIn('honey react-tla', self.skill('qa'))

    def test_scope_and_pause(self):
        for prompt in ('Explain how to test it', 'test plan for the app', 'test-utils.ts', 'do not test',
                       'test it offline', 'test it without installing anything', 'only run npm test',
                       'test it but no downloads', 'run vitest only', 'test it but skip react-tla'):
            self.assertNotIn('honey react-tla', self.prompt(prompt, 'claude'))
        self.assertNotIn('honey react-tla', self.skill('qa'))
        self.prompt('test this', agent_id='child')
        self.prompt('honey off')
        self.prompt('test it')
        for setting in ('enabled', 'react_tla', 'find_bugs'):
            Path(paths.path('config.json')).write_text(json.dumps({'automation': {setting: False}}))
            self.prompt('test it', 'claude')
        self.assertFalse(self.jobs())

    def test_manifest_detection(self):
        for content in ('{', '[]', '{"scripts":{"test":"react"}}', '{"dependencies":{"preact":"*"}}'):
            self.manifest.write_text(content)
            self.assertNotIn('honey react-tla', self.prompt('test this'))
        self.assertFalse(self.jobs())
        for folder, section, name in [('apps/web', 'devDependencies', 'react-dom'),
                                      ('client', 'optionalDependencies', 'react-native'),
                                      ('packages/ui', 'peerDependencies', 'react')]:
            app = self.root / folder
            app.mkdir(parents=True)
            package = app / 'package.json'
            package.write_text(json.dumps({section: {name: '*'}}))
            self.assertTrue(react_tla.detected(self.root))
            package.unlink()
        other = self.root.parent / 'another-app'
        other.mkdir()
        (other / 'package.json').write_text('{"dependencies":{"react":"18"}}')
        try:
            (self.root / 'web').symlink_to(other, target_is_directory=True)
            (self.root / 'client/package.json').symlink_to(other / 'package.json')
        except OSError:
            self.skipTest('symlinks unavailable')
        self.assertFalse(react_tla.detected(self.root))

    def test_project_node_and_linked_cache_are_rejected(self):
        fake = self.root / 'node'
        fake.touch()
        with patch('shutil.which', return_value=str(fake)), self.assertRaisesRegex(RuntimeError, 'Node.js'):
            react_tla.ensure(str(self.root))
        self.cache_files(self.root)
        self.cache.parent.mkdir(parents=True)
        try:
            self.cache.symlink_to(self.root, target_is_directory=True)
        except OSError:
            self.skipTest('symlinks unavailable')
        self.assertFalse(react_tla.ready())

    def cache_files(self, stage):
        cli = stage / react_tla.CLI
        cli.parent.mkdir(parents=True)
        cli.touch()
        (stage / '.ready').touch()

    def run_tool(self, command, cwd, env, **options):
        self.assertNotIn('TLA_CHECKER', env)
        self.assertNotIn('REACT_TLA_REVISION', env)
        self.assertNotIn('NODE_OPTIONS', env)
        self.assertNotEqual(Path(cwd), self.root)
        if command[1] == '--version':
            return subprocess.CompletedProcess(command, 0, stdout=b'v22.10.0')
        if command[1] == 'ci':
            self.assertIn('--ignore-scripts', command)
            self.assertIn('--global=false', command)
            stage = Path(cwd)
            self.assertEqual(stage.parent.parent, self.cache.parent)
            lock = json.loads((stage / 'package-lock.json').read_text())['packages']
            deps = json.loads((stage / 'package.json').read_text())['dependencies']
            self.assertEqual(deps, lock['']['dependencies'])
            self.assertEqual(deps['react'], deps['react-dom'])
            self.assertTrue(all(row.get('integrity') for name, row in lock.items() if name))
            for name, version in deps.items():
                self.assertEqual(lock['node_modules/' + name]['version'], version)
            self.cache_files(stage)
            return subprocess.CompletedProcess(command, 0)
        if command[-1] == '--help':
            return subprocess.CompletedProcess(command, 0, stdout=b'react-tla check')
        self.assertEqual(command[1:], [react_tla.CLI, 'check', '--only', 'selector.cfg'])
        self.assertEqual(Path(cwd), self.cache)
        return subprocess.CompletedProcess(command, 1)

    @patch('shutil.which', side_effect=lambda name, **kw: os.path.abspath(name))
    def test_concurrent_setup_and_forward_exit(self, which):
        with patch('subprocess.run', side_effect=self.run_tool) as run:
            with ThreadPoolExecutor(max_workers=2) as pool:
                list(pool.map(react_tla.ensure, [str(self.root)] * 2))
            self.assertTrue(react_tla.ready())
            self.assertEqual(react_tla.main(['--cwd', str(self.root), '--offline', '--', 'check',
                                             '--only', 'selector.cfg']), 1)
            self.assertEqual(sum(c.args[0][1] == 'ci' for c in run.call_args_list), 1)
            self.assertEqual(list(self.root.iterdir()), [self.manifest])

    @patch('shutil.which', side_effect=lambda name, **kw: os.path.abspath(name))
    def test_offline_old_node_and_failed_install(self, which):
        with patch('subprocess.run', return_value=subprocess.CompletedProcess([], 0, stdout=b'v20.0.1')) as run:
            with self.assertRaisesRegex(RuntimeError, '22'):
                react_tla.ensure(str(self.root))
            self.assertEqual(run.call_count, 1)
        with patch('subprocess.run', side_effect=self.run_tool) as run:
            with self.assertRaisesRegex(RuntimeError, 'offline'):
                react_tla.ensure(str(self.root), offline=True)
            self.assertEqual(run.call_count, 1)
            with patch('honey.tla_install.npm_ci', side_effect=RuntimeError('npm ci failed')):
                self.assertEqual(react_tla.main(['--cwd', str(self.root)], background=True), 1)
            self.assertFalse(self.cache.exists())
            self.assertFalse(list(self.cache.parent.glob('.react-tla-*')))


if __name__ == '__main__':
    unittest.main()
