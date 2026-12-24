"""Native hooks route model checks on both hosts without blocking edits."""
import json
import os
import shutil
from pathlib import Path
import unittest
from unittest.mock import patch

from helpers import TempHome, ctx_text, hook
from honey import dispatch, find_bugs, paths


class FindBugs(unittest.TestCase):
    def setUp(self):
        home = TempHome()
        self.addCleanup(home.cleanup)
        self.root = Path(home.name).resolve() / 'app'
        self.root.mkdir()
        env = patch.dict(os.environ, HONEY_HOME=str(self.root.parent))
        env.start()
        self.addCleanup(env.stop)
        self.file = self.root / 'counter.ts'
        self.file.write_text('let n = 0; export const step = () => n++; export const ok = () => n < 3;')
        self.base = dict(session_id='test', cwd=str(self.root))
        self.edit = dict(self.base, hook_event_name='PostToolUse', tool_name='Edit',
                         tool_input={'file_path': str(self.file)}, tool_response={})
        self.read = dict(self.edit, tool_name='Read')
        self.prompt = dict(self.base, hook_event_name='UserPromptSubmit', prompt='Review the counter')
        self.config = Path(paths.path('config.json'))

    def test_native_routes_without_install_and_deduplicates(self):
        for agent, name in [('claude', 'honey:find-bugs'), ('codex', '$find-bugs')]:
            self.assertNotIn(name, ctx_text(hook(agent, self.read)))
            event = self.edit
            if agent == 'codex':
                event = dict(self.edit, tool_name='apply_patch', tool_input={'patch':
                    '*** Begin Patch\n*** Add File: notes.md\n+hello\n*** Update File: counter.ts\n+n++;\n*** End Patch'})
            notice = ctx_text(hook(agent, event))
            self.assertIn(name, notice)
            self.assertIn('background', notice)
            self.assertNotIn(name, ctx_text(hook(agent, event)))
        self.assertFalse(Path(find_bugs.checker()).exists())

    def test_skip_off_failed_children_external_and_generated_files(self):
        for event in (dict(self.edit, is_error=True), dict(self.edit, agent_id='child'),
                      dict(self.edit, tool_input={'file_path': '../other.ts'})):
            self.assertNotIn('find-bugs', ctx_text(dispatch.handle('claude', event)))
        for name in ('dist/bundle.js', 'node_modules/foo.ts', 'foo.d.ts', 'foo.py'):
            target = self.root / name
            target.parent.mkdir(exist_ok=True)
            target.write_bytes(self.file.read_bytes())
            event = dict(self.edit, tool_input={'file_path': str(target)})
            self.assertNotIn('find-bugs', ctx_text(dispatch.handle('claude', event)))
        for config in ({'automation': {'enabled': False}}, {'automation': {'find_bugs': False}}):
            self.config.write_text(json.dumps(config))
            self.assertNotIn('find-bugs', ctx_text(dispatch.handle('claude', self.edit)))
        self.config.write_text('{}')
        dispatch.handle('claude', dict(self.prompt, prompt='honey off'))
        self.assertNotIn('find-bugs', ctx_text(dispatch.handle('claude', self.edit)))

    def queue(self):
        cli = Path(find_bugs.checker())
        cli.parent.mkdir(parents=True, exist_ok=True)
        cli.touch()
        with patch('honey.rsi.observe.spawn') as spawn:
            self.assertEqual(dispatch.handle('codex', self.edit), {})
            self.assertEqual(dispatch.handle('codex', self.edit), {})
            spawn.assert_called_once()
            return spawn.call_args.args[0][1:]

    def test_worker_delivers_once_and_never_injects_untrusted_output(self):
        args = self.queue()
        with patch.object(find_bugs, '_check', return_value='invariant') as check:
            find_bugs.worker(*args)
            check.assert_called_once()
        notice = ctx_text(dispatch.handle('codex', self.read))
        self.assertIn('invariant', notice)
        self.assertIn('counter.ts', notice)
        self.assertIn('$find-bugs', notice)
        self.assertNotIn('find-bugs', ctx_text(dispatch.handle('codex', self.prompt)))
        self.assertNotIn('export const', Path(paths.path('state', 'sessions', 'codex-test.json')).read_text())

    def test_result_dropped_after_change_or_workspace_switch(self):
        args = self.queue()
        with patch.object(find_bugs, '_check', return_value='deadlock'):
            find_bugs.worker(*args)
        other = self.root.parent / 'other'
        other.mkdir()
        self.assertNotIn('deadlock', ctx_text(dispatch.handle('codex', dict(self.read, cwd=str(other)))))
        self.file.write_text('export const ok = () => true;')
        self.assertNotIn('deadlock', ctx_text(dispatch.handle('codex', self.prompt)))

    def test_startup_models_only_and_prompt_delivery(self):
        model = self.root / 'models' / 'stock.tla.ts'
        model.parent.mkdir()
        model.write_bytes(self.file.read_bytes())
        (self.root / 'imported.tla.ts').write_text('import {step} from "./counter"; export {step};')
        cli = Path(find_bugs.checker())
        cli.parent.mkdir(parents=True)
        cli.touch()
        with patch('honey.rsi.observe.spawn') as spawn:
            dispatch.handle('claude', dict(self.base, hook_event_name='SessionStart', source='resume'))
            jobs = [args[0][0] for args in spawn.call_args_list if args[0][0][0] == '_find-bugs']
        self.assertEqual(len(jobs), 1)
        with patch.object(find_bugs, '_check', return_value='deadlock') as check:
            find_bugs.worker(*jobs[0][1:])
            check.assert_called_once_with(str(self.root), 'models/stock.tla.ts', model.read_bytes())
        notice = ctx_text(dispatch.handle('claude', self.prompt))
        self.assertIn('stock.tla.ts', notice)
        self.assertIn('deadlock', notice)
        self.assertNotIn('deadlock', ctx_text(dispatch.handle('claude', self.prompt)))

    def test_only_latest_revision_survives_an_in_flight_edit(self):
        args = self.queue()
        def update(root, name, data):
            if b'true' in data:
                return 'seen'
            self.file.write_text('export const ok = () => true;')
            with patch('honey.rsi.observe.spawn') as spawn:
                dispatch.handle('codex', self.edit)
                spawn.assert_not_called()
            return 'invariant'
        with patch.object(find_bugs, '_check', side_effect=update) as check:
            find_bugs.worker(*args)
            self.assertEqual(check.call_count, 2)
        self.assertNotIn('invariant', ctx_text(dispatch.handle('codex', self.read)))

    def test_cli_from_checkout_is_never_executed(self):
        cli = self.root / 'node_modules' / 'tla' / 'dist' / 'cli.js'
        cli.parent.mkdir(parents=True)
        cli.touch()
        with patch('honey.rsi.observe.spawn') as spawn:
            self.assertIn('$find-bugs', ctx_text(dispatch.handle('codex', self.edit)))
            spawn.assert_not_called()

    def test_symlink_skipped(self):
        link = self.root / 'link.ts'
        try:
            link.symlink_to(self.file)
        except OSError:
            self.skipTest('symlinks unavailable')
        self.assertIsNone(find_bugs._snapshot(str(self.root), link.name))

    def test_pending_check_revalidates_content_before_launch(self):
        args = self.queue()
        self.file.write_text('changed')
        with patch.object(find_bugs, '_check') as check:
            find_bugs.worker(*args)
            check.assert_not_called()

    @unittest.skipUnless(shutil.which('node'), 'needs Node for the checker process fixture')
    def test_detached_command_is_bounded_and_drops_raw_output(self):
        cli = Path(find_bugs.checker())
        cli.parent.mkdir(parents=True)
        cli.write_text("""
            const fs = require('node:fs');
            const file = process.argv[2];
            if (process.env.HONEY_HOME || !process.argv.includes('-noTE') ||
                fs.readFileSync(file, 'utf8') !== 'export const ok = () => false;') process.exit(1);
            console.log('Error: Invariant privateValue is violated.');
            process.exitCode = 12;
        """)
        args = (str(self.root), 'counter.ts', b'export const ok = () => false;')
        self.assertEqual(find_bugs._check(*args), 'invariant')
        self.assertEqual(list(self.root.iterdir()), [self.file])
        cli.write_text("setInterval(() => {}, 1000);")
        with patch.object(find_bugs, 'TIMEOUT', 0.1):
            self.assertEqual(find_bugs._check(*args), 'incomplete')

    def test_timeout_errors_and_exit_code_alone_are_not_findings(self):
        for status, output in [(0, b''), (13, b'unsettled top-level await'), (12, b''),
                               (255, b'Error: Invariant ok is violated.')]:
            self.assertNotIn(find_bugs._classify(status, output), find_bugs.FINDINGS)
        self.assertEqual(find_bugs._classify(12, b'Error: Invariant doNotEcho is violated.\nState 1: <Init>'),
                         'invariant')


if __name__ == '__main__':
    unittest.main()
