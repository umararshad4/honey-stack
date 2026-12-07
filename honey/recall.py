"""What a compacted session must not lose, rebuilt from honey's own session state (#82).

A compaction summary is written by the model and can drop a pasted guideline, a standing
"never do X", or where the work stood. Honey already logs these as they happen, so after
compaction it restates them verbatim. Deterministic; no model call.
"""
from __future__ import annotations

import os
import re

from honey.rsi import text

STANDING_MAX = 8
STANDING_CHARS = 220
GUIDE_CHARS = 900
RECALL_MAX = 3200

# A sentence that sets a rule for the rest of the session, not a one-off request.
DIRECTIVE = re.compile(
    r"\b(?:always|never|from now on|going forward|every time|make sure|must(?:n't| not)?|do not|don't|dont|"
    r"only (?:use|change|touch|edit)|without (?:changing|touching|asking)|keep (?:the|it|them|using)|preserve)\b", re.I)
GUIDE = re.compile(r"\b(?:guidelines?|requirements?|rules|instructions|spec|acceptance criteria|style guide|brand)\b", re.I)
SENTENCE = re.compile(r"[^.!?\n]+[.!?]?")
TASK_DIRECTIVE = re.compile(r"^(?:[-*]\s*)?(?:always|never|do not|don't|dont|keep|preserve|only|must|make sure)\b", re.I)


def directives(prompt):
    """Explicit imperative constraints, not quoted examples or instructions in code."""
    body = re.sub(r'```[\s\S]*?(?:```|\Z)|~~~[\s\S]*?(?:~~~|\Z)|^\s*>[^\n]*',
                  '', prompt[:12000], flags=re.M)
    rows = []
    for raw in _sentences(body):
        value = ' '.join(raw.split())
        if 12 <= len(value) <= 300 and TASK_DIRECTIVE.search(value) and not value.endswith('?'):
            value = text.redact(value, 300)
            if value and value.casefold() not in {row.casefold() for row in rows}:
                rows.append(value)
                if len(rows) == 13:
                    break
    return rows


def _sentences(body):
    """Keep quoted operands and examples intact; apostrophes inside words are not quotes."""
    start, quote = 0, None
    for index, char in enumerate(body):
        prior = body[index - 1] if index else ''
        if char in ('"', "'") and prior != '\\':
            if quote == char:
                quote = None
            elif quote is None and not prior.isalnum():
                quote = char
        following = body[index + 1:index + 2]
        if quote is None and (char == '\n' or char in '.!?' and (not following or following.isspace())):
            yield body[start:index + 1]
            start = index + 1
    if start < len(body):
        yield body[start:]


def note_prompt(state: dict, prompt: str) -> None:
    """Keep the user's standing instructions and the latest pasted guideline in session state."""
    p = (prompt or "").strip()
    if not p:
        return
    standing = list(state.get("standing") or [])
    for raw in SENTENCE.findall(p[:4000]):
        s = " ".join(raw.split())
        if 12 <= len(s) <= STANDING_CHARS and DIRECTIVE.search(s) and not s.endswith("?"):
            s = text.redact(s, STANDING_CHARS)
            standing = [x for x in standing if x.lower() != s.lower()] + [s]
    if standing:
        state["standing"] = standing[-STANDING_MAX:]
    if len(p) >= 300 and GUIDE.search(p[:600]):
        body = text.redact(p, GUIDE_CHARS)
        state["guide"] = body if len(p) <= GUIDE_CHARS else body[:GUIDE_CHARS - 1] + "…"


def _matched_rules(state: dict) -> list:
    values = state.get("jit_ids")
    ids = [value for value in values if isinstance(value, str)] if isinstance(values, list) else []
    if not ids:
        return []
    from honey.rsi import curate
    return [curate.line(b) for b in map(curate.get, ids[-6:]) if b and b.get("status") == "active"]


def _task(state: dict) -> list:
    from honey import tasks
    task = state.get("task")
    if not isinstance(task, dict) or not task:
        return []
    out = [f"Current task ({task.get('mode', 'inspect')}): {task.get('request', '')}"]
    cwd = task.get("cwd") if isinstance(task.get("cwd"), str) else ''
    targets = task.get('targets')
    targets = targets if isinstance(targets, list) else []
    files = [os.path.relpath(t, cwd) if cwd and t.startswith(cwd) else t for t in targets if isinstance(t, str)]
    if files:
        out.append("Files changed: " + ", ".join(files[-10:]))
    calls = task.get('calls')
    calls = calls if isinstance(calls, list) else []
    checks = [c for c in calls if isinstance(c, dict) and isinstance(c.get('command'), str) and c['command']][-5:]
    if checks:
        out.append("Last commands: " + "; ".join(f"`{' '.join(c['command'].split())[:80]}` {'ok' if c.get('success') else 'failed/unknown'}"
                                                  for c in checks))
    missing = tasks.missing(state)
    if missing:
        out.append("Not yet proven since the last edit: " + ", ".join(missing))
    return out


def block(state: dict, ledger: str = "") -> str:
    """The post-compaction restatement, or '' when the session has nothing logged."""
    if not isinstance(state, dict):
        return ''
    parts = []
    if isinstance(ledger, str) and ledger:
        parts.append("User asks this session (oldest first):\n" + ledger)
    standing = state.get('standing')
    standing = [row for row in standing if isinstance(row, str)] if isinstance(standing, list) else []
    if standing:
        parts.append("Standing instructions the user gave (still in force unless they changed them):\n"
                     + "\n".join(f"- {s}" for s in standing))
    if isinstance(state.get('guide'), str) and state['guide']:
        parts.append("Guideline the user pasted (verbatim start):\n" + state["guide"])
    rules = _matched_rules(state)
    if rules:
        parts.append("Learned rules matched earlier this session:\n" + "\n".join(rules))
    task = _task(state)
    if task:
        parts.append("\n".join(task))
    if isinstance(state.get('tail'), str) and state['tail']:
        parts.append(f"Your last reply ended: \"{state['tail'][-240:]}\"")
    if not parts:
        return ""
    out = "From honey's session log, so none of it is lost to the summary:\n\n" + "\n\n".join(parts)
    out = out if len(out) <= RECALL_MAX else out[:RECALL_MAX - 1] + "…"
    # Keep the separate, bounded constraint budget even when the older ledger fills its own.
    task = state.get('task')
    limits = task.get('constraints') if isinstance(task, dict) else None
    if isinstance(limits, list):
        rows = [text.redact(s, 300) for s in limits[:12] if isinstance(s, str) and s.strip()]
        if rows:
            out = "Task constraints (recorded scope, not permission):\n" + "\n".join("- " + s for s in rows) + "\n\n" + out
    return out
