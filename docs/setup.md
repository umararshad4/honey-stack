# Setup guide

Install, activation, response modes, hook checks, updates and uninstall. Back to the [README](../README.md).

## Requirements

Claude Code and/or Codex, `python3` 3.9+ and `git`. macOS, Linux and Windows.

**Windows:** hooks run `python3`, so that exact command must work. Python from the python.org install manager or the Microsoft Store provides it; the classic python.org installer only adds `python` and `py`. Claude Code on Windows runs hooks through Git Bash, which comes with Git for Windows. `honey` is installed as a small launcher file at `~/.local/bin/honey` rather than a symlink, so you don't need Developer Mode. Not yet supported on Windows: RSI's autonomous skill patching (drafting and evaluating skill changes on its own); hooks, install, guard, task evidence and learnings work.

## Install

**One line.** Clones (or updates) `~/.honey-stack/repo` (override with `HONEY_STACK_DIR`), shows a dry run, then prints the command that applies it:

```bash
curl -fsSL https://raw.githubusercontent.com/umararshad4/honey-stack/main/install.sh | bash
```

On Windows, in PowerShell:

```powershell
irm https://raw.githubusercontent.com/umararshad4/honey-stack/main/install.ps1 | iex
```

**Manual:**

```bash
git clone https://github.com/umararshad4/honey-stack.git && cd honey-stack
python3 bin/honey install --dry-run && python3 bin/honey install
```

Either way, honey installs into both agents, puts `honey` on PATH and turns off competing always-on plugins. Every change is reversible. With many other skills installed, `honey install --skill-budget 0.02` gives skill descriptions more room (Claude only).

**Plugin only** (pin a release with `marketplace add … --ref vX.Y.Z`):

```bash
claude plugin marketplace add umararshad4/honey-stack && claude plugin install honey@honey-stack
codex plugin marketplace add umararshad4/honey-stack && codex plugin add honey@honey-stack
```

`honey` isn't on PATH here: run it as `python3 <plugin dir>/bin/honey doctor` (same for `uninstall`).

## TLA-ts for find-bugs

The standard `honey install` command includes [background bug checks](skills.md#find-bugs) for both hosts. With Node.js and npm on PATH, it runs `npm ci` using the bundled lockfile and disabled lifecycle scripts, then checks that the CLI starts. Honey keeps the checker in `~/.honey/cache/tla` (under `HONEY_HOME` if configured). It leaves global packages and project dependencies alone.

- Preview the download with `honey install --dry-run`. Use `honey install --no-tla` to skip it. The `--home` rehearsal also skips downloads.
- Run `honey doctor` to check detection. If Node.js, npm or registry access is unavailable, Honey warns and completes its own setup. Rerun `honey install` to retry or to add the checker to an existing installation. A matching cached version is reused.
- Plugin-only marketplace commands bypass the Honey installer. For that route, run `npm install --prefix "$HOME/.honey/cache/tla" --ignore-scripts --no-audit --no-fund tla@0.0.24` if you want the detached checker. Adjust the prefix for a custom `HONEY_HOME`.
- Uninstall restores any previous checker and keeps the replaced files under the Honey cache. A matching copy that was already present stays in place. `--purge` removes all Honey data.

## react-tla for QA and test requests

When a native hook recognizes a test request, `qa` or `find-bugs` in a React workspace, Honey starts preparing [react-tla](https://github.com/kitten/react-tla) in the background. Agents can also start setup from the skill instructions. There is no React download during ordinary Honey installation or on incidental edits.

Honey checks `dependencies`, `devDependencies`, `peerDependencies` and `optionalDependencies` for `react`, `react-dom` or `react-native` in the current directory, `client`, `frontend`, `web` and up to 32 entries each in `apps` and `packages`. For other layouts, target the directory with the app's manifest.

- Node.js 22+ and npm are required for first use. Honey runs locked `npm ci` with lifecycle scripts disabled in a temporary directory. The verified install occupies about 180 MB in `$HONEY_HOME/cache/react-tla-<lock hash>` (by default under `~/.honey`). A new lockfile gets a separate cache. Existing app versions, manifests and lockfiles stay untouched.
- `honey react-tla --cwd apps/web` prepares or reuses the checker and prints the installed guide, directory, package revision and React source pin. Run this to retry setup. Use `--offline` before `--` to require an existing installation. In plugin-only installs, substitute `python3 <plugin dir>/bin/honey` for `honey`.
- Set `"react_tla": false` inside the `automation` object in `~/.honey/config.json` to disable React setup and the Honey wrapper. Disabling `automation.find_bugs` or `automation.enabled` also disables this integration. `honey install --no-tla` skips only the install-time JS/TS download.
- If setup fails, continue the app's tests and report the gap. The [React workflow](../skills/find-bugs/references/react-tla.md) explains when to use runtime conformance, trace replay and bounded models.

## Activate

- **Claude Code:** start a new session or run `/reload-plugins`.
- **Codex:** open `/hooks` and trust the honey entries.
- **Check:** `honey doctor`.

`honey install` also adds a small managed activation block to global `~/.codex/AGENTS.md` and `~/.claude/CLAUDE.md`, preserving personal instructions. It loads `honey bootstrap --agent codex` (or `claude`) at the first user turn. This read-only fallback provides the workflow and visible indicator when startup context is absent; it never manufactures hook events. `🍯 HONEY · … · hooks unverified` means instructions loaded but native event delivery has not been observed. Uninstall removes the managed block while preserving later personal edits.

## Check hooks

The **`🍯 HONEY`** prefix indicates injected rules. To check whether the current session actually receives hooks, use `honey doctor --agent codex --session <session-id> --json` (or `--agent claude`). Installation, enablement, recent delivery and payload coverage are reported separately; a prefix or smoke test is not proof of enforcement. For Codex, `hook_trust` reads the native hook registry: `review_required` means the installed plugin needs review in `/hooks`, and `unknown` means the registry could not be checked. Saved approvals alone are not proof of current trust.

For a read-only overview, run `honey status --agent codex --session ID --json`. It reads the selected host’s installed bundles, recent session heartbeat, saved mode, routing information and task checks. Pass an explicit ID or use `CODEX_THREAD_ID` for Codex and `CLAUDE_SESSION_ID` for Claude. A missing heartbeat appears as missing even when Honey is installed.

## Response modes

Choose one response style. Send it as the **whole message**. Add `default` to save it for new sessions (`honey direct default`).

| Mode | Does | Use when |
|---|---|---|
| `honey direct` *(default)* | Straight to the point, concise responses | You want the answer and essential details |
| `honey explain` | Comprehensive explanations with useful context and examples | You want to understand the reasoning |
| `honey balance` | Moderate detail, neither comprehensive nor too brief | You want the answer with key reasoning |
| `honey off` · `honey on` | Pause or resume for this session (safety guard stays on) | A task where honey's rules get in the way |

The indicator shows the active choice: `🍯 HONEY · direct`. Use `honey status` to check it. These modes change response detail; task sizing, verification, and safety controls apply in every mode. Explicit requests for detail take priority. Saved legacy `terse` settings read as `direct`, and `normal` as `balance`; the old scope/process choices are retired. Saving a new default replaces the old `modes` config without changing other settings.

From a terminal, `honey delusional on|auto|off|status --session ID` controls the overlay under the selected session (`auto` activates 1-turn Delusional framing only on open-ended architecture/optimization asks and stays quiet on routine or tight-scope prompts). Prompt shortcuts, including `honey delusional once: <task>`, use the prompt hook.

Append `--default` to `honey delusional auto --session ID` or `on --session ID` to save the preference for new sessions. `off --default` clears the default; a session-local `off` takes precedence. Bootstrap reads the preference without creating session state or claiming delivery. Run `honey rsi analyze [--days 30] [--json]` for noise-filtered session, Delusional A/B, rule enforcement and RSI pipeline diagnostics.

Automatic task continuity is on by default with native hooks: constraints, boundary status, rolling recovery saves/handoffs and compatible saved-report comparison. A clear continuation can restore one unfinished task in the same workspace with new proof obligations. See [automatic recovery and its limits](task-evidence.md#resume-unfinished-work). Paused/disabled Honey and `automation.enabled: false` disable these actions. Updating source alone does not prove that a running host has loaded the new runtime.

Also: `remember: when X, Y` teaches a rule now. Scopes: `(project)` `(claude)` `(codex)` `(skill:<name>)`, e.g. `remember (project): …`. `rsi off` · `rsi on` pauses learning for this session.

## Update and uninstall

honey checks for updates at session start, at most once an hour. For local Git marketplaces it fetches the newest `vX.Y.Z` release tag reachable from `main`, fast-forwards the checkout, and refreshes the installed plugin copies. It leaves local changes, feature branches and diverged checkouts untouched, reporting them as skipped even when they already contain the latest release tag. If a plugin refresh fails, it retries on a later session; the update notice appears after the refresh succeeds. The new version loads in a subsequent session. Remote plugin marketplaces use the agent's own marketplace update commands and follow the marketplace's configured ref. Turn updates off with `{"autoupdate": false}` in `~/.honey/config.json`. Codex checks the installed plugin contents as well as hook commands. Any plugin update, including an evaluated skill patch, can require fresh review in `/hooks`; Honey does not approve changed plugin code automatically.

`honey update` uses the same release selection for source checkouts and locally cached installs. It works from a detached release tag and explicitly fetches `origin/main` even when the clone only tracks an old tag. It refuses unreleased checkouts, reports skipped updates as failures, and returns a failure if the Codex cache cannot be refreshed; rerun the command to retry. Turning off automatic checks does not disable this explicit command.

For a one-time agent-assisted update and Honey-only hook review in Codex, say `update hooks` or `$honey update hooks`. This authorizes the agent to review and approve Honey for that run, check the release immediately, and report the result. It does not approve unrelated hooks or future releases.

```bash
honey update                                   # update now; then /reload-plugins in Claude
honey autoupdate --now                         # check release tags without waiting for the hourly interval
honey uninstall --dry-run && honey uninstall   # keeps ~/.honey; add --purge to delete it
```

Plugin-only installs:

```bash
claude plugin marketplace update honey-stack && claude plugin update honey@honey-stack
codex plugin marketplace upgrade honey-stack && codex plugin add honey@honey-stack
```
