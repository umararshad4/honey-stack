"""Current-turn guidance. Never interpret a stored setting as approval."""
from __future__ import annotations

import os
import re
import subprocess

from honey import automatic, paths, recall, tasks, workflows

SAVE = re.compile(r"always use (one|two|1|2) lines? for this project['’]s daily (?:recap|report)[.!]?", re.I)
LINES = re.compile(r"\b(one|two|1|2) lines?\b")
DELIVERY = re.compile(r'\b(?:push|merge|deploy|ship|commit|(?:create|open|raise|update) (?:a |the )?(?:pr|pull request))\b')
BUILD = re.compile(r'\b(?:implement|fix|refactor|build|patch|code up|add tests?|test both portals)\b')
NEGATED = re.compile(r"\b(?:do not|don['’]?t|never|without|no)\b[^.,;\n]*")
DOMAINS = (
    ('reports', r'daily (?:report|recap|summary)|resourcehub|what did i do|work description|asana update'),
    ('sync', r'sync(?:ed|ing)?|gmail (?:check|access)'),
    ('schedule', r'automations?|scheduled (?:runs?|jobs?|tasks?)|quota (?:pause|limit)'),
    ('usage', r'ai costs?|tokens?|ai usage|usage costs?|api (?:cost|spend)|provider usage|invoices?'),
    ('finance', r'savings?|bank(?:ing)?|tax(?:es)?|personal finance'),
    ('proposal', r'proposal|client estimate|quote for'),
    ('leads', r'(?:find|screen|hunt|research|qualify) (?:new |potential )?(?:clients?|buyers?|leads?|jobs?)|prospects?|outreach'),
    ('profile', r'linkedin|public profile|profile visibility'),
    ('release', r'installed (?:version|copy|build)|release version|latest release|running version|changelog|plugin version'),
    ('access', r'browser|signed in|sign.in|login|cra|browser profile'),
)
HINTS = {
    'ticket': 'Read the ticket, history, comments, attachments and linked requirements. Explain decisions, gaps and inaccessible links briefly. No changes.',
    'design': 'Design artifacts only. Leave source, installs and live configuration unchanged.',
    'review': 'Review the exact head against the ticket, comments, attachments and linked decisions. Report per-requirement gaps. No edits or posting.',
    'status': 'Answer only the requested status or link. Refresh the exact remote with gh if relevant. A merge does not prove deployment.',
    'reports': 'Draft only. Group by local date, project and ticket. Start with work performed and actual tests. Preserve hours, tracked days and submissions.',
    'access': 'Probe the intended browser, account and target read first. Report the actual method and access gaps. Stop at login or identity mismatch.',
    'release': 'Check source, semver, changelog, published artifact, installed and running copies separately. Verify each host and visible changes when applicable. No implicit install or relaunch.',
    'leads': 'Review existing leads first. Check original source, buyer and end client, eligibility, deadline, opt-outs and approved public proof. Up to three qualified matches. No spend, applications or outreach.',
    'proposal': 'Draft only. Derive scope, price, cap, assumptions and email from one calculation. Separate offers from payments.',
    'profile': 'Verify identity and visibility. Prepare a private before/after with dates and exclusions. No implicit public edit.',
    'usage': 'Match account, window, model, timezone and units. Dedupe messages and cumulative counters. Separate cache, quota, estimates, invoices and unknowns.',
    'finance': 'Refresh dated primary sources for jurisdiction, eligibility, liquidity, currency, fees, taxes and uncertainty. No transactions.',
    'sync': 'Verify source and destination coverage. Preserve the last verified watermark on gaps. Summarize changes or newly blocked access. No automatic retry.',
    'schedule': 'Check routing independently of account quota. Simulate only before optional launches. Never defer direct or urgent work or edit schedules.',
}
ERRORS = (ValueError, OSError, subprocess.SubprocessError)


def classify(prompt, previous=None):
    body = recall.action_text(prompt).lower().strip()
    if not body:
        return None
    if re.fullmatch(r'(?:continue|keep going|resume)[.!]?', body):
        return previous if previous in ('ticket', 'review', 'design', 'implementation', 'reports') else None
    if previous in ('implementation', 'delivery', 'status', 'review') and re.fullmatch(
            r'(?:please |give me |show me |any |the |where are |where is |are |it |is |ticket |and |pr )*'
            r'(?:links?|pushed|screenshots?|test results?|all stages|tested)[?!.]*', body):
        return 'status'
    if previous == 'reports' and LINES.match(body):
        return 'reports'
    # A ticket title or quoted instruction is not an additional user action.
    lead = re.match(r'^(?:please |just |only )*(read|review|check|explain|inspect)\b', body)
    if lead and re.search(r'\b(?:pr|pull request|ticket|asana|issue)\b', NEGATED.sub('', body)):
        first = re.split(r'[:.\n]|\b(?:says|about|entitled|titled|called)\b', body, 1)[0]
        follow = re.search(r'\b(?:and|then|also) (?:then )?(?:please )?(.*)', first)
        if not follow or not (BUILD.match(follow[1]) or DELIVERY.match(follow[1])):
            return 'review' if re.search(r'\b(?:pr|pull request)\b', first) or lead[1] == 'review' else 'ticket'
        body = follow[1]
    if re.search(r'\bdesign (?:it |this )?(?:first|only)\b|leave the installed plugin unchanged', body):
        return 'design'
    actions = NEGATED.sub('', body)
    if re.match(r'^(?:please )?(?:draft|find|screen|compare|review|check|write|prepare|calculate|summarize)\b', body):
        for kind, pattern in DOMAINS:
            if re.search(r'\b(?:' + pattern + r')\b', body):
                return kind
    if re.search(r'\b(?:production|prod|dry[ -]run)\b', body):
        if (not tasks.INSPECT.search(body) and re.match(
                r'^(?:please )?(?:open|create|raise|update|merge) (?:a |the |this |my )?(?:pr|pull request)\b', actions)):
            return 'delivery'
        if BUILD.match(actions) and not re.search(r'\b(?:on|in|to|against) prod(?:uction)?\b', actions):
            return 'implementation'
        return 'production'
    if re.search(r'^(?:just (?:the )?(?:link|url)|(?:is|was|has|did|have|are|what|where)\b.*\b'
                 r'(?:push(?:ed)?|pr|merged|deployed|tested|all stages|implemented|ticket link)\b)', body):
        return 'status'
    if not tasks.INSPECT.search(body) and not re.match(r'^(?:why|how|what|should|when|did|is|are|was|can i|could i)\b', body):
        if DELIVERY.search(actions) and not re.search(r'^(?:read|check|review|explain|how|why)\b(?!.*\band )', body):
            return 'delivery'
        if BUILD.search(actions) and not re.search(r'^(?:how|why|what|explain)\b', body):
            return 'implementation'
    if re.search(r'\b(?:pr|pull request|review the diff|review this diff)\b', body):
        return 'review'
    for kind, pattern in DOMAINS:
        if re.search(r'\b(?:' + pattern + r')\b', body):
            return kind
    if re.search(r'\b(?:ticket|asana|issue)\b|\b[a-z]{2,10}-\d+\b', body):
        return 'ticket'
    return None


def _lines(value):
    return 2 if value.lower() in ('two', '2') else 1


def _production_action(body):
    if re.search(r'\b(?:command|script|give me|prepare|show me)\b', body):
        return 'prepare'
    if tasks.INSPECT.search(body) or re.match(r'^(?:check|inspect|read|what|how|why|is|did|should|can i)\b', body):
        return 'inspect'
    actions = NEGATED.sub('', body)
    if re.search(r'\b(?:run|execute) (?:the |a )?dry[ -]run', actions):
        return 'simulate'
    if re.match(r'^(?:please )?(?:apply|deploy|delete|migrate|write)\b', actions):
        return 'apply'
    return 'inspect'


def _instructions(kind, body, settings):
    if kind == 'production':
        advice = {
            'prepare': 'One complete command for the known shell, expected result and side effects. Text only, no execution.',
            'simulate': 'Simulation only. First prove no writes, notifications or paid calls.',
            'apply': 'Require exact authorization and backup. Stop on drift. Reconcile before retry, then verify exclusions, duplicates, notifications and rollback limits.',
            'inspect': 'Read-only inspection. No writes or delivery.',
        }
        return advice[_production_action(body)] + ' Verify environment, date, revision, scope and exact target sets in place. Keep IDs and secrets private.'
    if kind in ('implementation', 'delivery'):
        limit = ('Work is local only. Do not push, merge or deploy.' if kind == 'implementation' else
                 'Only explicitly requested delivery steps. Verify repository, base, PR and head with gh. No implied merge or deployment.')
        return (limit + ' Read linked evidence. Map requirements to changed surfaces, deviations, negative tests and affected roles. '
                'Reproduce with the same authorized fixture. Capture current UI screenshots. Use honey task run --cell for applicable cases. '
                'Run honey workflows help handoff for the evidence format. Before replying run honey task handoff '
                '--for-reply --json in the task workspace. Report gaps first, ticket title and links, tested vs remote commit, checks and deployment separately.'
                + (' Supply --facts - for private drafts. Never submit.' if 'reports' in settings['groups'] else ''))
    text = HINTS[kind]
    if kind == 'reports':
        match = LINES.search(body)
        n = _lines(match[1]) if match else settings['lines']
        text += f" {n} line{'s' if n == 2 else ''} per ticket, {settings['timezone']}. Honor explicit format."
    if kind == 'access':
        text += f" Preferred browser label is {settings['browser']!r}."
    return text


def prepare(ctx, prompt):
    prior = ctx.state.pop('workflow_turn', {}) or {}
    if ctx.sub or not os.path.lexists(workflows._file()):
        return None
    try:
        if not automatic.enabled(ctx.state):
            return None
        settings = workflows.get(ctx.payload.get('cwd'))
        if not settings.get('enabled'):
            return None
        key = settings['project']
        previous = prior.get('kind') if prior.get('project') == key else None
        body = recall.action_text(prompt).lower().strip()
        save = SAVE.fullmatch(prompt.strip())
        if save and 'reports' in settings['groups']:
            n = _lines(save[1])
            workflows.update(key, 'format', {'lines': n})
            return dict(hint=f'Saved daily recap format for this project ({n} per ticket). Undo with honey workflows undo.', preserve=True)
        kind = classify(prompt, previous)
        if kind is None and re.fullmatch(r'(?:continue|keep going|resume)[.!]?', body):
            task = ctx.state.get('task') or {}
            resumed = classify(task.get('request', ''))
            if resumed in ('implementation', 'delivery'):
                kind = 'implementation'
        if kind and not any(kind in workflows.GROUPS[g] for g in settings['groups']):
            kind = None
        if not kind:
            return dict(settings=settings)
        hint = _instructions(kind, body, settings)
        inspect = kind not in ('implementation', 'delivery') and not (
            kind == 'production' and _production_action(body) in ('simulate', 'apply'))
        if kind in workflows.EVALUATORS:
            hint += f' Use honey workflows evaluate {kind} with scoped JSON. See honey workflows help {kind}.'
        side = kind == 'status' or inspect and re.match(r'^(?:is|was|are|did|does|has|have|what|where|why|when|how)\b', body)
        return dict(kind=kind, inspect=inspect, preserve=bool(side and ctx.state.get('task')),
                    settings=settings, hint=hint, body=body)
    except ERRORS:
        if not ctx.state.get('workflow_error'):
            ctx.state['workflow_error'] = True
            return dict(hint='Honey could not load project preferences. Check honey workflows status.')
        return None


def guide(ctx, route, prompt):
    if not route or 'settings' not in route:
        return (route or {}).get('hint', '')
    ctx.state.pop('workflow_error', None)
    settings = route['settings']
    key = settings['project']
    kind = route.get('kind')
    metrics = 'metrics' in settings['groups'] and not ctx.state.get('rsi_off')
    if kind:
        task = ctx.state.get('task') or {}
        required = []
        if kind in ('implementation', 'delivery'):
            required = ['tests']
            if kind == 'delivery':
                required.extend(['link', 'push'])
            if re.search(r'\b(?:ui|visual|screen|screenshots?|portal|frontend|design)\b', route['body']):
                required.append('screenshot')
        turn = dict(kind=kind, project=key, task_id=task.get('id'), revision=task.get('scope_revision', 0),
                    required=required, metrics=metrics, inspect=route['inspect'])
        if required:
            base = re.search(r'\b(?:against|targeting|base(?: branch)?(?: is)?)\s+([\w./-]+)', recall.action_text(prompt), re.I)
            turn['expected_base'] = base[1].rstrip('.') if base else None
            ctx.state['workflow_contract'] = dict(turn)
        ctx.state['workflow_turn'] = turn
    if metrics:
        try:
            from honey import workflow_outcomes
            workflow_outcomes.on_prompt(ctx.state, prompt, key)
            if settings['adaptive'] and kind in ('implementation', 'delivery'):
                focus = workflow_outcomes.focus(key, required)
                if focus:
                    route['hint'] += (' Repeated gaps — ' + ', '.join(focus)
                                      + '. Include these first if requested or applicable, or explain missing evidence.')
        except ERRORS:
            ctx.state['workflow_metrics_error'] = True
    if not kind:
        return ''
    token = [turn['task_id'], turn['revision'], kind, workflows.sha256(route['hint'].encode()).hexdigest()]
    if ctx.state.get('workflow_hint') == token:
        return ''
    ctx.state['workflow_hint'] = token
    return 'Workflow · ' + kind + ' — ' + route['hint']


def finish(ctx, message):
    turn = ctx.state.get('workflow_turn') or {}
    if not turn.get('metrics') or ctx.sub or ctx.state.get('rsi_off'):
        return
    try:
        if not automatic.enabled(ctx.state):
            return
        from honey import workflow_outcomes
        task = ctx.state.get('task') or {}
        settings = workflows.get(ctx.payload.get('cwd') or task.get('cwd'))
        if (not settings.get('enabled') or settings['project'] != turn['project']
                or 'metrics' not in settings['groups']):
            return
        if turn['kind'] in ('implementation', 'delivery'):
            if task.get('id') != turn['task_id'] or task.get('scope_revision', 0) != turn['revision']:
                message = ''
            elif ctx.state.get('edited'):
                turn['delivered_revision'] = [turn['task_id'], turn['revision'], task.get('mutation')]
            if message and task.get('checks') and not tasks.missing(ctx.state):
                proofs = list(task.get('evidence', {}).values())
                if any(p.get('quality') in ('tests', 'suite', 'assertion', 'controlled') for p in proofs):
                    turn['verified'] = ['tests']
                if proofs and proofs[0].get('snapshot'):
                    turn['delivered_revision'] = proofs[0]['snapshot']
            elif task.get('evidence') or 'failed' in task.get('check_outcomes', {}).values():
                turn['stale'] = ['tests']
        elif turn.get('inspect') and ctx.state.get('edited'):
            turn['read_only_violation'] = True
        workflow_outcomes.on_stop(ctx.state, message, settings['project'])
    except ERRORS:
        ctx.state['workflow_metrics_error'] = True
