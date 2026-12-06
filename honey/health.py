"""Bounded delivery heartbeats and read-only diagnostics for one actual session."""
from __future__ import annotations

import math
import os
import re
import time

from honey import __version__, paths, tool_events

STALE_SECONDS = 15 * 60
MAX_TOOL_NAMES = 12
EVENTS = {'SessionStart', 'UserPromptSubmit', 'UserPromptExpansion', 'SubagentStart',
          'PreToolUse', 'PostToolUse', 'PostToolUseFailure', 'Stop', 'SessionEnd',
          'PreCompact', 'PostCompact', 'Interrupt', 'Other'}
PLUGIN = 'honey@honey-stack'


def _count(value):
    return max(0, min(value, 1_000_000_000)) if type(value) is int else 0


def record(ctx):
    """Update only ctx.state; the dispatcher owns persistence and permission checks.

    Counters are delivered tool *events*, not unique tool calls or evidence that
    a guard ran. No commands, arguments, outputs, or user text enter a heartbeat.
    """
    if not getattr(ctx, 'sid', '') or getattr(ctx, 'sub', False):
        return
    current = ctx.state.get('health')
    current = current if isinstance(current, dict) else {}
    name = ctx.payload.get('hook_event_name')
    name = name if isinstance(name, str) and name in EVENTS else 'Other'
    stamp = time.time()
    events = current.get('events')
    events = {k: v for k, v in events.items() if k in EVENTS} if isinstance(events, dict) else {}
    events[name] = stamp
    current.update(last_seen=stamp, last_event=name, events=events, runtime_version=__version__,
                   received_events=_count(current.get('received_events')) + 1)
    if name in {'PreToolUse', 'PostToolUse', 'PostToolUseFailure'}:
        event = tool_events.normalize(ctx.payload)
        key = 'supported_events' if event['supported'] else 'unsupported_events'
        current[key] = _count(current.get(key)) + 1
        if not event['supported']:
            names = current.get('unsupported_tools')
            names = [n for n in names if isinstance(n, str)][:MAX_TOOL_NAMES] if isinstance(names, list) else []
            tool = re.sub(r'[^A-Za-z0-9_.:-]', '', event['tool'])[:80] or 'unknown'
            if tool not in names and len(names) < MAX_TOOL_NAMES:
                names.append(tool)
            current['unsupported_tools'] = names
    ctx.state['health'] = current
    ctx.dirty = True


def _read_json(path):
    from honey import local
    try:
        return local.read_object(path, 4 * 1024 * 1024)
    except (OSError, ValueError):
        return {}


def _manifest(path, agent):
    if not isinstance(path, str) or not path or not os.path.isfile(os.path.join(path, 'bin', 'honey')):
        return None
    if not any(os.path.isfile(os.path.join(path, 'hooks', n)) for n in ('hooks.json', 'codex-hooks.json')):
        return None
    fallback = 'claude' if agent == 'codex' else 'codex'
    for host in (agent, fallback):
        marker = _read_json(os.path.join(path, '.' + host + '-plugin', 'plugin.json'))
        if marker.get('name') == 'honey':
            version = marker.get('version')
            return {'path': os.path.realpath(path), 'version': version if isinstance(version, str) else None}
    return None


def _installation(agent):
    import glob
    root = paths.codex_dir() if agent == 'codex' else paths.claude_dir()
    candidates = glob.glob(os.path.join(root, 'plugins', 'cache', 'honey-stack', 'honey', '*'))
    if agent == 'claude':
        installed = _read_json(os.path.join(root, 'plugins', 'installed_plugins.json')).get('plugins', {})
        if isinstance(installed, dict):
            entries = installed.get(PLUGIN, [])
            if isinstance(entries, list):
                candidates += [i.get('installPath') for i in entries if isinstance(i, dict)]
        marketplace = _read_json(os.path.join(root, 'plugins', 'known_marketplaces.json')).get('honey-stack', {})
        if isinstance(marketplace, dict) and isinstance(marketplace.get('source'), dict):
            candidates.append(marketplace['source'].get('path'))
        settings = _read_json(os.path.join(root, 'settings.json'))
        flags = settings.get('enabledPlugins', {})
        enabled = flags.get(PLUGIN, False) if isinstance(flags, dict) else None
        enabled = enabled if type(enabled) is bool else None
    else:
        try:
            with open(os.path.join(root, 'config.toml'), encoding='utf-8') as f:
                body = f.read(4 * 1024 * 1024)
            section = re.search(r'''^[ \t]*\[plugins\.(["'])honey@honey-stack\1\][ \t]*(?:\#[^\n]*)?\n((?:(?!^[ \t]*\[).)*)''', body, re.M | re.S)
            flag = re.search(r'^\s*enabled\s*=\s*(true|false)\s*(?:#.*)?$', section[2], re.M) if section else None
            enabled = flag[1] == 'true' if flag else (None if section else False)
        except FileNotFoundError:
            enabled = False
        except (OSError, UnicodeError):
            enabled = None
    bundles = {}
    for candidate in candidates:
        item = _manifest(candidate, agent)
        if item:
            bundles[item['path']] = item
    return [bundles[key] for key in sorted(bundles)[:4]], enabled


def report(agent, session_id=None, now=None, *, state=None):
    """Inspect the named session, never substitute an unrelated recent session."""
    if agent not in {'claude', 'codex'}:
        raise ValueError('agent must be claude or codex')
    now = time.time() if now is None else now
    valid_id = isinstance(session_id, str) and re.fullmatch(r'[A-Za-z0-9_-]{1,80}', session_id)
    if state is None:
        state = _read_json(paths.path('state', 'sessions', paths.session_key(agent, session_id) + '.json')) if valid_id else {}
    health = state.get('health')
    health = health if isinstance(health, dict) else {}
    bundles, enabled = _installation(agent)
    stamp = health.get('last_seen')
    try:
        age = now - stamp if type(stamp) in (int, float) and math.isfinite(stamp) else None
    except OverflowError:
        age = None
    delivery = 'missing' if valid_id else ('missing_id' if not session_id else 'invalid_session')
    last_event = health.get('last_event')
    events = health.get('events')
    events = events if isinstance(events, dict) else {}
    counters = [health.get(k, 0) for k in ('supported_events', 'unsupported_events')]
    if (not isinstance(last_event, str) or last_event not in EVENTS or events.get(last_event) != stamp
            or not _count(health.get('received_events')) or any(type(n) is not int or n < 0 for n in counters)):
        age = None
    if age is not None:
        delivery = ('clock_skew' if age < -5 else 'ended' if health.get('last_event') == 'SessionEnd'
                    else 'stale' if age > STALE_SECONDS else 'observed')
    supported, unsupported = _count(health.get('supported_events')), _count(health.get('unsupported_events'))
    coverage = 'partial' if unsupported else 'supported' if supported else 'unobserved'
    names = health.get('unsupported_tools')
    names = [n for n in names if isinstance(n, str)][:MAX_TOOL_NAMES] if isinstance(names, list) else []
    paused = bool(state.get('off') or os.environ.get('HONEY_DISABLE') == '1' or os.environ.get('RSI_CHILD') == '1')
    version = health.get('runtime_version') if isinstance(health.get('runtime_version'), str) else None
    def rule_ids(key):
        values = state.get(key)
        return [value for value in values if isinstance(value, str)][-20:] if isinstance(values, list) else []

    skills = state.get('pending_skills')
    skills = [item['name'] for item in skills if isinstance(item, dict) and isinstance(item.get('name'), str)
              ] if isinstance(skills, list) else []
    return {
        'agent': agent, 'session_id': session_id, 'installed': bool(bundles),
        'installed_paths': [item['path'] for item in bundles], 'installed_versions': bundles,
        'enabled': enabled, 'receiving': delivery == 'observed', 'delivery': delivery,
        'last_seen': stamp if age is not None else None, 'age_seconds': round(age, 1) if age is not None else None,
        'paused': paused, 'runtime_version': version, 'runtime_version_matches': version == __version__,
        'delusional_saved': state.get('delusional') is True,
        'routing': {'brief_rule_ids': rule_ids('brief_ids'), 'prompt_matched_rule_ids': rule_ids('jit_ids'),
                    'recent_skills_pending_feedback': skills[-5:]},
        'received_events': _count(health.get('received_events')),
        'events': sorted(k for k in events if k in EVENTS),
        'coverage': {'status': coverage, 'supported_events': supported, 'unsupported_events': unsupported,
                     'unsupported_tools': names},
        'enforcement': 'unverified',
        'healthy': bool(bundles) and enabled is True and delivery == 'observed' and not paused
                   and version == __version__ and coverage == 'supported',
    }
