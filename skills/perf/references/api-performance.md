# Required checks for API and frontend data paths

Apply these checks even when nobody reports slowness. Scope them to affected paths.
Preserve every user's results, permissions and freshness. A faster wrong response fails.

## Before implementation

- Record the start command or URL, affected endpoints, hot paths from traffic or traces,
  p99 target and approved changes including allowed staleness. Default to no target and
  no approvals. Check official performance guidance for the exact stack versions.
- Lock the contract in runnable tests. Capture status, significant headers and body for
  each path with realistic fixtures, a second user, anonymous access and invalid input.
  Use synthetic identities, omit secrets and control dynamic values. Record once.
  Never refresh snapshots to pass an optimization. For an explicitly requested contract
  change, test the intended difference separately and preserve everything else.
  For new endpoints write expected cases first, then baseline the first correct version.
- Never load-test production, third parties, writes, charges, emails or other side effects.
  Verify downstream behavior first. Use isolated test doubles and functional tests for
  unsafe paths. Mark load coverage unavailable. If safety or measurement is uncertain,
  report the gap and keep performance unverified.
- For safe reads build a repeatable k6 fixed arrival rate test against an isolated
  production build. Vary realistic IDs, users and routes to prevent artificial cache hits.
  Run each endpoint and a mixed workload twice before tuning. Record p50, p95, p99,
  throughput, errors and dropped iterations per endpoint and overall. Reject overloaded
  generators and insufficient samples. Use the absolute gap between baseline p99s
  divided by their median as the initial relative noise floor for each workload.
- Trace slow requests separately. Account for p99 time along each critical path,
  including queueing, SQL, dependencies, serialization and network. Identify unknown
  time and overlapping spans. Never sum independent percentiles.

## Frontend scope

For client-only changes use a repeatable browser journey in place of server load.
Fix device, network and data. Separate cold and warm caches. Check rendered results,
loading, empty and error states, account switching, stale responses and cancellation.
Trace request waterfalls, duplicates, bytes, long tasks and time to usable results.
Apply the same baseline and acceptance rules to journey latency. If the backend
also changes, run both sets of checks. Skip unrelated presentation changes.

## Tune only with evidence

Rank structural options by predicted p99 gain and cost. Consider edge or shared caches,
replicas, precomputation, jobs, regional placement, HTTP/TLS reuse, capacity, runtime
upgrades, load shedding and hedged requests. Record assumptions. Apply approved options
first in descending expected gain. Get explicit approval before other structural changes,
migrations, new timeouts or retries. Keep response changes separate.

1. Pick the worst p99 and its largest traced cost. Investigate excess work for slow
   p50 and pool waits, locks or GC for a slow tail with healthy p50.
2. Predict p99 and change one thing. First remove N+1 queries, unused fields,
   repeated lookups or blocking logs. Then reduce query and serialization costs,
   batch or safely parallelize independent calls, reuse results, then tune pools
   and warm connections. Scope caches by tenant, user, permissions and inputs.
   Invalidate on writes and identity changes. Preserve authorization checks.
3. Run tests and the contract checks again, including under safe load. Follow the
   [benchmark checklist](benchmark-checklist.md) with at least five alternating runs
   per side. Compare median p99s relative to baseline. Use the larger of initial noise
   and observed relative baseline spread. Judge by p99 and p95, never averages.
4. Keep an optimization only if p99 improves by **more than 5%** and exceeds noise,
   with no contract failure or regression elsewhere, including errors and throughput.
   Otherwise undo only that experiment. Re-trace large prediction misses.

Stop tuning at the target or when no safe, evidence-backed work remains without a
decision. Never discard required functionality for missing a speedup threshold.

## Finish

Wire contract checks and safe benchmarks into CI on controlled runners. Fail PRs on
contract drift or p99 regression beyond measured noise against the accepted baseline.
Treat invalid runs as inconclusive. Record any missing runner or CI access explicitly.
Write PERF.md with workload, environment, per-path before/after results, noise,
predicted and actual gains, failed experiments and pending approvals with estimates.
List contract-changing ideas such as batching, field selection, smaller pages or
streaming separately for review. Never claim a speedup from a first baseline.
