# Automatic workflow plan

**Goal:** Use the 2.0 workflow features during ordinary work without repeated user requests or CLI commands.
**Approach:** HOLD. Existing lifecycle hooks capture constraints, save workspace-scoped recovery state and handoffs, recover an unambiguous continuation, and compare compatible saved reports. Named manual checkpoints remain immutable. No daemon or new dependency.
**Design:** The user's request authorizes automatic use of the existing features; the defaults and recovery rules below settle implementation choices.

## Decisions and existing code

- Hook dispatch already tracks tasks and tools; lifecycle work stays out of per-tool imports.
- Reuse `scope` validation/handoffs, checkpoint directory guards, bounded local reads, file locks and report comparison.
- A guidance-only approach still depends on the agent remembering a command. A background worker adds scheduling and races. Choose synchronous bounded lifecycle work with visible diagnostics.
- Enabled by default; `automation.enabled: false`, Honey pause, disabled hooks and isolated child environments disable it.
- Capture explicit imperative constraints from user prompts, excluding quoted examples and fenced code. Inference is bounded and editable; it is never permission.
- Save one latest recovery scope per session, at most eight per canonical workspace, on Stop/compaction/interrupt/end. Store only validated scope and a redacted handoff; no executable state or evidence.
- Resume only a clear continuation into an empty task when exactly one unfinished saved scope matches the host/workspace. Fresh requests and ambiguous queues never choose another task. Restored tasks always get new IDs, empty approvals/history/proof and missing checks.
- A newer, active, paused or read-only source contract supersedes an older boundary save. Recovery does not consume the source; the destination's later boundary save adopts it after the recovered session was persisted.
- Show compact status at startup/new-task/recovery boundaries. Report failures without blocking hooks or masking the rest of the normal hook context.
- Automatically compare existing compatible JSON reports in bounded local report directories on Stop. No model runs, shell execution, network or speed-based winner. Incomplete discovery produces no winner.
- Add a persistent Delusional default with per-session off taking precedence. Existing users remain opt-in; the requesting user can save the preference once.

## Global constraints

- Frozen hook configuration and command strings stay unchanged.
- No user repository files are written by automatic hooks; state stays under `HONEY_HOME`.
- Workspace aliases resolve consistently; symlinked storage/files, corrupt schemas and unavailable locks are safe diagnostic states.
- Old check results never become current evidence. Scope never grants permission.
- No release or native-hook activation claim from fixture tests.

## File map

- `honey/automatic.py` (create): lifecycle orchestration, bounded recovery state and report discovery.
- `honey/dispatch.py` (modify): lazy lifecycle integration and current-event diagnostics.
- `honey/checkpoints.py`, `honey/rsi/store.py` (modify): reuse pinned workspace directories and atomic writes through directory descriptors.
- `honey/recall.py`, `honey/modes.py`, `honey/activation.py`, `honey/status.py` (modify): constraint capture, persistent overlay defaults and status.
- `tests/test_automatic_workflow.py` (create): real hook/CLI user journeys and negative cases.
- `tests/test_hook_imports.py` (modify): keep automatic work off per-tool imports.
- README, task/setup docs, workflow skills and changelog: exact automatic/manual behavior and limits.

## Tasks

### Task 1: Capture constraints and remember the overlay preference
- [x] Red/green a real prompt that records a constraint and restores it after compaction without `task set`.
- [x] Red/green a saved Delusional default across fresh sessions, explicit session off and read-only bootstrap/status.
- [x] Verify targeted lifecycle/mode/recall tests on both supported local Python versions.

### Task 2: Automatic recovery and handoffs
- [x] Red/green Stop → saved scope/handoff → new-session continuation, with new ID and no transferred authority/proof.
- [x] Exercise fresh requests, competing tasks, cross-workspace/host isolation, pause/opt-out, compaction/interrupt/end, retention bounds, concurrency, corrupt and linked storage.
- [x] Verify no heavy automatic module imports on per-tool events.

### Task 3: Automatic diagnostics and report comparison
- [x] Red/green startup/task status without invoking a CLI, and compatible saved reports compared on Stop.
- [x] Cover ties, mismatched reports, unknown schemas, unsafe files, discovery limits and no command execution.
- [x] Update docs/skills to describe actual hooks and the fallback when events are missing.

### Task 4: Review and prove the combined behavior
- [x] Review the full diff and all affected callers. Two read-only review passes supplied regressions; corrections are listed below.
- [x] Full suites pass on Python 3.9.6 and 3.15.2: 58 files / 120 processes each. Frozen acceptance passes 21/21; metadata and diff checks pass.
- [x] Report source completion separately from publication, installed cache and live native-hook delivery.

## Local installation and remaining activation

- Honey's normal sync installed the development source into the local Codex 2.0.0 bundle; 61 runtime/skill files match. Automation is enabled and the user's Delusional default is saved.
- Native `doctor` still observes runtime 1.9.0 with partial tool coverage and reports hook trust `review_required` (zero trusted hooks). A user review in Codex `/hooks` and a fresh session remain necessary; no trust hashes were modified and no native delivery was manufactured.
- The implementation remains uncommitted on `feat/automatic-workflow`; it is not part of a new public release.

## Review corrections

- Preserve quoted operands in real constraints while excluding complete quoted examples.
- Skip fresh-task classification after successful recovery, including all accepted continuation aliases.
- Keep source recovery durable across a failed destination-state write; validate source scope/event counters before loading an older save.
- Save the latest inspection scope as well, so a read-only request cannot fall back to older execution scope.
- Validate/rank already-read report objects; never reopen an automatic report path after the no-follow guard.
- Validate malformed cached comparison summaries without breaking the normal prompt hook.
- Keep the existing startup-context budget; compact wording rather than increasing the test ceiling.

## Failure cases

| Surface | Required result |
|---|---|
| Corrupt/linked recovery JSON | Keep original bytes and destination task; expose a bounded diagnostic |
| Competing lifecycle saves | Serialize atomic updates; preserve both distinct sessions |
| Multiple unfinished tasks | Show ambiguity; do not select by recency |
| Unknown or unrelated first prompt | Start fresh; never import old scope |
| Missing hook or disabled automation | Never fabricate delivery or a successful save |
| Truncated report discovery | No winner from a partial candidate set |

## Not in scope

- Paid model runs or background benchmarks: comparisons use existing declared reports only.
- Cross-workspace recovery, automatic approvals or replaying commands: those change authorization.
- A new daemon, scheduler or hook command: existing events provide the required seams.
- Publishing a new release or bypassing native hook trust: implementation and live activation are distinct.
