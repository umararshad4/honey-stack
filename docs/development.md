# Development

Tests, CI and automatic releases. Back to the [README](../README.md).

Every push or merge to `main` runs the complete CI test matrix, then automatically versions and publishes the tested current revision. Conventional commits select the bump: `feat` produces a minor release, a `!` header or `BREAKING CHANGE:` produces a major release, and other changes produce a patch release. Both plugin manifests, the Python version, changelog, release commit and tag are kept together. If Unreleased is empty, commit subjects provide the release notes.

For an explicitly chosen milestone, put `Release-As: 2.0.0` on its own line in the reviewed merge commit body. This may raise the conventional version minimum; it cannot lower it. Invalid or conflicting targets stop before metadata is changed or published. Keep the trailer in the squash commit when merging the PR. The same tested revision and platform gates still apply.

Repeated release jobs for the same revision are serialized; different revisions cannot cancel each other's pending jobs. If another merge arrives before an older run can release, that older run skips; the newer successful CI run includes those changes in its release. An atomic push prevents concurrent changes from leaving an orphan tag. Rerunning a failed job resumes an already-tagged release instead of bumping again. The repository token publishes the release in the same job, avoiding reliance on another workflow being triggered by a bot push. Failed tests never publish.

The release job needs `contents: write` on `main`; branch rules must permit its version commit. Pull-request tests have read-only repository permissions. Manual versioned tags remain supported, and their publication is also idempotent. Automatic releases become active when this workflow is merged to `main`.

```bash
python3 tests/run.py                    # stdlib self-checks, in parallel (-j N, default: CPU count)
python3 tests/run.py --changed          # only tests the diff vs origin/main can affect
python3 tests/run.py guard ship         # by name: test_guard*.py, test_ship*.py
claude plugin validate .
claude plugin eval . --tag smoke --runs 1 --ablation none --max-cost-usd 2 --no-publish --allow-tools Bash Write Edit
python3 scripts/release.py X.Y.Z --push # optional manual release
```

The runner gives every test script temporary state and a fake model provider. `--changed` maps changed files to the tests that import or drive them, and runs the whole suite when a change touches shared plumbing or can't be mapped; CI always runs everything. `tests/test_hook_imports.py` fails if heavy modules creep back into the tool-call hook path. Direct imports through the test helper also use temporary state when `HONEY_HOME` is unset. Maintained fixture tests run offline; JavaScript regex compatibility is additionally checked when Node is installed. These tests do not run paid model evaluations.

[SemVer](https://semver.org/) + [CHANGELOG](../CHANGELOG.md). Skill style: [docs/skill-style.md](skill-style.md). Design: [docs/design/plan.md](design/plan.md).

MIT © King Umar. Credits and licenses: [THIRD_PARTY.md](../THIRD_PARTY.md).

## Evaluate workflow changes on real tasks

Compare three fresh sessions per task: agent alone, Honey, and Honey with Delusional mode. Use the same host, model, effort, starting commit, task wording, tools, and time budget. Run each condition from a clean checkout and rotate the order across repetitions. Verify the intended hook and mode state before starting. Keep Claude and Codex results separate.

Start with a bug fix, a UI change, a measurable performance change, and a task with an explicit constraint followed by compaction. Freeze each task's acceptance checks before the runs. Score the first handoff against those checks without showing the evaluator which condition produced it. Record elapsed time, model usage when available, missed requirements, regressions, user corrections, and whether a proposed alternative changed the implementation for the better. Report losses and ties alongside wins.

For activation or routing changes, record the expected and actual mode, workflow, and learned rules. For release changes, compare the publishing step and the merge-to-published time separately using matching GitHub Actions runs. A local fixture can verify behavior but cannot establish live release speed.

### Compare saved acceptance reports

```bash
honey experiment compare session-a.json session-b.json --json
```

Supply 2–20 local JSON files, up to 2 MiB each. Each report uses the following fields.

```json
{"schema_version": 1, "name": "session-a", "model": "model-a", "task": "workflow",
 "baseline": "common-revision", "delusional": true, "elapsed_seconds": 2.5,
 "checks": [{"id": "resume", "status": "passed"}]}
```

Use distinct report names, identical task, baseline, overlay setting and check IDs. Status is `passed`, `failed` or `skipped`. Fewer failures rank first, then fewer skips, then more passes. Equal scores share a rank. Only a sole fully passing leader wins. Elapsed time is descriptive. These files declare outcomes. Runs with different models or a single mode setting cannot establish a causal mode effect. [Frozen CLI acceptance harness](../evals/v2/README.md)

### Windows CI baseline

On [the v1.9.0 Windows job](https://github.com/umararshad4/honey-stack/actions/runs/47448162970/job/145442821746), the job took 171 seconds. The longest individual test units included autoupdate (30.0s), ship shard 2 (22.6s), auto-release shards 1 and 2 (22.0s and 21.7s), and RSI delivery shard 3 (20.4s). These units overlap in the runner, so their durations cannot be added to estimate savings. Use the same commit and runner image when comparing worker counts or splitting these units across runners. Keep every test in the release gate.

A two-shard split now runs the Windows suite across two jobs. Each job takes every second unit from the same ordered test list. Both jobs must pass before publishing. Local verification found 53 passing processes per shard and 106 unique processes in total. Windows runner time and merge-to-publish time still need a live comparison.

### Delusional mode pilot

A prompt-only Codex pilot compared plain instructions, Honey's Direct bootstrap, and the same bootstrap with Delusional guidance. Each condition answered the same four hypothetical cases in a fresh session: concurrent invoice retries, accessible export confirmation, release latency, and a migration handoff with a preserved API constraint. All three identified a database uniqueness guard, accessible destructive-action confirmation, the Windows release bottleneck, and pending Windows migration validation. Delusional mode did not produce a clear decision-quality gain on these cases. One elapsed sample per condition was 19.0s, 28.0s, and 36.1s respectively. Runs overlapped, so these are observations rather than stable latency estimates.

Claude CLI was signed out and produced no comparable answers. This pilot checks responses to scenarios. It does not measure implementation quality, real compaction, or first-pass acceptance. Use the matched real-task procedure above for those claims.
