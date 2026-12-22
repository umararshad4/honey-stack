"""Synthetic exports only. No real identities, credentials or live sources."""
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import unittest

from helpers import REPO, TempHome
from honey.workflow_business import evaluate


DAY = '2026-07-01'
SETTINGS = dict(country='AA', excluded_companies=['Example Excluded'], excluded_countries=['XX'],
                excluded_employers=['Example Private'])


def lead(name, **updates):
    row = dict(buyer=name, client=name, country='BB', clientCountry='BB', kind='contract',
               status='new', url='https://example.org/job/' + name, checked=DAY, verified=True,
               deadline='2026-07-04', need='Retest login', route='Application form', remote=True,
               eligible_from=['AA'], upfront=0, proof=dict(link='https://example.org/demo',
                                                            approved=True, public=True))
    return {**row, **updates}


class Business(unittest.TestCase):
    def test_documented_cli_examples_are_read_only(self):
        with TempHome() as folder:
            home = Path(folder, 'home')

            def cli(*args, data=''):
                return subprocess.check_output(
                    [sys.executable, str(Path(REPO, 'bin/honey')), 'workflows', *args],
                    input=data, text=True, encoding='utf-8', cwd=folder,
                    env=dict(os.environ, HONEY_HOME=str(home), PYTHONUTF8='1'))

            def snapshot():
                return {p: p.read_bytes() for p in Path(folder).rglob('*') if p.is_file()}

            cli('setup', '--apply', '--input', '-', data='{"country":"CA","groups":["business","personal"]}')
            initial = snapshot()
            doc = Path(REPO, 'docs/workflow-business.md').read_text(encoding='utf-8')
            cases = re.findall(r'## (\w+)\n.*?```json\n(.*?)```', doc, re.S)
            results = {name: json.loads(cli('evaluate', name, data=data)) for name, data in cases}
            self.assertEqual(results['leads']['matches'][0]['buyer'], 'Studio')
            self.assertEqual(results['proposal']['cap_cents'], 4196)
            self.assertEqual(results['profile']['status'], 'draft')
            self.assertEqual(results['usage']['difference_cents'], '0.985000')
            self.assertEqual(results['finance']['gaps'], [])
            self.assertEqual(snapshot(), initial)

    def screen(self, existing, fresh=()):
        return evaluate('leads', dict(as_of=DAY, snapshot='2026-06-29', existing=existing,
                                      fresh=list(fresh)), SETTINGS)

    def test_exclusions_before_ranking_and_no_private_evidence(self):
        rows = [lead('CV', kind='resume', starred=True),
                lead('Agency', client='EXAMPLE-Excluded Ltd.'),
                lead('Unknown', client='TBD'), lead('Location', clientCountry='XX'),
                lead('Local', remote=False), lead('Paid', upfront=10),
                lead('Old', deadline=DAY), lead('Stale', checked='2026-06-28'),
                lead('Unapproved', proof=dict(approved=False, public=True, link='https://example.org/private')),
                lead('Cookie', proof=dict(approved=True, public=True, link='https://example.org/demo?key=abc')),
                lead('Existing', kind='tender')]
        result = self.screen(rows, [lead('Direct', kind='buyer'), lead('Job'), lead('Extra')])
        self.assertEqual([(x['buyer'], x['origin']) for x in result['matches']],
                         [('Existing', 'existing'), ('Direct', 'fresh'), ('Job', 'fresh')])
        self.assertEqual(result['matches'][0]['proof'], 'https://example.org/demo')
        self.assertNotIn('https://example.org/private', str(result))
        self.assertNotIn('key=abc', str(result))
        self.assertEqual(result['needs_verification']['client'], 1)
        self.assertEqual(result['needs_verification']['proof'], 2)
        self.assertEqual(result['snapshot'], '2026-06-29')

    def test_suppression_carries_across_fresh_results(self):
        for status in ('declined', 'opt-out', 'contacted', 'suppressed', 'pending'):
            result = self.screen([lead('Agency', status=status, client='Buyer')],
                                 [lead('buyer'), lead('Other', client='AGENCY')])
            self.assertEqual(result['matches'], [])
            self.assertTrue(result['excluded'])
        self.assertFalse(self.screen([lead('Partner', kind='partner'), lead('Product', kind='listing')])['matches'])

    def test_proposal_recomputes_draft_without_inventing_receipts(self):
        data = dict(service='Retest', quantity=3, unit_cents=1049, extra_units=1, currency='USD',
                    assumptions='One environment', advertised_cents=9000)
        result = evaluate('proposal', data, {})
        self.assertEqual((result['estimate_cents'], result['cap_cents']), (3147, 4196))
        self.assertIsNone(result['received_cents'])
        self.assertIn('USD 31.47', result['email'])
        data.update(quantity=5, replies=2, paid_trials=1, received_cents=2000)
        updated = evaluate('proposal', data, {})
        self.assertEqual(updated['received_cents'], 2000)
        self.assertIn('USD 52.45', updated['email'])
        self.assertIn('USD 62.94', updated['email'])
        self.assertNotIn('USD 31.47', updated['email'])
        for qty in (-1, 0, True, 2.5, '3'):
            with self.assertRaises(ValueError):
                evaluate('proposal', dict(data, quantity=qty), {})

    def test_profile_must_match_and_exclude_private_employers(self):
        entry = dict(employer='Example Private Ltd', start='2020-06', end='2024-04')
        view = dict(image='headshot', visibility='network', experience=[entry])
        after = dict(view, visibility='public', experience=[entry, dict(entry, employer='Studio')])
        data = dict(target='work', accounts=['work'], before=view, after=after)
        for accounts in ([], ['personal'], ['work', 'work']):
            blocked = evaluate('profile', dict(data, accounts=accounts), SETTINGS)
            self.assertNotIn('after', blocked)
        result = evaluate('profile', data, SETTINGS)
        self.assertEqual(result['after']['experience'], [dict(entry, employer='Studio')])
        self.assertEqual(result['before']['experience'], [])
        self.assertEqual(result['after']['visibility'], 'public')
        self.assertEqual(result['omitted'], {'before': 1, 'after': 1})
        self.assertNotIn('Example Private', str(result))
        self.assertEqual(len(after['experience']), 2)

    def test_finance_requires_dated_matching_sources(self):
        source = dict(jurisdiction='AA', currency='USD', url='https://example.org/rates',
                      published='2026-06-10', checked=DAY, expires='2026-08-01', primary=True, read=True,
                      rate='variable', fees='monthly', eligibility='residents', tax='depends',
                      access='30 days notice')
        data = dict(as_of=DAY, jurisdiction='AA', currency='USD', sources=[source])
        result = evaluate('finance', data, {})
        self.assertEqual(result['evidence'][0]['fees'], 'monthly')
        for change in (dict(expires='2026-06-30'), dict(checked='2026-06-11'), dict(read=False),
                       dict(primary=False), dict(currency='ABC'), dict(jurisdiction='BB'), dict(tax='')):
            result = evaluate('finance', dict(data, sources=[dict(source, **change)]), {})
            self.assertEqual(result['evidence'], [])
            self.assertTrue(result['gaps'])
            self.assertNotIn('variable', str(result))

    def test_usage_deduplicates_and_respects_fork_reset_account_and_period(self):
        scope = dict(provider='P', account='project', model='M', currency='USD',
                     start='2026-07-01T00:00:00+05:00', end='2026-07-02T00:00:00+05:00')
        counts = dict(input=50, output=2, cache_write=4, cache_read=1)
        event = dict(provider='P', account='project', model='M', unit='tokens',
                     at='2026-06-30T20:00:00Z', id='a', counts=counts)
        fork = dict(event, id='b', stream='child', baseline=counts, counts=dict(counts, input=60))
        reset = dict(event, id='c', stream='child', reset=True, at='2026-07-01T01:30:00+05:00',
                     counts=dict(counts, input=10))
        rows = [event, event, reset, fork, dict(event, id='d', at=scope['end']),
                dict(event, id='e', account='other')]
        result = evaluate('usage', dict(scope=scope, events=rows), {})
        self.assertEqual(result['tokens'], dict(input=70, output=4, cache_write=8, cache_read=2))
        self.assertEqual(result['duplicates'], 1)
        self.assertEqual(result['outside_period'], 1)
        self.assertIn('identity or units', result['gaps'])
        self.assertIn('invoice', result['gaps'])
        self.assertIsNone(result['invoice_cents'])
        self.assertIsNone(result['difference_cents'])
        invoice = dict(scope=scope, cents=100, basis='api')
        rates = dict(input=1000000, output=2000000, cache_write=500000, cache_read=500000)
        data = dict(scope=scope, events=rows[:4], rates=rates, invoice=invoice, quota_percent=64, app_cents=10)
        result = evaluate('usage', data, {})
        self.assertEqual(result['estimate_cents'], '83.000000')
        self.assertEqual(result['difference_cents'], '17.000000')
        self.assertEqual(result['quota_percent'], 64)
        self.assertEqual(result['app_cents'], 10)
        for change in [dict(basis='subscription'), dict(scope=dict(scope, account='other'))]:
            result = evaluate('usage', dict(data, invoice=dict(invoice, **change)), {})
            self.assertIsNone(result['difference_cents'])
        incomplete = [dict(event, stream='fork'), dict(event, stream='fork', id='b', counts=dict(counts, input=1))]
        result = evaluate('usage', dict(data, events=incomplete), {})
        self.assertIn('baseline', result['gaps'])
        self.assertIn('counter decrease', result['gaps'])
        self.assertIsNone(result['difference_cents'])

    def test_empty_or_unusable_evidence_never_implies_free_usage_or_contact_permission(self):
        with self.assertRaises(ValueError):
            evaluate('profile', dict(target='a', accounts=['a'], before={}, after={}), {})
        with self.assertRaises(ValueError):
            evaluate('leads', dict(as_of=DAY, snapshot=DAY, existing=[False], fresh=[]), {})
        held = self.screen([lead('Office', status='opt-out')], [lead('Office', status='new')])
        self.assertEqual(held['matches'], [])
        self.assertTrue(self.screen([])['needs_verification'])
        self.assertEqual(self.screen([lead('Remote', eligible_from=['CC'])])['matches'], [])
        self.assertEqual(self.screen([lead('Bad', proof=dict(approved=True, public=True,
                                                           link='https://localhost/demo'))])['matches'], [])
        rates = dict(input=100, output=100, cache_write=50, cache_read=0)
        scope = dict(provider='P', account='project', model='M', currency='USD',
                     start='2026-07-01T00:00:00Z', end='2026-07-02T00:00:00Z')
        result = evaluate('usage', dict(scope=scope, events=[], rates=rates), {})
        self.assertIsNone(result['estimate_cents'])
        self.assertIn('usage records', result['gaps'])


if __name__ == '__main__':
    unittest.main()
