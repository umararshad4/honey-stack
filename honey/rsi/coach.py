"""/rsi coach: evidence-only progress map, skill table and suggestions. No LLM; every claim carries n."""
from __future__ import annotations

import glob
import os
import re
import time

from honey import paths
from honey.rsi import curate, review, signals, store, text

DELEGATED_REQUEST = re.compile(
    r"^\s*(?:amcp\s+command\s+delegated\b|"
    r"(?:act(?:\s+as)?|you\s+are)\b[^\n.]{0,100}\b(?:sub-agent|subagent|worker\s+agent)\b)", re.I)

MIN_N = 5
PATCH_MIN_INV, PATCH_NEG_RATE, PATCH_MIN_NEG, DESC_FIX_MIN = 4, 0.4, 2, 2


def _weeks(n_back: int) -> list:
    return [time.strftime("%G-W%V", time.gmtime(time.time() - 7 * 86400 * i)) for i in range(n_back)]


def _sum(weekly: dict, weeks: list) -> dict:
    tot = {}
    for k, w in weekly.items():
        if k.split(":")[0] in weeks:
            for f, v in w.items():
                tot[f] = tot.get(f, 0) + v
    return tot


def _rate(tot, f, per="user_turns", scale=10):
    d = tot.get(per, 0)
    return round(scale * tot.get(f, 0) / d, 2) if d else None


def skill_status(c: dict) -> str:
    inv = c.get("inv_user", 0) + c.get("inv_model", 0)
    pos, neg = c.get("pos", 0) + c.get("worked", 0), c.get("neg", 0) + c.get("failed", 0)
    if c.get("misfire", 0) + c.get("missed", 0) >= DESC_FIX_MIN:
        return "desc-fix"
    if inv >= PATCH_MIN_INV and neg >= PATCH_MIN_NEG and neg / max(1, pos + neg) >= PATCH_NEG_RATE:
        return "patch-candidate"
    return "watch" if neg else "ok"


# Status and timing questions ("how much time?", "why is CI so slow?") recur but are not a task a skill could do.
META_WORDS = frozenset("time much long taking take takes took progress status done fucking fuck bro still yet "
                       "going gonna need needed tell know wise percent ".split())
_SKILL_DESC_STOP = frozenset(
    "use when asked not for or and the to in of a an on with before after about that this from into "
    "one two new existing something anything work task question explanatory other only also by it "
    "you your are is be do set up make get run check fix change".split())


def _skill_index() -> dict:
    """{skill_name: trigger_stems} read from skills/*/SKILL.md frontmatter."""
    root = os.path.join(paths.source_repo(), "skills")
    index = {}
    for fp in glob.glob(os.path.join(root, "*", "SKILL.md")):
        name = os.path.basename(os.path.dirname(fp))
        if name == "honey":
            continue
        try:
            with open(fp, encoding="utf-8") as f:
                head = f.read(1200)
        except OSError:
            continue
        m = re.search(r'^description:\s*"?([^"\n]+)"?', head, re.M)
        desc = m.group(1) if m else ""
        stems = (text.stem_tokens(name.replace("-", " ") + " " + desc) - _SKILL_DESC_STOP)
        if stems:
            index[name] = stems
    return index


def match_existing_skill(quotes: list, skill_index: dict | None = None):
    """If repeated asks map to an existing skill's trigger domain, return that skill name, else None."""
    index = _skill_index() if skill_index is None else skill_index
    if not index or not quotes:
        return None
    prompt_stems = set()
    for q in quotes:
        prompt_stems |= (text.stem_tokens(q) - _SKILL_DESC_STOP - META_WORDS)
    if not prompt_stems:
        return None
    best_skill, best_score = None, (0, 0, 0.0)
    for name, triggers in index.items():
        shared = prompt_stems & triggers
        if not shared:
            continue
        exact_name = 1 if text.stem(name) in prompt_stems else 0
        ratio = len(shared) / max(len(prompt_stems), 1)
        if (len(shared) >= 2 and ratio >= 0.3) or (exact_name and len(shared) >= 2):
            rank = (exact_name, len(shared), ratio)
            if rank > best_score:
                best_skill, best_score = name, rank
    return best_skill


def _collect_clusters(days: int = 30) -> tuple:
    """(unserved_clusters, missed_skill_clusters) for repeated user asks with no skill invoked."""
    cutoff = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(time.time() - days * 86400))
    index = _skill_index()
    asks = []
    missed_by_skill = {}
    for fp in sorted(glob.glob(paths.path("events", "*", "*.jsonl"))):
        rows = store.read_jsonl(fp)
        skill_turns = {r.get("t") for r in rows if r.get("e") == "skill"}
        for r in rows:
            quote = text.strip_attachments(r.get("q", ""))
            keywords = text.keywords(quote)
            stems = text.stem_tokens(quote) - META_WORDS
            if (r.get("e") == "prompt" and r.get("origin") == "user" and not r.get("xc")
                    and r.get("ts", "") >= cutoff and r.get("t") not in skill_turns
                    and quote and signals.origin(quote) == "user" and not text.injection_hit(quote)
                    and len(set(keywords) - META_WORDS) >= 3 and not DELEGATED_REQUEST.search(quote)
                    and not {"continue", "accept"} & set(signals.classify(quote))
                    and not quote.strip().lower().startswith(("[attached image", "[attached file", "attached image:", "attached file:"))):
                sid = os.path.basename(fp)[:-6]
                evidence = {"sid": sid, "ts": r["ts"], "q": text.redact(r.get("q", ""), 300),
                            "event": "prompt", "origin": r.get("origin"), "quarantined": bool(r.get("xc"))}
                existing = match_existing_skill([quote], index)
                if existing:
                    bucket = missed_by_skill.setdefault(existing, {"skill": existing, "n": 0, "sessions": set(), "evidence": []})
                    bucket["n"] += 1
                    if sid not in bucket["sessions"] and len(bucket["evidence"]) < 5:
                        bucket["evidence"].append(evidence)
                    bucket["sessions"].add(sid)
                else:
                    asks.append((sid, set(keywords), stems, evidence))
    clusters = []
    for sess, kw, stems, evidence in asks:
        for c in clusters:
            raw_j = len(kw & c["kw"]) / max(len(kw | c["kw"]), 1)
            stem_j = len(stems & c["stems"]) / max(len(stems | c["stems"]), 1) if stems and c["stems"] else 0.0
            if raw_j >= 0.5 or stem_j >= 0.5:
                c["n"] += 1
                if sess not in c["sessions"]:
                    c["evidence"].append(evidence)
                c["sessions"].add(sess)
                c["kw"] &= kw if len(c["kw"] & kw) >= 2 else c["kw"]
                c["stems"] &= stems if len(c["stems"] & stems) >= 2 else c["stems"]
                break
        else:
            clusters.append({"kw": set(kw), "stems": set(stems), "n": 1, "sessions": {sess}, "evidence": [evidence]})
    qualified = sorted((c for c in clusters if c["n"] >= 3 and len(c["sessions"]) >= 2), key=lambda c: -c["n"])
    unserved = []
    for c in qualified:
        quotes = [ev.get("q", "") for ev in c["evidence"]]
        skill = match_existing_skill(quotes, index)
        if skill:
            bucket = missed_by_skill.setdefault(skill, {"skill": skill, "n": 0, "sessions": set(), "evidence": []})
            bucket["n"] += c["n"]
            bucket["sessions"] |= c["sessions"]
            for ev in c["evidence"]:
                if len(bucket["evidence"]) < 5 and ev not in bucket["evidence"]:
                    bucket["evidence"].append(ev)
        elif len(c["kw"] - META_WORDS) >= 3:
            unserved.append({"kw": c["kw"], "n": c["n"], "sessions": c["sessions"], "evidence": c["evidence"]})
    missed = sorted((m for m in missed_by_skill.values() if m["n"] >= 3 and len(m["sessions"]) >= 2),
                    key=lambda m: -m["n"])
    return unserved[:5], missed[:5]


def request_clusters(days: int = 30) -> list:
    """Repeated asks with no skill invoked (excluding asks already covered by an existing skill)."""
    return _collect_clusters(days)[0]


def missed_skill_clusters(days: int = 30) -> list:
    """Repeated asks that matched an existing skill's trigger domain when no skill fired."""
    return _collect_clusters(days)[1]


def report(weeks: int = 4) -> str:
    prof = store.read_json(paths.path("profile.json"), {}) or {}
    weekly = prof.get("weekly", {})
    cur, prev = _sum(weekly, _weeks(weeks)), _sum(weekly, _weeks(2 * weeks)[weeks:])
    out = [f"# honey RSI coach — last {weeks} weeks vs the {weeks} before"]
    n = cur.get("sessions", 0)
    out.append(f"\n## Headline (sessions n={n}, previous n={prev.get('sessions', 0)})")
    if n < MIN_N:
        out.append(f"Insufficient data: {n} observed sessions (need {MIN_N}). Keep working normally; RSI is still collecting.")
    else:
        for f, label in (("correction", "corrections"), ("still", "'still broken'"), ("frustration", "frustration"),
                         ("false_done", "done-claims followed by behavior feedback"), ("unneeded_q", "questions answered with just 'continue'")):
            a, b = _rate(cur, f), _rate(prev, f)
            trend = "" if b is None or a is None else (" ↓ lower" if a < b * 0.7 else " ↑ higher" if a > b * 1.3 else " → flat")
            out.append(f"- {label}: {a} per 10 turns (was {b}){trend}")
        out.append(f"- tool failures: {_rate(cur, 'tool_fail', 'sessions', 1)} per session; compactions: {_rate(cur, 'compact', 'sessions', 1)} per session")
        out.append(f"- acceptance ('perfect', 'lgtm'…): {_rate(cur, 'accept')} per 10 turns. Read corrections together with this: fewer corrections and fewer acceptances can mean you stopped bothering.")
    out.append("\n## Tool observations")
    calls, completed = cur.get("eff_tool_calls", 0), cur.get("eff_completed_calls", 0)
    if calls:
        out.append(f"- completed tool calls: {completed}/{calls}; unknown results: {max(0, calls - completed)}/{calls}")
        out.append(f"- failed calls: {cur.get('eff_failed_calls', 0)}/{completed} completed calls")
        out.append(f"- repeated reads: {cur.get('eff_repeated_reads', 0)}/{cur.get('eff_read_calls', 0)} completed reads; "
                   f"repeated checks: {cur.get('eff_repeated_checks', 0)}/{cur.get('eff_check_calls', 0)} completed checks")
        out.append(f"- reported duration: {cur.get('eff_duration_ms', 0):g} ms across {cur.get('eff_duration_samples', 0)} "
                   f"of {completed} completed calls")
    else:
        out.append("- No tool result metrics observed yet.")
    out.append("These are observations, not a speedup measurement. Repeated reads/checks can be necessary; "
               "fingerprints reset after mutations and task changes. Missing durations and hook events are not estimated.")
    doms = prof.get("domains", {})
    grow = sorted((k for k, d in doms.items() if d.get("growing", 0) >= 2 and d.get("growing", 0) > d.get("repeating", 0)), key=lambda k: -doms[k]["growing"])
    rep = sorted((k for k, d in doms.items() if d.get("repeating", 0) >= 3), key=lambda k: -doms[k]["repeating"])
    out.append("\n## Where you're growing")
    out += [f"- {k}: improving in {doms[k]['growing']} sessions (repeating in {doms[k].get('repeating', 0)})" for k in grow[:5]] or ["- Not enough evidence yet."]
    out.append("\n## Where mistakes repeat")
    out += [f"- {k}: the same class came up in {doms[k]['repeating']} sessions" for k in rep[:5]] or ["- Nothing repeated ≥3 times."]
    led = curate.load()
    viol = sorted((b for b in led if b.get("status") == "active" and b.get("violations", 0) >= 2), key=lambda b: -b["violations"])
    for b in viol[:3]:
        mode = "JIT prompt-reinforced on matching turns" if curate.needs_reinforcement(b) else "candidate for an enforced guard (Tier 3)"
        out.append(f"- rule {b['id']} keeps being violated ({b['violations']}× of {b.get('relevant', 0)} relevant, injected {b.get('injected', 0)}×): \"{b['then'][:90]}\" → {mode}")
    sc = store.read_json(paths.path("scorecards.json"), {}) or {}
    out.append("\n## Skills")
    if sc:
        out.append("| skill | uses | ✓ | ✗ | uncertain | misfire/missed | status |\n|---|---|---|---|---|---|---|")
        for name, c in sorted(sc.items(), key=lambda kv: -(kv[1].get("inv_user", 0) + kv[1].get("inv_model", 0))):
            out.append(f"| {name} | {c.get('inv_user', 0) + c.get('inv_model', 0)} | {c.get('pos', 0) + c.get('worked', 0)} | "
                       f"{c.get('neg', 0) + c.get('failed', 0)} | {c.get('uncertain', 0)} | "
                       f"{c.get('misfire', 0)}/{c.get('missed', 0)} | {skill_status(c)} |")
        out.append("Feedback records may include both observation and reflection of one turn. Uncertain records do not count toward patch candidates.")
    else:
        out.append("- No skill use observed yet.")
    unserved, missed = _collect_clusters()
    sugg = []
    for m in missed:
        sample = (m["evidence"][0].get("q", "")[:60] if m["evidence"] else "")
        sugg.append(f"`{m['skill']}` did not trigger on {m['n']} matching asks across {len(m['sessions'])} sessions "
                    f"(e.g. \"{sample}\") → tighten `{m['skill']}`'s trigger description instead of adding a new skill.")
    for c in unserved:
        proposal = review.add(2, "skill_new", f"New skill for repeated ask: {' '.join(sorted(c['kw'])[:5])}",
                   f"{c['n']} asks across {len(c['sessions'])} sessions with no skill invoked.",
                   "Draft it with the write-skill skill, plus a should-fire eval from these asks.",
                   c["evidence"], "cluster:" + ",".join(sorted(c["kw"])))
        if proposal.get("status") == "pending":
            proposal["evidence"] = c["evidence"][:5]
            store.write_json(paths.path("proposals", proposal["id"] + ".json"), proposal)
            sugg.append(f"You asked for \"{' '.join(sorted(c['kw'])[:6])}\" {c['n']}× across {len(c['sessions'])} sessions with no skill helping → "
                        "a small dedicated skill could make that one step (proposal queued).")
    for name, c in sc.items():
        st = skill_status(c)
        if st in ("patch-candidate", "desc-fix"):
            sugg.append(f"`{name}` is {st} ({c.get('neg', 0) + c.get('failed', 0)} bad outcomes, {c.get('misfire', 0)} misfires, "
                        f"{c.get('missed', 0)} missed) → the weekly job drafts an eval-gated patch for /rsi review.")
    base = prof.get("baseline", {}).get("slash_distinct_days", [])
    bd = dict((k, v) for k, v in base)
    if bd.get("/model", 0) + bd.get("/effort", 0) >= 20:
        sugg.append(f"You switch /model ({bd.get('/model', 0)} days) and /effort ({bd.get('/effort', 0)} days) often → set per-task defaults "
                    "(e.g. complex investigations on opus/high, quick fixes on sonnet) instead of switching by hand.")
    if bd.get("/usage", 0) >= 10:
        sugg.append(f"You check /usage on {bd['/usage']} distinct days → a rate-limit segment in the statusline would save the round-trip.")
    if cur.get("unneeded_q", 0) >= 3:
        sugg.append(f"The agent asked {cur['unneeded_q']} questions you answered with just 'continue'. "
                    "Review whether permission was already granted; the count alone does not establish unnecessary blocking.")
    out.append("\n## Suggestions")
    out += [f"{i}. {s}" for i, s in enumerate(sugg[:3], 1)] or ["- None with enough evidence yet."]
    hold = [w for w in weekly.values() if w.get("holdout")]
    out.append("\n## RSI itself")
    by = {}
    for b in led:
        by[b.get("status")] = by.get(b.get("status"), 0) + 1
    decided = [p for p in review.all_proposals() if p.get("status") in ("applied", "skipped", "never")]
    acc = sum(p["status"] == "applied" for p in decided)
    costs = store.read_jsonl(paths.path("costs.jsonl"))
    month = sum(c.get("usd") or 0 for c in costs if c.get("ts", "").startswith(time.strftime("%Y-%m")))
    out.append(f"- learnings: {by or 'none'}; review acceptance {acc}/{len(decided)}; spend this month ${month:.3f}")
    prec = precision()
    if prec:
        out.append("- learning precision by source (applied / decided): " + ", ".join(f"{k} {v[0]}/{v[1]}" for k, v in prec.items()))
    if hold:
        out.append(f"- holdout sessions: {len(hold)}")
    delu_turns, plain_turns = cur.get("delusional_turns", 0), cur.get("plain_turns", 0)
    if delu_turns or plain_turns:
        d_rate = round(10 * cur.get("delusional_correction", 0) / delu_turns, 2) if delu_turns else None
        p_rate = round(10 * cur.get("plain_correction", 0) / plain_turns, 2) if plain_turns else None
        out.append(f"- delusional mode corrections/10 turns: on={d_rate} (n={delu_turns}) vs off={p_rate} (n={plain_turns})")
    last_imp = store.read_json(paths.path("state", "improvement-last.json"), {}) or {}
    imp_err = (last_imp.get("result") or {}).get("error") if isinstance(last_imp.get("result"), dict) else None
    if imp_err:
        out.append(f"- warning: last improvement pass errored: {str(imp_err)[:140]}")
    txt = "\n".join(out)
    store.write_text(paths.path("coach", time.strftime("%G-W%V") + ".md"), txt + "\n")
    return txt


def analyze(days: int = 30) -> dict:
    """Noise-filtered session, Delusional-mode, rule-effectiveness, and RSI pipeline diagnostic report."""
    from honey import intent
    cutoff = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(time.time() - days * 86400))
    sessions_total = sessions_real = sessions_noise = 0
    noise_prompts = 0
    arms = {
        "delusional_on": {"sessions": 0, "turns": 0, "corrections": 0, "tight_scope": 0, "receipt_gaps": 0, "tool_calls": 0, "tool_fails": 0},
        "delusional_off": {"sessions": 0, "turns": 0, "corrections": 0, "tight_scope": 0, "receipt_gaps": 0, "tool_calls": 0, "tool_fails": 0},
    }
    jit_hits = 0
    for fp in glob.glob(paths.path("events", "*", "*.jsonl")):
        rows = store.read_jsonl(fp)
        if not rows or not any((r.get("ts") or "") >= cutoff for r in rows):
            continue
        sessions_total += 1
        key = os.path.basename(fp)[:-6]
        st = store.read_json(paths.path("state", "sessions", key + ".json"), {}) or {}
        real_prompts = []
        session_delu = any(r.get("e") == "start" and r.get("delusional") for r in rows) or bool(st.get("delusional"))
        rg = tc = tf = 0
        for r in rows:
            e = r.get("e")
            if e == "prompt":
                q = text.strip_attachments(r.get("q") or "")
                if r.get("origin") == "user" and q and signals.origin(q) == "user" and not DELEGATED_REQUEST.search(q):
                    real_prompts.append(r)
                else:
                    noise_prompts += 1
            elif e == "receipt_gap":
                rg += 1
            elif e == "tool":
                tc += (r.get("metrics") or {}).get("tool_calls", 1)
            elif e == "tool_fail":
                tf += 1
            elif e == "inject" and r.get("hook") == "UserPromptSubmit":
                jit_hits += 1
        if not real_prompts:
            sessions_noise += 1
            continue
        sessions_real += 1
        arm = arms["delusional_on" if session_delu else "delusional_off"]
        arm["sessions"] += 1
        arm["receipt_gaps"] += rg
        arm["tool_calls"] += tc
        arm["tool_fails"] += tf
        for r in real_prompts:
            q = r.get("q") or ""
            sig = set(r.get("sig") or [])
            t_arm = arms["delusional_on" if (r.get("delusional") or session_delu) else "delusional_off"]
            t_arm["turns"] += 1
            if sig & signals.NEGATIVE or r.get("feedback_kind") in ("behavior", "requirement"):
                t_arm["corrections"] += 1
            if intent.tight_scope(q):
                t_arm["tight_scope"] += 1
    for a in arms.values():
        t = a["turns"] or 1
        a["corrections_per_10"] = round(10 * a["corrections"] / t, 2) if a["turns"] else None
        a["receipt_gaps_per_10"] = round(10 * a["receipt_gaps"] / t, 2) if a["turns"] else None
        a["tight_scope_pct"] = round(100 * a["tight_scope"] / t, 1) if a["turns"] else None
        a["tool_fail_pct"] = round(100 * a["tool_fails"] / max(a["tool_calls"], 1), 2) if a["tool_calls"] else None
    both_ready = (arms["delusional_on"]["turns"] >= 30 and arms["delusional_off"]["turns"] >= 30
                  and arms["delusional_on"]["sessions"] >= 15 and arms["delusional_off"]["sessions"] >= 15)
    delu_verdict = ("comparable" if both_ready else
                    f"inconclusive (need >=15 sessions & >=30 turns in both arms; "
                    f"on={arms['delusional_on']['sessions']}s/{arms['delusional_on']['turns']}t, "
                    f"off={arms['delusional_off']['sessions']}s/{arms['delusional_off']['turns']}t)")
    led = curate.load()
    active_rules = [b for b in led if b.get("status") == "active"]
    rules_summary = []
    _, brief_ids = curate.brief("claude", "")
    brief_set = set(brief_ids)
    for b in sorted(active_rules, key=lambda x: (-x.get("violations", 0), -x.get("relevant", 0), -curate.score(x))):
        mode = "jit-reinforced" if curate.needs_reinforcement(b) else ("brief" if b["id"] in brief_set else "jit")
        rules_summary.append({"id": b["id"], "scope": b.get("scope"), "mode": mode, "injected": b.get("injected", 0),
                              "relevant": b.get("relevant", 0), "helpful": b.get("helpful", 0),
                              "violations": b.get("violations", 0), "when": b.get("when", "")[:80]})
    unserved, missed = _collect_clusters(days)
    props = review.all_proposals()
    prop_counts = {}
    blocked_props = []
    for p in props:
        st_p = p.get("status", "unknown")
        prop_counts[st_p] = prop_counts.get(st_p, 0) + 1
        if st_p == "pending" and (p.get("attempt_state") == "blocked" or (p.get("preparation") or {}).get("error")):
            blocked_props.append({"id": p["id"], "type": p.get("type"), "title": p.get("title", "")[:70],
                                  "error": (p.get("preparation") or {}).get("error") or p.get("last_error", "")})
    costs = [c for c in store.read_jsonl(paths.path("costs.jsonl")) if (c.get("ts") or "") >= cutoff]
    cost_ok = sum(1 for c in costs if c.get("ok") is not False)
    cost_fail = sum(1 for c in costs if c.get("ok") is False)
    cost_usd = round(sum(c.get("usd") or 0 for c in costs), 4)
    return {
        "days": days,
        "sessions": {"total": sessions_total, "real": sessions_real, "filtered_noise": sessions_noise,
                     "noise_prompts": noise_prompts, "jit_rule_injections": jit_hits},
        "delusional": {"verdict": delu_verdict, **arms},
        "rules": {"active": len(active_rules), "total": len(led), "top": rules_summary[:10]},
        "missed_skills": [{"skill": m["skill"], "asks": m["n"], "sessions": len(m["sessions"]),
                           "example": m["evidence"][0].get("q", "")[:80] if m["evidence"] else ""} for m in missed],
        "unserved_clusters": [{"keywords": sorted(c["kw"])[:5], "asks": c["n"], "sessions": len(c["sessions"])} for c in unserved],
        "rsi_health": {"proposals": prop_counts, "blocked": blocked_props[:8],
                       "llm_calls": {"ok": cost_ok, "failed": cost_fail, "usd": cost_usd}},
    }


def format_analysis(data: dict) -> str:
    s = data["sessions"]
    d = data["delusional"]
    h = data["rsi_health"]
    lines = [
        f"# honey RSI analysis (last {data['days']} days)",
        f"\n## Sessions & Signal",
        f"- real user sessions: {s['real']} of {s['total']} ({s['filtered_noise']} host/background noise sessions filtered; {s['noise_prompts']} noise prompts ignored)",
        f"- JIT rule injections (UserPromptSubmit): {s['jit_rule_injections']}",
        f"\n## Delusional Mode Impact ({d['verdict']})",
        "| arm | sessions | turns | corrections/10 | tight-scope % | receipt-gaps/10 | tool-fail % |",
        "|---|---|---|---|---|---|---|",
    ]
    for label, key in (("Delusional ON", "delusional_on"), ("Delusional OFF", "delusional_off")):
        a = d[key]
        lines.append(f"| {label} | {a['sessions']} | {a['turns']} | {a['corrections_per_10']} | {a['tight_scope_pct']} | {a['receipt_gaps_per_10']} | {a['tool_fail_pct']} |")
    lines.append(f"\n## Active Rules ({data['rules']['active']} active / {data['rules']['total']} total)")
    if data["rules"]["top"]:
        lines.append("| id | mode | inj | rel | help | viol | when |")
        lines.append("|---|---|---|---|---|---|---|")
        for r in data["rules"]["top"]:
            lines.append(f"| {r['id']} | {r['mode']} | {r['injected']} | {r['relevant']} | {r['helpful']} | {r['violations']} | {r['when'][:55]} |")
    else:
        lines.append("- No active rules yet.")
    if data["missed_skills"]:
        lines.append("\n## Missed Existing Skill Triggers")
        for m in data["missed_skills"]:
            lines.append(f"- `{m['skill']}` missed {m['asks']}× across {m['sessions']} sessions (e.g. \"{m['example']}\")")
    if data["unserved_clusters"]:
        lines.append("\n## Genuine New-Skill Candidates")
        for c in data["unserved_clusters"]:
            lines.append(f"- {' '.join(c['keywords'])}: {c['asks']} asks across {c['sessions']} sessions")
    lines.append("\n## RSI Pipeline Health")
    lines.append(f"- proposals: {h['proposals'] or 'none'}")
    lines.append(f"- LLM calls ({data['days']}d): {h['llm_calls']['ok']} ok, {h['llm_calls']['failed']} failed, ${h['llm_calls']['usd']:.4f} known spend")
    for b in h["blocked"]:
        lines.append(f"- blocked [{b['id']}] ({b['type']}): {b['title']} — {str(b['error'])[:120]}")
    return "\n".join(lines)


def precision() -> dict:
    out = {}
    for g in store.read_jsonl(paths.path("golden.jsonl")):
        s = g.get("source", "?")
        a, n = out.get(s, (0, 0))
        out[s] = (a + (g.get("decision") in ("apply", "edit")), n + 1)
    return out
