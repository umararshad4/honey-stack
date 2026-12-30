---
name: king-performance
description: "Run a 10× runtime win hunt across a codebase with parallel profiling, isolated fixes, measured PRs and risk rankings."
disable-model-invocation: true
license: MIT
metadata:
  reviewed: "2026-12-30"
  sources: "Original 10WH prompt and BoltBar benchmark workflow. Honey perf, stretch, verify and ship."
---

# King Performance

My friend looked at this app and said there's a 10x+ performance win hiding in the runtime. Find it.

**No number, no theory.** Treat 10× as a search target. Return as many low-risk, high-impact improvements as the evidence supports, even if none reaches 10×. Keep looking after the first impressive ratio.

## 1. Set up the hunt

- Identify the repository, target revision, real user actions and protected behavior. Record the current branch, dirty paths, available test devices, tools and time budget. Keep unrelated changes intact. Use synthetic or sanitized fixtures.
- Lead the hunt here unless the user requests another thread. For a requested thread, use the requested provider and model, confirm it starts in the correct repository and send the [original opening message](references/prompts.md) verbatim. Pass scope limits separately before work starts. One coordinator owns the ranking. Avoid recursive hunt threads.
- Follow the user's scope. A report-only hunt stops at evidence. For implementation, give each proven candidate a separate owner and worktree. When authorized to publish, file one PR per verified win. Invocation alone grants no external writes, merge, deploy, paid infrastructure or recurring automation.
- Reuse [perf's measurement checklist](../perf/references/benchmark-checklist.md) and [stretch](../stretch/SKILL.md). Establish the same workload and correctness check for both versions before editing. Keep scratch harnesses outside build inputs.

## 2. Fan out before proposing changes

Use as many independent read-only scouts as the environment and budget allow. Assign the six lanes below in parallel, batching when slots are limited. Give each scout a distinct user journey, the same base revision and a return format. If delegation is unavailable, run the lanes sequentially and disclose that. Serialize competing measurements on shared hardware.

| Lane | Measure first | Compare |
|---|---|---|
| Startup | Launch to usable input, first completed action, CPU and I/O | Fresh process, warm reopen, first run and existing profile |
| Rendering | Input to presented frame, frame misses, layout and paint time | Small and long lists, rapid scroll, resizing, expensive content |
| Network | Requests, bytes, queue time, first useful response, retries | Normal, slow, dropped mid-response, reconnect and offline |
| Database | Query count, rows examined, plan, waits and transaction time | Typical and huge accounts, skew, concurrent readers and writers |
| Memory | Allocations, peak and retained memory after repeated cycles | Empty, full, eviction, reopen and sustained pressure |
| Background work | Idle CPU, wakeups, timers, queue depth and foreground delay | Idle, busy, suspend, resume, cancel and catch-up |

A missing subsystem gets a reason and the nearest relevant path, such as local IPC for an offline app. Report uncovered lanes. Never invent a test for an absent feature.

**Scout assignment** — “Measure your lane on the given revision without changing product code. Return the exact command, environment, input size, raw sample location, median and spread, correctness oracle, dominant measured cost and its location. Show a typical case and a stressful case. Explain any blocked measurement. No number, no theory.”

## 3. Choose the expensive work to remove

Reproduce promising traces. Account for time in the complete action and the expensive step separately. If a step occupies 20% of serial latency, removing it can yield at most 1.25× overall. Check the critical path for concurrent work. Prioritize absolute time saved, frequency and affected users.

For each measured bottleneck compare one small patch with a structural change. Look for unnecessary work, repeated scans, serialization, waiting after completion, redraws, duplicate decoding or data fetched then discarded. Probe the cheapest way to disprove each explanation. Stop an experiment if its predicted effect disappears. Deduplicate findings that share the same cause.

## 4. One owner, one worktree, one win

Give the owner a clean worktree from the measured base, a unique branch, scope, baseline command, invariant, known risks and return format. Use host-native worktree isolation when available. If isolation is unavailable, report the limitation before overlapping edits. Keep independent fixes separate. Document dependencies and measure stacked changes against their actual parent.

**Owner assignment** — “Reproduce the baseline. Lock behavior with a regression test or replay. Implement one reversible fix. Repeat the same benchmark, compare outputs, run the relevant suite and stress failure paths. Return the branch and commit, diff summary, raw results, remaining risks and rollback. Stop on changed behavior or an unrepeatable gain.”

Use the [experiment and PR worksheet](references/evidence.md) for each candidate. Test huge accounts, slow networks, old devices and a dropped connection wherever applicable. State precisely which tests used simulation. Repeat an apparent win on a quiet machine. Check tiny inputs, cold misses and tail latency. Reject stale data, missing work, deferred costs, reduced quality or weaker correctness checks. Keep rejected experiments and reasons in the hunt log.

## 5. Ship and rank

Run [verify](../verify/SKILL.md) on each exact head. When PRs are requested, use [ship](../ship/SKILL.md). Start every PR description with this exact first line, above the summary and any template.

```text
10WH (10x Win Hunt)
```

Maintain a single running table in the lead thread or an agreed report. Update after each finding, new head, review or rejection. Link PRs and supporting evidence. Rank by user-facing benefit, breaking ties in favor of lower risk. Rate **win** and **risk** independently as high, medium or low. Explain the thresholds and risks. Keep unverified leads outside the ranking.

Return medium- and high-risk changes to their owners with a concrete failing case or missing proof. Require a narrower fix, regression coverage and new measurements before lowering risk. Test all compatible heads together in an isolated integration copy. Measure the combined result directly. Never add ratios or infer an app-wide improvement from a component benchmark.

## 6. Keep hunting when requested

For requested monitoring, schedule a check every 1–2 hours against the exact hunt thread. Verify the schedule and report the next check. If scheduling is unavailable, report that gap. A check reads the latest activity, child work, benchmarks, PR updates and pending approvals.

- If work is progressing, leave it alone. An active benchmark, queued child result, approval, authentication failure or explicit stop needs no nudge.
- After a full interval without meaningful progress and with no active work, recheck immediately and send the [original follow-up](references/prompts.md) once to the lead. Record the last progress marker and send time. Wait for new work before repeating. Respect cancellation, completion requested by the user and time or cost limits.
- Start a new round with uncovered workloads, disconfirming cases or the next largest residual cost. Revisit every PR above low risk. Do not repeat an unchanged benchmark merely to find a better number.

Close each round with measured wins, open risks, rejected ideas, coverage gaps and the next target. Distinguish local results, open PRs, merged code and installed builds.
