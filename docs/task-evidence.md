# Task scope and evidence

How honey records what a task may touch and which checks prove it. Back to the [README](../README.md).

Hooks retain a bounded task record: inspection or execution, workspace, targets and required checks. “Continue” and status questions retain the task. Task classification is advisory and does not block edits or grant permission. Follow the user's scope and host permissions; natural-language classification and command recognition are heuristics.

```bash
honey task status --json
honey task set --mode execute --operation code --cwd /actual/project --check tests --check lint
honey task verify --check tests --tool-call <actual-test-call-id>
honey task verify --check lint --tool-call <actual-lint-call-id>
```

Replace paths and call IDs with the actual values. Codex uses `CODEX_THREAD_ID`. Claude uses `--agent claude` with `CLAUDE_SESSION_ID`. Pass `--session ID` to select an explicit session. Bind the project before running its checks. `task set` records the selected mode and starts a new bounded contract; it does not decide whether the user authorized an action. A stale inspection record must not prevent carrying out an authorized edit.

Learned guard warnings are advisory, never permission denials. Claude receives the warning as hook context; Codex records it in Honey's event log without making a permission decision. Explicit learned block rules and the separate destructive-command guard retain their existing behavior. Neither task bookkeeping nor warnings override the user's scope or the host's permissions.

The default code check recognizes direct test/lint commands. Explicit checks link a fresh successful result; the agent must still check that the command proves the named requirement. Later edits, potentially mutating shell commands, failed reruns and incomplete results invalidate proof. When start events are delivered, checks started before a mutation or in a previous task cannot verify the new state. Completion claims without evidence trigger one reminder per evidence cycle; honest unresolved reports and inspection answers are allowed.

For `--operation uninstall`, required checks are `application`, `helpers`, `startup` and `preserved-data`. Declare concrete targets with `--target`; `task verify --check application --absent /Applications/Example.app` measures and rechecks absence. `--present` checks existence. Helpers and startup require checks of their actual registrations, and preserved data requires an explicit check of what should remain. `--operation startup` requires its resulting registration to be checked.

Automatic classification distinguishes removing an application from editing its interface. “Remove the app logo” or “remove this button completely” uses ordinary verification; “uninstall VLC” or “remove Example.app” uses uninstall checks. Ambiguous targets still need an explicit task operation; classification does not establish permission to delete them.

Known shell/read/edit payloads, including `exec_command` with `cmd`, are normalized. JavaScript wrappers remain opaque unless the host delivers supported inner events. Missing hooks, unobserved external edits and concurrent last-writer-wins session updates limit the evidence; `doctor` reports delivery and coverage without claiming runtime enforcement.

## Resume unfinished work

Native lifecycle hooks use this workflow automatically by default. Explicit imperative constraints are inferred from user prompts, bounded to 12 and redacted; quoted examples and fenced code are excluded. This is a heuristic, not complete natural-language understanding. The agent can use `--constraint` or `--clear-constraints` to correct the recorded scope. Overflow is reported instead of silently dropping another requirement.

Stop, compaction, interrupt and session end save validated task scope in `HONEY_HOME/state/workflows/<canonical-workspace-hash>/recovery.json`. Each workspace keeps at most eight latest session scopes. The session record also contains a redacted handoff. These rolling recovery saves do not change or replace immutable named checkpoints.

On a new session's clear “Continue” or “Resume”, Honey restores scope only when exactly one unfinished saved task matches the same host and canonical workspace and the destination has no task. A newer, active, paused or read-only source contract prevents loading an older save. It creates a new task ID, removes old authority/history/proof and requires all checks again. Fresh requests, completed checks, another workspace/host and ambiguous queues are not resumed. The source remains recoverable if destination persistence fails; a later destination boundary adopts the scope. Saving and recovery failures appear in automatic diagnostics without blocking the host.

Startup/new-task context surfaces status and missing checks. Report comparison runs at Stop over bounded conventional report directories (listed in the README). It never executes report contents or starts evaluations, and incomplete discovery produces no winner. Missing native events cannot perform these actions; read-only global bootstrap remains read-only and does not simulate them. Disable with `"automation": {"enabled": false}` in Honey configuration.

The commands below are optional explicit controls; an agent can run them for a named milestone, a corrected contract or an explicit handoff.

Run these commands from the project directory. Pass `--cwd PATH` to select it explicitly.

```bash
honey task set --session first --mode execute --operation code --target src --check tests \
  --constraint "Keep the public API" --constraint "Validate Windows separately"
honey task handoff --session first
honey task checkpoint --session first --name public-api
honey task checkpoints --session first
honey task resume --session second --name public-api --json
```

A task holds up to 12 redacted constraints of 1–300 characters. Honey includes them in compaction recall and in the handoff. Rebinding checks with `task set` preserves recorded constraints in the same workspace; passing `--constraint` replaces them and `--clear-constraints` removes them. Moving to another workspace carries none. Handoff JSON includes the workspace, targets, required checks, their current evidence status and verification limits.

Use `honey task set --mode execute --request "Release the parser" --check tests` to record an explicit task summary of 1–300 characters. Honey redacts it before saving. A new summary starts a fresh task and does not carry descriptive approvals from the prior scope.

An explicit task accepts at most 12 required checks and 20 targets. Exceeding either limit fails without changing the task; Honey never silently drops an explicitly declared obligation.

A checkpoint name starts with a lowercase letter and allows up to 39 more lowercase letters, digits or hyphens. Names are immutable within a canonical workspace. Checkpoints live under `HONEY_HOME/state/checkpoints` and contain bounded task scope. Honey refuses linked checkpoint files and directories and targets it cannot reproduce safely. Resume creates a fresh task in the destination session. Its required checks start missing. Rerun them before claiming completion.
