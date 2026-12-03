"""Host boilerplate, attachment notices and status questions never become user asks or skill ideas (#87-#89)."""
import os
import unittest
from unittest.mock import patch

from helpers import TempHome
from honey import paths
from honey.rsi import coach, signals, store, text


class Noise(unittest.TestCase):
    def setUp(self):
        self.tmp = TempHome()
        self.addCleanup(self.tmp.cleanup)
        env = patch.dict(os.environ, HONEY_HOME=self.tmp.name)
        env.start()
        self.addCleanup(env.stop)

    def test_host_turns_are_system_and_wrapped_user_words_are_kept(self):
        for p in ['This is an app-generated request for a suggestion.', 'Note: the T3 server restarted, and this work',
                  'Update on pull request #4 (https://github.com/x/y/pull/4)', 'Background command completed (exit 1): x',
                  'Continue where you left off. Your last turn was interrupted.']:
            self.assertEqual(signals.origin(p), 'system', p)
        wrapped = 'You are in a side chat beside the main thread.\n\nUse t3_thread_read.\n\nUser message:\nCan we lint with bun?'
        self.assertEqual(signals.unwrap(wrapped), 'Can we lint with bun?')
        self.assertEqual(signals.origin(signals.unwrap('Context handoff (full_thread_summary):\nno user message here')), 'system')
        self.assertEqual(signals.unwrap('fix the login page'), 'fix the login page')

    def test_attachment_notice_is_not_part_of_the_ask(self):
        q = 'fix that\n\n[Attached image "image.png" is saved at: ~/.t3/userdata/attachments/995c.png]'
        self.assertEqual(text.strip_attachments(q), 'fix that')

    def asks(self, prompts):
        for n, q in enumerate(prompts):
            store.append_jsonl(paths.path('events', '2026-12', f'claude-s{n % 3}.jsonl'),
                               {'e': 'prompt', 'origin': 'user', 'q': q, 'ts': text.now(), 't': n})

    def test_status_questions_and_attachments_form_no_skill_idea(self):
        self.asks(['how much fucking time needed?', 'how much time its gonna take?', 'why is it taking so much time?',
                   'how much time will this take bro?'] +
                  [f'look at this {w}\n\n[Attached image "image.png" is saved at: ~/.t3/userdata/attachments/{w}.png]'
                   for w in ('one', 'two', 'three', 'four')])
        self.assertEqual(coach.request_clusters(), [])

    def test_real_repeated_task_still_clusters(self):
        self.asks(['generate the weekly invoice report csv for finance'] * 4)
        self.assertEqual(len(coach.request_clusters()), 1)


if __name__ == '__main__':
    unittest.main()
