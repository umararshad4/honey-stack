# Experiment and PR worksheet

## Measurement contract

Pin base and candidate SHAs, compiler and flags, hardware, OS, runtime, dependency versions, data seed, cache state, load and concurrency. Specify the action's start and end, expected output and a meaningful threshold before the first trial. Keep the harness identical. Verify the optimized path ran and consumed the result.

1. Capture a profile and a baseline without instrumentation overhead in the timed region. Measure cold starts in fresh processes. Report warm-up separately.
2. Alternate baseline and candidate in paired runs (AB then BA). Start with five independent pairs where practical. Save raw samples, sample counts and ranges. Increase repetitions if noise could explain the improvement. Report p50 and p95, and p99 only with enough samples. Separate process medians from individual request percentiles.
3. Use the same fixtures, commands and completion criteria. Compare actual output, order, side effects and error handling. Account for memory, CPU, battery, extra I/O, first-use cost and work moved outside the timer.
4. Emit structured results from a wrapper if the existing harness lacks them. Keep raw samples outside the source tree. One illustrative JSON record follows.

```json
{"metric":"input_to_frame_p50","unit":"ms","value":12.5,"workload":"filter one character","input_size":10000,"environment":"M1, release, warm","variant":"baseline","pair":1}
```

For latency use before / after. For throughput use after / before at equal error rate and latency constraints. Report absolute change in the original units. Avoid ratios when values approach timer resolution. A slower tail, higher failure rate or inconclusive result remains visible.

## Stress and correctness

| Condition | Probe | Check |
|---|---|---|
| Huge accounts | Scale from typical to largest supported and skew one account | Stable ties, pagination, tenant boundaries, peak memory |
| Slow network | Inject latency and bandwidth limits on a controlled fixture | Timeout, responsiveness, bounded queues and retry budget |
| Old device | Run on target hardware or label a CPU/memory constrained proxy | First interaction, dropped frames, peak memory, thermal drift |
| Dropped connection | Disconnect mid-read and after a write before acknowledgment | No duplicate writes, partial state, lost data or leaked tasks |
| Repeated work | Alternate identical inputs, changed data and eviction | Correct invalidation, first miss, saved state and retained memory |

## PR body

```text
10WH (10x Win Hunt)

User action and measured cause
Change and preserved behavior
Base and candidate revisions, environment, fixture and reproduction command
Before → after in units, absolute savings, ratio, sample count and variability
Typical case, stress cases, untouched paths and regressions
Correctness tests, raw evidence and limits
Win rating and rationale
Risk rating, mitigation, owner and rollback
```

## Running ranking

| Rank | PR / owner / head | Workload | Median before → after | Saved | Ratio | Win | Risk | Proof / next action |
|---|---|---|---|---|---|---|---|---|

Choose thresholds for the product before ranking. For interactive work a starting scale is high for ≥10 ms saved, medium for 1–10 ms exclusive of 10, low below 1 ms. Explain overrides for frequency, severity or user reach. Compare unlike metrics by impact on their own budgets. Keep a 100× helper improvement separate from the complete action.

Low risk requires bounded changes, matching behavior, stress coverage and easy rollback. Medium includes unresolved platform or workload gaps. High includes possible data loss, broken isolation or unbounded resource use. Hold unsafe changes back. Record what evidence would lower each rating.
