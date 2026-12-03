"""Learned rules reach the agent: clean text, specific scopes first, overflow matched per prompt (#81)."""
import json
import os
from pathlib import Path
import unittest
from unittest.mock import patch

from helpers import hook, ctx_text, TempHome


class RuleInjection(unittest.TestCase):
    def setUp(self):
        self.tmp = TempHome()
        self.addCleanup(self.tmp.cleanup)
        self.env = patch.dict(os.environ, HONEY_HOME=self.tmp.name, HONEY_NO_AUTOUPDATE='1')
        self.env.start()
        self.addCleanup(self.env.stop)
        from honey.rsi import curate
        self.curate = curate
        self.cwd = self.tmp.name

    def rule(self, when, then, scope='global', severity=2):
        return self.curate.new_bullet(when, then, scope, 'preference', 'observed', severity, [], 'active')

    def save(self, rows):
        self.curate.save(rows)

    def event(self, name, sid='s', **fields):
        return hook('claude', dict({'session_id': sid, 'cwd': self.cwd, 'hook_event_name': name}, **fields))

    def test_repeated_keywords_are_removed(self):
        b = self.rule('WHEN WHEN the user asks whether a fix is tested', 'THEN THEN name each stage verified')
        self.assertEqual((b['when'], b['then']), ('the user asks whether a fix is tested', 'name each stage verified'))
        legacy = dict(b, when='WHEN WHEN drafting a post', then='WHEN drafting that copy THEN keep it compact')
        self.assertEqual(self.curate.line(legacy), f"- WHEN drafting a post → keep it compact [{b['id']}]")
        self.save([legacy])
        self.curate.maintain()
        row = self.curate.load()[0]
        self.assertEqual((row['when'], row['then']), ('drafting a post', 'keep it compact'))

    def test_project_rules_are_not_crowded_out_by_global_ones(self):
        from honey import paths
        project = paths.project_slug(self.cwd)
        filler = [self.rule(f'the user asks about topic number {i} in great detail please', 'x' * 180, severity=3)
                  for i in range(12)]
        mine = self.rule('screenshots are saved for this project', 'write them under the project screenshot root',
                         scope=f'project:{project}', severity=1)
        self.save(filler + [mine])
        text, ids = self.curate.brief('claude', project)
        self.assertIn(mine['id'], ids)
        self.assertLessEqual(len(text), self.curate.BRIEF_MAX)

    def test_overflow_rule_is_added_once_when_the_prompt_matches(self):
        filler = [self.rule(f'the user asks about topic number {i} in great detail please', 'x' * 180, severity=3)
                  for i in range(12)]
        target = self.rule('the user asks for a playwright screenshot of the dashboard',
                           'save it under the session screenshot root ' + 'and name it after the page ' * 5, severity=1)
        self.save(filler + [target])
        self.assertNotIn(target['id'], self.curate.brief('claude', '')[1])
        self.event('SessionStart', source='startup')
        out = ctx_text(self.event('UserPromptSubmit', prompt='take a playwright screenshot of the billing dashboard'))
        self.assertIn(target['id'], out)
        self.assertIn('save it under the session screenshot root', out)
        again = ctx_text(self.event('UserPromptSubmit', prompt='another playwright screenshot of the dashboard'))
        self.assertNotIn(target['id'], again)
        unrelated = ctx_text(self.event('UserPromptSubmit', sid='other', prompt='rename the variable in utils'))
        self.assertNotIn(target['id'], unrelated)

    def test_holdout_sessions_get_no_matched_rules(self):
        target = self.rule('the user asks for a playwright screenshot of the dashboard', 'save it under the root')
        self.save([target])
        self.event('SessionStart', source='startup')
        state_file = Path(self.tmp.name, 'state/sessions/claude-s.json')
        state = json.loads(state_file.read_text(encoding='utf-8'))
        state.update(holdout=True, brief_ids=[])
        state_file.write_text(json.dumps(state), encoding='utf-8')
        out = ctx_text(self.event('UserPromptSubmit', prompt='take a playwright screenshot of the dashboard'))
        self.assertNotIn(target['id'], out)


if __name__ == '__main__':
    unittest.main()
