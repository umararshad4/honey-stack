# Skills

Back to the [README](../README.md).

**Flow:** grill → plan → execute → verify → review → ship. Bugs start at **debug**.

**Automatic** (the agent picks them): `grill` · `plan` · `execute` · `debug` · `find-bugs` · `tdd` · `verify` · `review` · `ship` · `deploy` · `test-design` · `tooling` · `database` · `perf` · `observability` · `api-design` · `upgrade` · `incident` · `frontend` · `ux-writing` · `stageshow` · `qa` · `security` · `docs`

**On demand** (you call them): `honey` · `rsi` · `unslop` · `reverse-engineer` · `handoff` · `prototype` · `architecture` · `domain` · `teach` · `write-skill` · `principles` · `opensrc` · `project-verify` · `triage` · `research` · `statechart` · `gain` · `king-performance` · `stretch` · `super-animation` · `catwalk` · `next-to-start`

Invoke with `/honey:<skill>` in Claude Code or `$<skill>` in Codex.

## King Performance

Invoke `$king-performance` in Codex or `/honey:king-performance` in Claude Code. The [10× Win Hunt](../skills/king-performance/SKILL.md) measures six runtime areas and ranks verified fixes by user impact and risk.

- **Investigate** — `$king-performance profile this app and report only`
- **Build and publish** — `$king-performance hunt across this repo, use parallel agents and one worktree per fix, file PRs and check every hour for stalls`

The [original brief and follow-up](../skills/king-performance/references/prompts.md) are included. Recurring checks require an explicit request and a host scheduler.

## Find bugs

Ask `$find-bugs src/queue.ts` in Codex or `/honey:find-bugs src/queue.ts` in Claude Code. Give a behavior instead of a file if useful. For example, “Check whether cancelling a reservation can return stock twice.” With no target, the [skill](../skills/find-bugs/SKILL.md) starts from current changes, existing models or a stateful flow. It can check JS/TS directly, build a small temporary model or use an existing TLA+ spec. It reports the property, assumptions, bounds, coverage gaps, failing steps and suggested corrections. Fixes require authorization.

**React tests.** Ask “Can you test this?” in a React app, run `qa`, or invoke `find-bugs` directly. Honey starts [isolated setup](setup.md#react-tla-for-qa-and-test-requests) and directs the agent to the [React workflow](../skills/find-bugs/references/react-tla.md). The agent chooses a relevant contract, checks the observable behavior and runs the requested app tests. For example, a rewrite can preserve the final value while dropping a visible intermediate update.

Use `honey react-tla -- explain useState --walk` to locate related evidence. Use `honey react-tla -- check --only l5/library-contracts/SelectorStore.alt.cfg` to run a specific reference check. Forwarded commands run in the isolated consumer directory, so use absolute report paths. A passing reference check applies to its stated model or the pinned React 19.3.1 runtime. Confirm findings on the target app and renderer separately.

**Background checks** use the existing native hooks on both hosts. After a JS/TS or TLA+ edit or a model read, Honey can ask the agent to run a focused check with installed tools while continuing its task. This route depends on the host and available tools. Direct invocation also works without hooks and can use the project's `tla` dependency or `npx tla`.

`honey install` automatically provisions [TLA-ts](https://github.com/aidenybai/tla-ts) when Node.js and npm are available. It uses the locked `tla` package in `~/.honey/cache/tla` (or `$HONEY_HOME/cache/tla`). See [setup and troubleshooting](setup.md#tla-ts-for-find-bugs) for the opt-out, retries and plugin-only installs.

- Use `honey doctor` to check detection. With Node on PATH and that copy installed, Honey looks for self-contained `*.tla.ts` models at session start in the workspace root, `models/` and `specs/` (first 128 entries per directory). It also checks self-contained exported JS/TS files after supported edits. Files with imports and specs requiring configuration go through the agent when edited or opened as models.
- The detached worker checks temporary copies, one at a time per session. It considers up to eight targets per event, skips links, dependencies, common build directories and files over 128 KiB, and limits each run to 30 seconds and 128 KiB of output. It never runs a project-supplied CLI. Session state holds relative filenames, content hashes and status for up to 12 recent files. Raw checker traces stay out of the session record.
- The next eligible tool event or prompt in the same session brings a candidate to the agent once, if the file still matches. The agent rechecks the original, explains confirmed findings and flags uncertainty. Silence gives no assurance of coverage. A successful model check covers only the stated rules within the explored bounds. Use `security` for broader defensive review.
- To disable only the automatic checks, set `"find_bugs": false` inside the `automation` object in `~/.honey/config.json`. Setting `automation.enabled` to false or saying `honey off` also pauses scheduling and delivery. Direct skill calls remain available.

## Required design skills

Use the [27-skill selection table](../skills/frontend/references/batu.md) on every UI task. Each entry is a bundled, automatically available skill on both hosts. Apply all matches together and verify the result in context. Optional visual effects stay opt-in.

### UX writing

Every UI build and revamp uses [UX writing](../skills/ux-writing/SKILL.md), including visual updates that retain existing text. Review copy before layout, then check controls, errors, confirmations, loading and empty states in the rendered flow. The skill includes Batuhan Karasakal’s glossary example, copy builders and a dependency-free Node.js checker for supported source files and English locale JSON. Verify unsupported or dynamic text manually.

## Focused workflows

- **[`next-to-start`](../skills/next-to-start/SKILL.md)** runs the [Next.js 16 App Router migration](https://codemod.com/blog/next-to-tanstack-start) and checks the resulting TanStack Start app against the original. Use `$next-to-start` in Codex or `/honey:next-to-start` in Claude Code. Append the app path in a monorepo, e.g. `$next-to-start apps/web`. Append `preflight only` for a read-only compatibility check.

- **`super-animation`** — Try `$super-animation revamp this` to improve layout, navigation and interactions across the requested UI. It defaults to Light with opaque surfaces, elastic selection and smooth menus. Dark, Liquid Glass and theme switching are opt-in. You can also name a single interaction to refine. The [standalone HTML demo](../skills/super-animation/assets/workspace-demo.html) lets you try all three appearances and 30 component patterns.

- **`project-verify`** creates or maintains a project-local verification skill: launch, readiness/ownership checks, feature journeys, observable side effects, retained evidence and safe cleanup. A generated harness is ready only after its recipe runs successfully. `verify` and `qa` reuse it; a small edit does not require a new harness.
- **`triage`** reads complete reports, checks duplicates and existing fixes, and produces evidence-backed states and agent briefs. Its explicit reproduce/fix branch requires before/after proof and routes delivery through `ship`. RSI backlog qualification uses this same workflow; the background publisher and its opt-in settings are unchanged. This skill does not deploy a GitHub bot or automatically close, merge or release issues.
- **`research`** answers technical and product questions from primary sources, with constraints, source dates, citations and unknowns. Uses available Exa tools for deep discovery and available search/GitHub tools as fallback. `opensrc` remains the focused option for installed dependency APIs.
- **`statechart`** optionally checks queue, retry and workflow invariants with a model checker, records assumptions and finite bounds, and explains counterexamples. A checked model is not proof of the production code; missing checker prerequisites remain explicit.
- **`catwalk`** draws one flow as a Blueprint-style node graph in a single HTML file: execution and data wires, groups per function, and the real source behind each node. Zoom out for the map, zoom in to read the whole function beside its steps, and walk a path branch by branch. The renderer rejects nodes whose source lines don't exist and calls the caller never makes; indirect hops such as signals are drawn dashed and labelled.
- **`gain`** shows honey's measured benchmark gains (prepared QA run time, live agent QA context) as a one-shot scoreboard that cites each report. It never prints a per-repo saving; `review`'s debt scan gives real per-repo counts.
- **`stretch`** runs a deliberately extreme target (100x faster, delete half the code, every fixed bug as a test, every implicit invariant checked) with a locked baseline and guardrails: no test or benchmark edits, no benchmark-only shortcuts, user-visible removals need approval. It reports the measured result, including a missed target.
- **`architecture`** stays on demand. Use it to trace a similar feature, choose where new behavior belongs, and identify checks for new and existing callers. During other work, `review` and the reviewer agent raise an `architecture:` finding when a diff adds or reshapes a module boundary or callers reach into internals, and `tdd`/`test-design` name a missing test seam instead of mocking code you own. Both point to `/honey:architecture` rather than running it inline.
- **Frontend quality** stays in `frontend`, `qa`, `review` and `perf`: motion audit/review and frame diagnostics, realistic worst-case datasets, touch/viewport/safe-area checks and honest real-device coverage. `stageshow` owns mocked product illustrations and cursor demos, not the production application's component stack.
- **`rsi retro`** is a skill workflow for evidence-backed improvements to navigation, checks and tooling; it is not a CLI subcommand. `write-skill` carries agent-writing guidance, and `perf` uses a benchmark validity checklist before making speedup claims.

These focused entry points are explicitly invoked on both Claude Code and Codex; their descriptions do not expand the always-loaded workflow. Existing skills link to their relevant branches when needed.

## Browser QA

`qa` uses the tester-army/e2e CLI and project MCP server by default, with bundled upstream setup, test-writing, replay-cache, debugging, mobile, CI and bug-bash guidance. The runner and engine are installed in the app being tested; Honey does not bundle browser binaries. See [the QA command guide](../skills/qa/references/e2e.md).

Browser QA and verification also discover existing WebMCP tools for suitable setup, exploration and contract checks. Real user interactions, visual checks and backend assertions still prove their respective requirements. Unsupported pages fall back to ordinary e2e checks. The [WebMCP guide](../skills/qa/references/webmcp.md) includes an isolated Chromium runner and same-session e2e adapter; it does not add WebMCP to websites automatically.

WebMCP replaces eligible setup rather than adding a second walkthrough. QA reuses existing tests and verified sessions; standalone tool-contract checks run when that contract is relevant. Performance claims use repeated runs of the same cases, viewports, timeouts and assertions.

For live, agent-driven browsing with no matching test, `qa` prefers [agent-browser](../skills/qa/references/agent-browser.md) when it is installed. It ties Playwright MCP on wall time, and the agent reads 4.6× less snapshot text.

The [fast QA path](../skills/qa/references/fast-qa.md) uses native reports, avoids duplicate polling after verified readiness, and schedules independent flow files across bounded workers. It keeps failure screenshots and exact case coverage; shared accounts or data keep serial execution.
