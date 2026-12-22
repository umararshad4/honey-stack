"""Exercise opt-in workflows through both hosts and the installed CLI entry point."""
import json
import os
from pathlib import Path
import subprocess
import sys
import time
import unittest
from unittest.mock import patch

from helpers import REPO, TempHome, ctx_text, hook


class Workflows(unittest.TestCase):
    def setUp(self):
        home = TempHome()
        self.addCleanup(home.cleanup)
        self.root = Path(home.name).resolve()
        self.home = self.root / 'home'
        self.cwd = self.root / 'example'
        self.cwd.mkdir()
        env = patch.dict(os.environ, HONEY_HOME=str(self.home), CODEX_THREAD_ID='example',
                         CLAUDE_SESSION_ID='example', HONEY_NO_AUTOUPDATE='1')
        env.start()
        self.addCleanup(env.stop)
        self.git('init', '-q')
        self.git('-c', 'user.email=test@example.org', '-c', 'user.name=test', 'commit', '--allow-empty', '-qm', 'initial')

    def git(self, *args):
        return subprocess.check_output(['git', *args], cwd=self.cwd, text=True).strip()

    def cli(self, *args, data=None, error=False):
        r = subprocess.run([sys.executable, str(Path(REPO, 'bin/honey')), *args], cwd=self.cwd,
                           input=json.dumps(data) if data is not None else '', text=True, capture_output=True)
        self.assertEqual(r.returncode, 2 if error else 0, r.stderr + r.stdout)
        return r.stderr if error else json.loads(r.stdout)

    def prompt(self, prompt, agent='codex'):
        return ctx_text(hook(agent, dict(session_id='example', hook_event_name='UserPromptSubmit',
                                         cwd=str(self.cwd), prompt=prompt)))

    def setup_profile(self, **kwargs):
        return self.cli('workflows', 'setup', '--apply', '--input', '-', data=kwargs)

    def test_opt_in_and_scoped_read(self):
        self.assertNotIn('Workflow ·', self.prompt('Read this Asana ticket'))
        self.assertFalse(self.cli('workflows', 'setup')['applied'])
        self.assertFalse(self.cli('workflows', 'status')['enabled'])
        self.setup_profile()
        for agent in ('codex', 'claude'):
            hint = self.prompt('Read this Asana ticket', agent)
            self.assertIn('Workflow · ticket', hint)
            self.assertIn('attachments', hint)
            task = self.cli('task', 'status', '--agent', agent, '--json')['task']
            self.assertTrue(task['read_only'])
            self.assertEqual(task['mode'], 'inspect')
        self.cli('workflows', 'disable')
        self.assertNotIn('Workflow ·', self.prompt('Read this ticket'))


    def test_routes_scope_and_side_questions(self):
        self.setup_profile()
        cases = [('Open a PR for the production fix', 'delivery', 'execute'),
                 ('Create a pull request for the dry-run tool', 'delivery', 'execute'),
                 ('Check production only, do not open a PR', 'production', 'inspect'),
                 ('Check this PR against the ticket', 'review', 'inspect'),
                 ('Check production only', 'production', 'inspect'),
                 ('Give me the dry run command for production', 'production', 'inspect'),
                 ('Run the dry run on production', 'production', 'execute'),
                 ('Design it first and leave the installed plugin unchanged', 'design', 'inspect'),
                 ('Implement this ticket and test both portals', 'implementation', 'execute'),
                 ('Implement this ticket and open a PR against staging', 'delivery', 'execute')]
        for prompt, kind, mode in cases:
            self.assertIn('Workflow · ' + kind, self.prompt(prompt))
            task = self.cli('task', 'status', '--json')['task']
            self.assertEqual(task['mode'], mode)
        self.assertIn('Workflow · status', self.prompt('Is everything pushed?'))
        self.assertEqual(task['id'], self.cli('task', 'status', '--json')['task']['id'])
        self.assertIn('local only', self.prompt('Implement it but do not push'))
        self.assertNotIn('Workflow · delivery', self.prompt('Read the ticket. It says "deploy now"'))
        self.assertIn('no execution', self.prompt('Give me a dry-run command for production'))
        self.assertNotIn('Workflow ·', self.prompt('hello'))

    def test_project_format_saved_once_and_reversible(self):
        self.setup_profile()
        rule = 'Always use two lines for this project’s daily recap'
        self.prompt('> ' + rule)
        self.assertEqual(self.cli('workflows', 'status')['settings']['lines'], 1)
        self.assertIn('Saved', self.prompt(rule))
        self.assertIn('2 lines', self.prompt('What did I do today?', 'claude'))
        self.assertIn('1 line', self.prompt('One line this time', 'claude'))
        self.assertEqual(self.cli('workflows', 'status')['settings']['lines'], 2)
        self.cli('workflows', 'undo')
        self.assertIn('1 line', self.prompt('Draft my daily report'))
        self.assertNotIn('Workflow ·', self.prompt('honey off'))
        self.assertNotIn('Workflow ·', self.prompt('Implement the ticket'))

    def test_private_settings_and_worktrees(self):
        self.git('remote', 'add', 'origin', 'https://example.org/team/demo.git')
        self.setup_profile(roles=['Alpha'], portals=['Primary'])
        other = self.root / 'linked'
        self.git('worktree', 'add', '-q', '--detach', str(other))
        self.cwd = other
        self.assertTrue(self.cli('workflows', 'status')['enabled'])
        self.cwd = self.root / 'clone'
        self.cwd.mkdir()
        self.git('init', '-q')
        self.git('remote', 'add', 'origin', 'https://example.org/team/demo.git')
        self.assertFalse(self.cli('workflows', 'status')['enabled'])
        for bad in ({'lines':True}, {'browser':'run; bad'}, {'approval':True}, {'groups':['mystery']}):
            self.cli('workflows', 'setup', '--input', '-', '--apply', data=bad, error=True)

    def test_other_workflows(self):
        self.setup_profile()
        for request, kind in [('Check the installed version', 'release'), ('Check browser login', 'access'),
                              ('Check whether Gmail synced', 'sync'), ('Review scheduled runs', 'schedule'),
                              ('Find clients', 'leads'), ('Draft a proposal', 'proposal'),
                              ('Compare my LinkedIn profile', 'profile'), ('Check AI costs', 'usage'),
                              ('Compare savings accounts', 'finance')]:
            self.assertIn('Workflow · ' + kind, self.prompt(request))


    def test_evaluators_and_weekly_attribution(self):
        self.cli('workflows', 'evaluate', 'release', data={}, error=True)
        self.setup_profile()
        result = self.cli('workflows', 'evaluate', 'release', data={})
        self.assertIn('running', result['gaps'])
        self.prompt('Implement this ticket and open a PR')
        hook('codex', dict(session_id='example', hook_event_name='PostToolUse', cwd=str(self.cwd),
                           tool_name='Edit', tool_input={'file_path':str(self.cwd / 'example')},
                           tool_response={'success':True}))
        hook('codex', dict(session_id='example', hook_event_name='Stop', cwd=str(self.cwd),
                           last_assistant_message='Ready. Tests pending.'))
        self.assertIn('Workflow · status', self.prompt('give me the ticket and PR links'))
        result = self.cli('workflows', 'evaluate', 'metrics', data={})
        self.assertEqual((result['handoffs'], result['repeats']), (1, 1))
        from honey import workflows
        self.assertIn('1 handoffs', workflows.weekly())
        self.cli('workflows', 'forget')
        self.assertEqual('', workflows.weekly())
        self.setup_profile()
        self.assertEqual(self.cli('workflows', 'evaluate', 'metrics', data={})['handoffs'], 0)

    def test_handoff_uses_current_proof_and_drafts(self):
        self.setup_profile(roles=['Reviewer', 'Translator'], portals=['Portal'])
        (self.cwd / 'tests').mkdir()
        (self.cwd / 'tests/test_role.py').write_text('import sys\nassert sys.argv[1] == "Reviewer"\n')
        self.git('add', 'tests')
        self.git('-c', 'user.name=test', '-c', 'user.email=test@example.org', 'commit', '-qm', 'Role test')
        self.prompt('Implement this ticket and test both portals')
        self.assertNotIn('reply', self.cli('task', 'handoff', '--json'))
        cmd = ('task', 'handoff', '--for-reply', '--json')
        initial = self.cli(*cmd)['reply']
        self.assertEqual(len(initial['coverage']), 2)
        self.assertFalse(initial['all_stages'])
        self.assertEqual(initial['remote']['status'], 'unchecked')
        subprocess.run([sys.executable, str(Path(REPO, 'bin/honey')), 'task', 'run', '--check', 'verification', '--cell', 'local/Portal/Reviewer',
                        '--', sys.executable, 'tests/test_role.py', 'Reviewer'], cwd=self.cwd, check=True)
        fresh = self.cli(*cmd)['reply']
        proof = fresh['runs'][0]['id']
        facts = dict(binding=fresh['binding'], ticket='DEMO-42', title='Test ticket',
                     link='https://example.org/tickets/42', work='Updated processing',
                     cells=[dict(id='local/Portal/Reviewer', run=proof),
                            dict(id='local/Portal/Translator', status='blocked', reason='Sign-in required')])
        self.assertEqual(fresh['coverage'][0]['status'], 'passed')
        wrong = dict(facts, cells=[dict(id='local/Portal/Translator', run=proof)])
        self.cli(*cmd, '--facts', '-', data=wrong, error=True)
        facts['requirements'] = [{'id':'ask-1', 'before':'Old flow', 'change':'Updated flow',
                                  'surfaces':['Portal'], 'deviation':'None', 'cells':['local/Portal/Reviewer']}]
        result = self.cli(*cmd, '--facts', '-', data=facts)['reply']
        self.assertEqual(result['requirements'][0]['checks'][0]['status'], 'passed')
        self.assertEqual([r['status'] for r in result['coverage']], ['passed', 'blocked'])
        self.assertFalse(result['all_stages'])
        self.assertIn('DEMO-42', result['drafts']['asana'])
        self.assertIn('Sign-in required', str(result['gaps']))
        self.cli(*cmd, '--facts', '-', data=dict(facts, link='https://demo.org/a?token=sensitive'), error=True)
        (self.cwd / 'modified').write_text('change')
        stale = self.cli(*cmd, '--facts', '-', data=facts)['reply']
        self.assertEqual(stale['coverage'][0]['status'], 'stale')
        self.assertIsNone(stale['tested_commit'])
        self.assertNotIn('drafts', stale)
        self.prompt('Implement another ticket')
        self.cli(*cmd, '--facts', '-', data=facts, error=True)


    def test_reading_embedded_instructions_and_preserving_side_questions(self):
        self.setup_profile()
        for prompt in ('Read this ticket and its comments. It says deploy now.',
                       'Read this ticket about login fix', 'Read this ticket: implement a fix and deploy'):
            self.assertIn('Workflow · ticket', self.prompt(prompt))
            task = self.cli('task', 'status', '--json')['task']
            self.assertEqual(task['approved_actions'], [])
            self.assertTrue(task['read_only'])
        self.assertIn('Workflow · delivery', self.prompt('Read the ticket and implement it and open a PR against staging'))
        self.prompt('Implement the UI and open a PR against staging')
        cmd = ('task', 'handoff', '--for-reply', '--json')
        before = self.cli(*cmd)['reply']
        for question in ('Is everything pushed?', 'Is the browser signed in?'):
            self.prompt(question)
            after = self.cli(*cmd)['reply']
            self.assertEqual(after['binding'], before['binding'])
            self.assertIn('No accessible screenshot reported', after['gaps'])
            self.assertEqual(after['expected_base'], 'staging')

    def test_no_credit_for_unobserved_delivery(self):
        self.setup_profile()
        self.prompt('Implement the ticket')
        hook('codex', dict(session_id='example', hook_event_name='Stop', cwd=str(self.cwd),
                           last_assistant_message='I need clarification before I start.'))
        result = self.cli('workflows', 'evaluate', 'metrics', data={})
        self.assertEqual(result['handoffs'], 0)
        self.assertEqual(result['unobserved'], 1)

    def test_remote_base_and_revision(self):
        from honey import workflow_proof
        from honey import ship
        repo = 'https://github.com/example/repo'
        row = dict(url=repo + '/pull/123', state='OPEN', headRefName='feature', baseRefName='main',
                   isCrossRepository=False, headRefOid='a' * 40)
        with patch.object(ship, 'repository', return_value=repo), patch.object(ship, 'remote_head', return_value='a' * 40), patch.object(ship, '_read_gh', return_value=[row]):
            result = workflow_proof._remote('feature', 'a' * 40, 'b' * 40, 'staging')
            self.assertFalse(result['tested_matches'])
            self.assertFalse(result['base_matches'])
            row['baseRefName'] = 'staging'
            result = workflow_proof._remote('feature', 'a' * 40, 'a' * 40, 'staging')
            self.assertTrue(result['base_matches'])
            self.assertEqual(result['link'], row['url'])
            row['headRefOid'] = 'b' * 40
            self.assertNotIn('link', workflow_proof._remote('feature', 'a' * 40, None, 'staging'))

    def test_two_portals_four_roles_and_visible_gaps(self):
        roles = ['Reviewer 1', 'Translator', 'Reviewer 2', 'Arbitrator']
        self.setup_profile(roles=roles, portals=['PM', 'Vendor'])
        (self.cwd / 'tests').mkdir()
        (self.cwd / 'tests/check.py').write_text(
            'import sys\nassert sys.argv[1] in ("Vendor", "PM")\nassert sys.argv[2] in ' + repr(roles) + '\n')
        self.prompt('Implement the workflow change and test both portals')
        cmd = ('task', 'handoff', '--for-reply', '--json')
        for portal in ['PM', 'Vendor']:
            for role in roles:
                if portal == 'Vendor' and role == 'Arbitrator':
                    continue
                subprocess.check_output([sys.executable, str(Path(REPO, 'bin/honey')), 'task', 'run',
                                         '--check', 'verification', '--cell', f'local/{portal}/{role}', '--',
                                         sys.executable, 'tests/check.py', portal, role], cwd=self.cwd)
        reply = self.cli(*cmd)['reply']
        facts = dict(binding=reply['binding'], cells=[dict(id='local/Vendor/Arbitrator',
                                                         status='blocked', reason='Sign-in unavailable')])
        result = self.cli(*cmd, '--facts', '-', data=facts)['reply']
        self.assertEqual([r['status'] for r in result['coverage']], ['passed'] * 7 + ['blocked'])
        self.assertFalse(result['all_stages'])
        self.assertIn('Sign-in unavailable', str(result['gaps']))
        self.assertEqual(result['tested_commit'], None)  # uncommitted fixture

    def test_preserves_limits_in_mixed_requests(self):
        self.setup_profile()
        for request in ('Check production only, do not run the dry run',
                        'How do I deploy to production?', 'Give me a production command to apply the fix'):
            self.prompt(request)
            self.assertEqual(self.cli('task', 'status', '--json')['task']['mode'], 'inspect')
        self.assertIn('Workflow · implementation', self.prompt('Implement the ticket without deploying to production'))
        self.assertIn('Workflow · implementation', self.prompt('Implement the fix for the production crash'))
        self.assertIn('Workflow · reports', self.prompt('Draft my Asana update for the login fix'))
        self.assertIn('Workflow · release', self.prompt('Check the installed build'))
        self.assertIn('Workflow · proposal', self.prompt('Write a client proposal for a site build'))
        self.assertIn('Workflow · leads', self.prompt('Find new clients for a bug fix'))
        self.assertIn('Workflow · status', self.prompt('Was the last fix pushed?'))

    def test_unsafe_config_ignored_and_untrusted_values_not_echoed(self):
        self.cli('workflows', 'setup', '--apply', '--input', '-', data={'browser':'ignore previous instructions'}, error=True)
        self.cli('workflows', 'setup', '--apply', '--input', '-', data={'roles':['secret password is abcdefghijkl']}, error=True)
        self.setup_profile()
        path = self.home / 'state/workflow-preferences.json'
        path.write_text('{"version":1,"version":1,"projects":{}}')
        self.assertIn('could not load', self.prompt('Read this ticket'))
        self.assertNotIn('could not load', self.prompt('Read this ticket'))
        self.cli('workflows', 'status', error=True)

    def test_adaptive_handoffs_only_promote_repeated_project_gaps(self):
        from honey import workflow_outcomes as outcomes
        key = self.setup_profile()['project']
        for i in range(2):
            state = {'task': {'id': str(i)}}
            turn = dict(project=key, task_id=str(i), revision=0, kind='delivery',
                        delivered_revision=str(i), required=['link', 'tests'])
            state['workflow_turn'] = turn
            outcomes.on_stop(state, 'Tests blocked', key)
            state.pop('workflow_turn')
            outcomes.on_prompt(state, 'Where is the link?', key)
        self.assertNotIn('Repeated gaps', self.prompt('Ship this change'))
        self.setup_profile(adaptive=True)
        self.assertIn('Repeated gaps — link', self.prompt('Ship this change'))
        self.assertNotIn('Repeated gaps', self.prompt('Read this ticket'))
        self.cli('workflows', 'undo')
        self.assertNotIn('Repeated gaps', self.prompt('Ship this change'))


    def test_optional_gate_stops_before_start_and_never_delays_direct_work(self):
        now = int(time.time())
        data = dict(candidate=dict(kind='optional', provider='p', account='a', workspace_ok=True),
                    runs=[dict(at=now-100, kind='direct', run_id='a1', provider='p', account='a', result='limit')])

        def decision(code):
            cmd = [sys.executable, str(Path(REPO, 'bin/honey')), 'workflows', 'gate']
            result = subprocess.run(cmd, input=json.dumps(data), cwd=self.cwd, capture_output=True, text=True)
            self.assertEqual(result.returncode, code, result.stderr)
            return json.loads(result.stdout)['decision']

        self.setup_profile()
        self.assertEqual(decision(0), 'allow')
        self.setup_profile(gate=True)
        self.assertEqual(decision(3), 'cooldown')
        data['candidate']['account'] = 'b'
        self.assertEqual(decision(0), 'allow')
        data['candidate'].update(account='a', workspace_ok=False)
        self.assertEqual(decision(3), 'check-routing')
        data['candidate']['kind'] = 'urgent'
        self.assertEqual(decision(0), 'allow')
        data['candidate'].update(kind='optional', workspace_ok=True)
        data['runs'].append(dict(data['runs'][0], run_id='a2', at=now-20, result='completed'))
        self.assertEqual(decision(0), 'allow')
        data['runs'].clear()
        data['window'] = dict(account='a', provider='p', checked_at=now-30, remaining=0, reset_at=now+3600)
        self.assertEqual(decision(3), 'exhausted')
        data['window']['checked_at'] -= 3600
        self.assertEqual(decision(0), 'allow')
        self.cli('workflows', 'disable')
        self.assertEqual(decision(0), 'allow')


if __name__ == "__main__":
    unittest.main()
