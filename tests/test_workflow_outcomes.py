"""Exercise project-local workflow evidence without a live scheduler or mailbox."""
import json
import os
from pathlib import Path
import time
import unittest
from unittest.mock import patch

from helpers import TempHome
from honey import workflow_outcomes as outcomes


class Outcomes(unittest.TestCase):
    def setUp(self):
        self.home = TempHome()
        self.addCleanup(self.home.cleanup)
        env = patch.dict(os.environ, HONEY_HOME=self.home.name)
        env.start()
        self.addCleanup(env.stop)
        self.settings = dict(project="project-secret")
        self.start = int(time.time()) - 80

    def sync(self, i, value='private-snapshot', **kwargs):
        at = self.start + i
        read = dict(status='ok', account='mailbox-secret', scope='inbox',
                    through=at, complete=True, snapshot=value)
        data = dict(stream='job', run_id=str(i), checked_at=at, run_status='completed',
                    account='mailbox-secret', scope='inbox', source=read, destination=read.copy())
        for key, val in kwargs.items():
            if isinstance(val, dict):
                data[key].update(val)
            else:
                data[key] = val
        return outcomes.evaluate('sync', data, self.settings)

    def test_sync_only_advances_after_matching_reads(self):
        self.assertEqual(self.sync(0)['outcome'], 'baseline')
        self.assertEqual(self.sync(1)['outcome'], 'unchanged')
        blocked = self.sync(2, source={'status': 'blocked'})
        self.assertEqual((blocked['outcome'], blocked['run_status']), ('blocked', 'completed'))
        self.assertEqual(blocked['last_verified_at'], self.start + 1)
        self.assertTrue(blocked['notify'])
        self.assertFalse(self.sync(3, source={'status': 'blocked'})['notify'])
        self.assertEqual(self.sync(4, source={'complete': False})['outcome'], 'partial')
        self.assertEqual(self.sync(5, destination={'through': self.start})['outcome'], 'partial')
        self.assertEqual(self.sync(6, source={'account': 'someone-else'})['outcome'], 'blocked')
        self.assertEqual(self.sync(7, destination=None)['outcome'], 'unknown')
        self.assertEqual(self.sync(8, destination={'snapshot': 'different'})['outcome'], 'failed')
        self.assertEqual(self.sync(9, run_status='failed')['last_verified_at'], self.start + 1)
        changed = self.sync(10, 'new-snapshot')
        self.assertEqual(changed['outcome'], 'changed')
        self.assertTrue(changed['notify'])
        self.assertTrue(changed['next'])
        self.assertEqual(self.sync(11, run_id='10')['outcome'], 'duplicate')
        self.assertEqual(self.sync(11, 'new-snapshot')['outcome'], 'unchanged')
        self.assertEqual(self.sync(0, run_id='old')['outcome'], 'out-of-order')
        for path in Path(self.home.name).rglob('*.json'):
            self.assertNotIn('secret', path.read_text())
            self.assertNotIn('snapshot', path.read_text())

    def test_empty_search_recommends_review_without_changing_exclusions(self):
        search = dict(mode='search', qualified=0, destination=None)
        self.assertEqual(self.sync(1, **search)['outcome'], 'baseline')
        self.assertIn('criteria', self.sync(2, **search)['next'])
        self.settings['project'] = 'other'
        self.assertEqual(self.sync(3, **search)['outcome'], 'baseline')


    def test_schedule_replay_uses_observed_completion_and_same_identity(self):
        def run(at, kind='optional', result='completed', **other):
            event = dict(at=at, kind=kind, result=result, run_id=str(at), provider='a', account='local')
            event.update(other)
            return event

        def replay(runs, candidate):
            data = dict(runs=runs, candidate=candidate, cached_remaining=0)
            return outcomes.evaluate('schedule', data, self.settings)

        error = run(1, 'direct', 'limit', finished_at=3)
        self.assertEqual(replay([error], run(2))['recommendation'], 'observe')
        active = replay([error], run(3))
        self.assertEqual(active['recommendation'], 'would-defer')
        self.assertEqual(active['until'], 21603)
        self.assertFalse(active['enforced'])
        for other in (run(5, account=None), run(5, account='other'), run(5, provider='b'),
                      run(5, 'direct'), run(5, 'urgent'), run(5, 'unknown'), run(21603)):
            self.assertEqual(replay([error], other)['recommendation'], 'observe')
        self.assertEqual(replay([error], run(5, workspace_ok=False))['recommendation'], 'check-routing')
        self.assertEqual(replay([run(1, result='routing')], run(2))['recommendation'], 'observe')
        self.assertEqual(replay([dict(error, reset_at=5)], run(5))['recommendation'], 'observe')
        self.assertEqual(replay([error, run(4, 'direct', 'limit')], run(5))['until'], 21604)
        result = replay([error, run(4, result='limit'), run(4), run(5), run(6, 'direct'), run(7)], run(8))
        self.assertEqual(result['recommendation'], 'observe')
        self.assertEqual((result['suppressed_failures'], result['lost_completions']), (1, 1))
        self.assertEqual(replay([error, run(4, result='limit')], run(21603))['recommendation'], 'observe')
        self.assertEqual(replay([error, run(6, 'direct', account='other')], run(9))['recommendation'], 'would-defer')
        self.assertEqual(replay([], run(2))['recommendation'], 'observe')
        self.assertFalse(list(Path(self.home.name).rglob('*.json')))

    def turn(self, number, kind='delivery', **other):
        turn = dict(task_id='private-ticket', kind=kind, revision=number, delivered_revision=str(number), project=self.settings['project'],
                    required=['link', 'push', 'screenshot', 'tests'])
        turn.update(other)
        return turn

    def metrics(self):
        return outcomes.evaluate('metrics', {}, self.settings)

    def test_measures_five_revisions_and_counts_repeats_separately(self):
        project = self.settings['project']
        state = {}
        complete = 'PR https://example.test/private · not pushed. Tests pending. Screenshot unavailable.'
        for i in range(5):
            state['workflow_turn'] = self.turn(i)
            outcomes.on_prompt(state, 'Open the PR', project)
            outcomes.on_stop(state, complete if i else 'Tests pending. No screenshot. Not pushed.', project)
            outcomes.on_stop(state, complete, project)
            state['workflow_turn'] = self.turn(i, 'status')
            if i == 0:
                outcomes.on_prompt(state, 'Give me the PR link', project)
                self.assertEqual(self.metrics()['pilot'], 'incomplete')
                self.assertEqual(self.metrics()['repeats'], 1)
                self.assertEqual(self.metrics()['suggestions'], [])
                outcomes.on_prompt(state, 'Link?', project)
            else:
                outcomes.on_prompt(state, 'Link?', project)  # already present
        report = self.metrics()
        self.assertEqual((report['handoffs'], report['clean'], report['repeats']), (5, 4, 2))
        self.assertEqual(report['by_field'], {'link': 2})
        self.assertEqual(report['pilot'], 'failed')
        self.assertIn('link', report['suggestions'])
        weekly = outcomes.weekly([project])
        self.assertIn('handoffs', weekly)
        self.assertNotIn('private', weekly)
        self.assertEqual(outcomes.weekly(['other']), '')
        for path in Path(self.home.name).rglob('*.json'):
            self.assertNotIn('private', path.read_text())
            self.assertNotIn('example.test', path.read_text())
        outcomes.clear(project)
        self.assertEqual(self.metrics()['handoffs'], 0)

    def test_missing_delivery_unknown_unsupported_and_excluded_cases(self):
        project = self.settings['project']
        state = dict(workflow_turn=self.turn(1))
        outcomes.on_prompt(state, 'Implement it', project)
        state['workflow_turn'] = self.turn(2, stale=['tests'])
        outcomes.on_prompt(state, 'Implement another change', project)
        outcomes.on_stop(state, 'All tests passed. Pushed.', project)
        state['workflow_turn'] = self.turn(2, 'status')
        outcomes.on_prompt(state, 'Where is that?', project)
        outcomes.on_prompt(state, 'Send me the screenshots', project)
        outcomes.on_prompt(state, 'The link is broken, fix it', project)
        outcomes.on_prompt(state, 'Format the links as plain text', project)
        state['workflow_turn'] = self.turn(3, 'status')
        outcomes.on_prompt(state, 'Link?', project)
        for turn in (self.turn(4, cancelled=True), self.turn(5, synthetic=True),
                     self.turn(6, 'ticket', read_only_violation=True)):
            outcomes.on_stop(dict(workflow_turn=turn), 'Tests passed', project)
        report = self.metrics()
        self.assertEqual(report['handoffs'], 1)
        self.assertEqual(report['unobserved'], 1)
        self.assertEqual(report['excluded'], 3)
        self.assertEqual(report['by_field'], {'screenshot': 1})
        self.assertEqual(report['unsupported_claims'], 1)
        self.assertEqual(report['unobserved_claims'], 1)
        self.assertEqual(report['read_only_violations'], 1)
        self.assertEqual(report['uncertain'], 1)

    def test_pilot_passes_with_one_repeat_and_stays_fixed_after_five(self):
        project = self.settings['project']
        state = {}
        for i in range(6):
            state['workflow_turn'] = self.turn(i, verified=['tests'])
            outcomes.on_prompt(state, 'Implement it', project)
            outcomes.on_stop(state, 'Tests passed', project)
            state['workflow_turn'] = self.turn(i, 'status')
            if i in (0, 5):
                outcomes.on_prompt(state, 'Was everything pushed?', project)
        report = self.metrics()
        self.assertEqual(report['handoffs'], 6)
        self.assertEqual(report['pilot'], 'passed')
        self.assertEqual(report['repeats'], 2)

    def test_no_pilot_credit_for_unobserved_work(self):
        for i in range(5):
            for rev in (None, str(i)):
                turn = self.turn(i, delivered_revision=rev)
                outcomes.on_stop(dict(workflow_turn=turn), 'Pushed.', self.settings['project'])
        self.assertEqual(self.metrics()['unobserved'], 5)
        self.assertNotEqual(self.metrics()['pilot'], 'passed')

    def test_corrupt_and_expired_journals_are_not_evidence(self):
        self.sync(0)
        path = next(Path(self.home.name).rglob('*.json'))
        with patch('time.time', return_value=self.start + 31 * 86400):
            self.assertEqual(self.sync(31 * 86400)['outcome'], 'baseline')
        path.write_text('{"metrics":[{"outcome":"handoff","at":%d}],"sync":[]}' % self.start)
        with self.assertRaises(ValueError):
            self.metrics()
        self.assertEqual(outcomes.weekly([self.settings['project']]), '')

    def test_dont_credit_future_results_or_count_duplicate_wakeups(self):
        event = dict(account='one', provider='local', kind='optional', at=2, run_id='a', result='limit')
        later = dict(event, run_id='b', at=3, result='completed', finished_at=10)
        replay = outcomes.evaluate('schedule', dict(runs=[event, later], candidate=dict(later, at=4)), {})
        self.assertEqual(replay['lost_completions'], 0)
        self.assertEqual(replay['recommendation'], 'duplicate')

    def test_off_topic_prompt_and_an_unclassified_followup(self):
        project = self.settings['project']
        state = dict(workflow_turn=self.turn(1))
        outcomes.on_stop(state, 'Implemented the change.', project)
        state['workflow_turn'] = self.turn(1, 'status')
        for prompt in ('Thanks for the link', 'Test this', 'Push the new version', 'Do not include screenshots'):
            outcomes.on_prompt(state, prompt, project)
        self.assertEqual(self.metrics()['repeats'], 0)
        del state['workflow_turn']
        state['task'] = dict(id='private-ticket', scope_revision=1)
        outcomes.on_prompt(state, 'Screenshots?', project)
        self.assertEqual(self.metrics()['by_field'], {'screenshot': 1})

    def test_restored_coverage_once_and_failed_run_with_blocked_read(self):
        self.sync(0)
        blocked = self.sync(1, source={'status': 'blocked'}, run_status='failed')
        self.assertEqual((blocked['outcome'], blocked['run_status']), ('blocked', 'failed'))
        row = json.loads(next(Path(self.home.name).rglob('*.json')).read_text())['sync'][-1]
        self.assertEqual((row.get('run_status'), row['outcome']), ('failed', 'blocked'))
        recovered = self.sync(2)
        self.assertEqual(recovered['outcome'], 'unchanged')
        self.assertTrue(recovered['notify'])
        self.assertFalse(self.sync(3)['notify'])
        with self.assertRaises(ValueError):
            self.sync(4, account='unknown', source={'account': 'unknown'}, destination={'account': 'unknown'})


if __name__ == '__main__':
    unittest.main()
