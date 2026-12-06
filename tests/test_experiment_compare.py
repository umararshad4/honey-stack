"""Untrusted report files are data; reject ambiguous comparisons before emitting rankings."""
import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

from helpers import REPO


class Compare(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.one = self.root / 'one.json'
        self.two = self.root / 'two.json'
        self.base = dict(schema_version=1, name='A', task='task', model='model', baseline='rev',
                         elapsed_seconds=3, delusional=True, checks=[{'id': 'a', 'status': 'failed'}])
        self.one.write_text(json.dumps(self.base), encoding='utf-8')

    def compare(self, *files, code=0):
        p = subprocess.run([sys.executable, str(Path(REPO, 'bin/honey')), 'experiment', 'compare',
                            *map(str, files), '--json'], capture_output=True, text=True, timeout=5)
        self.assertEqual(p.returncode, code, p.stderr)
        self.assertNotIn('Traceback', p.stderr)
        if code:
            self.assertTrue(p.stderr.strip())
            self.assertFalse(p.stdout.strip())
            return
        return json.loads(p.stdout)

    def test_incomplete_leader_has_no_winner_and_rank_ties_are_explicit(self):
        self.two.write_text(json.dumps(dict(self.base, name='B', checks=[{'id': 'a', 'status': 'skipped'}])),
                            encoding='utf-8')
        r = self.compare(self.one, self.two)
        self.assertIsNone(r['winner'])
        self.assertEqual([row['name'] for row in r['ranking']], ['B', 'A'])
        self.two.write_text(json.dumps(dict(self.base, name='B', elapsed_seconds=0)), encoding='utf-8')
        r = self.compare(self.one, self.two)
        self.assertEqual([row['rank'] for row in r['ranking']], [1, 1])

    def test_rejects_ambiguous_or_nonregular_files_and_count_limits(self):
        body = json.dumps(dict(self.base, name='B'))
        for value in (body.replace('"name":', '"name":"ignored","name":'), body.replace(': 1,', ': true,', 1),
                      body.replace('"failed"', '[]'), '[]', '[' * 2800 + ']' * 2800,
                      body + ' ' * (2 * 1024 * 1024)):
            self.two.write_text(value, encoding='utf-8')
            self.compare(self.one, self.two, code=2)
        self.compare(self.one, self.root, code=2)
        self.compare(self.one, code=2)
        self.compare(*[self.one] * 21, code=2)
        if hasattr(os, 'mkfifo'):
            fifo = self.root / 'pipe'
            os.mkfifo(fifo)
            self.compare(self.one, fifo, code=2)


if __name__ == '__main__':
    unittest.main()
