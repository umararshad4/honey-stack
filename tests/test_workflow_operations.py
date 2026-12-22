"""Offline workflow tests using synthetic records only."""
import json
import unittest

import helpers
from honey.workflow_operations import evaluate


class Production(unittest.TestCase):
    def setUp(self):
        self.manifest = dict(environment='production', revision='abc', scope='language change',
                             day='2026-12-22', shell='zsh', targets=['item-x', 'item-y'],
                             exclusions=['skip-me'], backup_required=True)
        self.operation = dict(phase='apply', plan=self.manifest, current=self.manifest,
                              access=True, inspected=True, writes=True, notifications=False,
                              paid=False, recovery='backup', authorized=True)

    def check(self, **overrides):
        return evaluate('production', dict(self.operation, **overrides), {})

    def test_exact_target_set_and_plan_identity(self):
        current = dict(self.manifest, targets=['item-x', 'item-z'])
        result = self.check(current=current, argv=['./locale', '--apply'])
        self.assertEqual('blocked', result['status'])
        self.assertEqual((1, 1), (result['missing'], result['added']))
        self.assertNotIn('command', result)
        self.assertNotIn('item-', json.dumps(result))
        for change in (dict(revision='def'), dict(scope='cleanup'), dict(exclusions=[]),
                       dict(day='2026-12-23'), dict(environment='stage')):
            self.assertEqual('blocked', self.check(current=dict(self.manifest, **change))['status'])
        self.assertEqual('matched', self.check(current=dict(self.manifest, targets=['item-y', 'item-x']))['status'])

    def test_production_command_is_only_a_reviewed_draft(self):
        args = ['./locale', '--dry-run', 'new language']
        result = self.check(phase='simulate', writes=False, argv=args)
        self.assertEqual("./locale --dry-run 'new language'", result['command'])
        self.assertEqual('matched', result['status'])
        self.assertIn('expected', result)
        for key in ('writes', 'paid', 'notifications'):
            effects = dict(writes=False, paid=False, notifications=False)
            effects[key] = True
            self.assertNotIn('command', self.check(phase='simulate', argv=args, **effects))
        for secret in ('--password=hidden', 'item-y', 'skip-me', 'https://example.org/?apikey=abc'):
            self.assertNotIn('command', self.check(phase='simulate', writes=False, argv=['./locale', secret]))
        for args in (['sh', '-c', 'echo data'], ['./locale', '--id-item-x'], ['./locale', '--apply']):
            self.assertNotIn('command', self.check(phase='inspect', writes=False, argv=args))
        for issue in (dict(access=False), dict(inspected=False), dict(recovery='none'), dict(authorized=False),
                      dict(interrupted=True), dict(notifications=None), dict(authorized=1)):
            self.assertEqual('blocked', self.check(**issue)['status'])
        empty = dict(self.manifest, targets=[])
        self.assertEqual('empty', self.check(plan=empty, current=empty)['status'])

    def test_changed_effects_and_unreviewed_commands_never_match(self):
        for issue in (dict(notifications=True), dict(paid=True), dict(argv=['./unreviewed']),
                      dict(current=dict(self.manifest, expected_notifications=['item-x']))):
            self.assertEqual('blocked', self.check(**issue)['status'])
        result = self.check(phase='simulate', writes=False, argv=['./locale', '--apply'])
        self.assertNotIn('command', result)
        self.assertEqual('blocked', result['status'])
        self.assertEqual(['access'], evaluate('production', {'phase': 'inspect', 'access': False}, {})['gaps'])
        approved = dict(self.manifest, argv=['./locale', '--apply'])
        result = self.check(plan=approved, current=approved, argv=approved['argv'])
        self.assertEqual('./locale --apply', result['command'])

    def test_interrupted_cleanup_is_reconciled_before_retry(self):
        job = dict(self.manifest, scope='deleted records')
        verified = dict(plan=job, current=job, phase='verify', writes=False, interrupted=True,
                        changed=['item-y', 'item-x'], notified=[])
        self.assertEqual('matched', self.check(**verified)['status'])
        partial = self.check(**dict(verified, changed=['item-x', 'skip-me', 'item-x'], notified=['item-x']))
        self.assertEqual((1, 1, 1, 1), (partial['unchanged'], partial['excluded_changed'],
                                      partial['duplicates'], partial['unexpected_notifications']))
        self.assertEqual('blocked', partial['status'])
        self.assertNotIn('skip-me', json.dumps(partial))


class Drafts(unittest.TestCase):
    def setUp(self):
        self.row = dict(at='2026-12-21T23:00:00-01:00', project='editor', ticket='DEMO-42',
                        revision='r2', work='Fixed reassignment', test='Browser checks',
                        tested_revision='r2', result='passed')
        self.request = dict(day='2026-12-22', project='editor', rows=[self.row])

    def draft(self, **changes):
        return evaluate('reports', dict(self.request, **changes), {'timezone': 'UTC', 'lines': 1})

    def test_project_day_and_commit_evidence(self):
        rows = [self.row, dict(self.row, work='Duplicate checkout'), dict(self.row, project='other'),
                dict(self.row, ticket='DEMO-1', at='2026-12-21T23:59:59Z'),
                dict(self.row, ticket='DEMO-2', revision='r3', work='Updated labels')]
        before = json.dumps(rows)
        result = self.draft(rows=rows)
        self.assertEqual(before, json.dumps(rows))
        self.assertEqual(['Fixed reassignment (DEMO-42). Browser checks passed.',
                          'Updated labels (DEMO-2).'], result['resourcehub'])
        self.assertIn('Browser checks passed', result['asana']['DEMO-42'])
        self.assertIn('stale', result['asana']['DEMO-2'])
        self.assertTrue(result['gaps'])
        self.assertEqual(['Fixed reassignment (DEMO-42).', 'Browser checks passed.'],
                         self.draft(lines=2)['resourcehub'])

    def test_conflicting_result_and_missing_test_do_not_become_passes(self):
        result = self.draft(rows=[self.row, dict(self.row, result='failed')], lines=2)
        self.assertEqual(['Fixed reassignment.', 'DEMO-42'], result['resourcehub'])
        self.assertIn('Conflicting', result['asana']['DEMO-42'])
        self.assertNotIn('passed', str(result))

    def test_profile_zone_rolls_over_even_when_utc_is_previous_day(self):
        settings = {'project': 'editor', 'timezone': 'Asia/Tokyo'}
        request = dict(day='2026-12-22', rows=[dict(self.row, at='2026-12-21T15:00:00Z')])
        try:
            result = evaluate('reports', request, settings)
        except ValueError as exc:
            # Minimal Python installations without an IANA database must fail closed.
            from zoneinfo import ZoneInfo, ZoneInfoNotFoundError
            with self.assertRaises(ZoneInfoNotFoundError):
                ZoneInfo('Asia/Tokyo')
            self.assertIn('timezone', str(exc))
        else:
            self.assertEqual(['DEMO-42'], list(result['asana']))

    def test_project_profile_limits_mixed_inputs(self):
        settings = {'project': 'scope', 'timezone': 'UTC'}
        row = dict(self.row)
        del row['project']
        request = dict(day='2026-12-22', rows=[row, dict(self.row, ticket='OTHER')])
        self.assertEqual(['DEMO-42'], list(evaluate('reports', request, settings)['asana']))
        with self.assertRaises(ValueError):
            evaluate('reports', dict(request, project='mismatch'), settings)

    def test_missing_days_do_not_fill_records(self):
        result = self.draft(rows=[], since='2026-12-18', recorded=['2026-12-21'])
        self.assertEqual(['2026-12-18', '2026-12-22'], result['missing_days'])
        self.assertEqual([], result['resourcehub'])
        self.assertEqual({}, result['asana'])

    def test_uncertain_time_missing_ticket_and_private_text(self):
        rows = [dict(self.row, at='2026-12-22T00:00:00'), dict(self.row, ticket=None),
                dict(self.row, work='Internal https://private.example.com'), dict(self.row, work='=BAD()')]
        result = self.draft(rows=rows)
        self.assertTrue(result['gaps'])
        self.assertEqual([], result['resourcehub'])
        self.assertNotIn('private.example.com', json.dumps(result))


class AccessAndRelease(unittest.TestCase):
    def test_access_is_bound_to_account_target_and_method(self):
        probe = dict(method='BrowserX', host_matches=True, account_matches=True, signed_in=True,
                     human_required=False, readable=True)

        def check(**changes):
            return evaluate('access', dict(probe, **changes), {'browser': 'BrowserX'})

        self.assertEqual('matched', check()['status'])
        for issue in (dict(account_matches=False), dict(host_matches=False), dict(signed_in=False),
                      dict(human_required=True), dict(readable=None), dict(requested='BrowserY')):
            self.assertEqual('blocked', check(**issue)['status'])
        result = check(requested='BrowserY', fallback='BrowserX', unavailable=True)
        self.assertEqual('matched', result['status'])
        self.assertEqual('BrowserX', result['method'])
        self.assertTrue(result['fallback'])

    def test_default_means_probe_actual_method(self):
        probe = dict(method='BrowserY', host_matches=True, account_matches=True, signed_in=True,
                     human_required=False, readable=True)
        self.assertFalse(evaluate('access', probe, {'browser': 'default'})['fallback'])

    def test_release_separates_published_installed_and_running(self):
        build = dict(version='1.2.3', revision='aabbcc9')
        release = dict(source=build, published=build, installed=build,
                       running=dict(version='1.2.2', revision='aabbcc8'))
        result = evaluate('release', release, {})
        self.assertEqual('1.2.2', result['running']['version'])
        self.assertEqual(['running'], result['gaps'])
        self.assertEqual('matched', evaluate('release', dict(release, running=build), {})['status'])
        self.assertEqual(['published'], evaluate('release', dict(release, running=build, published=None), {})['gaps'])
        with self.assertRaises(ValueError):
            evaluate('release', dict(source=dict(build, version='1.3')), {})

    def test_plugin_cache_and_running_ui_need_separate_evidence(self):
        build = dict(version='3.0.1', revision='aabbcc9')
        host = dict(cache=build, trusted=True, events=True)
        data = dict(source=build, published=build, installed=build, running=build, visual=True,
                    hosts={'codex': host, 'claude': dict(host, events=False)},
                    required_icons=['small', 'large'], icons=['large'], changelog=False)
        gaps = evaluate('release', data, {})['gaps']
        self.assertIn('claude.events', gaps)
        self.assertNotIn('codex.events', gaps)
        self.assertIn('surface', gaps)
        self.assertIn('icons', gaps)
        self.assertIn('changelog', gaps)
        data.update(hosts={'codex': host, 'claude': host}, relaunched=True,
                    relaunch_authorized=True, surface_checked=True, icons=['large', 'small'], changelog=True)
        self.assertEqual([], evaluate('release', data, {})['gaps'])


if __name__ == '__main__':
    unittest.main()
