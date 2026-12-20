# Batu design skills plan

**Goal** — Require all applicable skills from the 27-skill collection on UI work.
**Approach** — HOLD. Use automatic plugin skills and one shared selection table. Importing only references would lose direct invocation. Loading all guides on every request would waste context and encourage unrelated changes.
**Design** — Use the existing frontend, UX writing, verification and release workflows.

## Global constraints

Keep the existing 3,500-character description budget, startup limit, MIT notices and translated-copy regression fix. Preserve user choices and project conventions. No new paid service or app dependency.

## File map and checks

1. Test packaging in `tests/test_design_skills.py`. Add the other 26 directories under `skills/`, with metadata for both hosts and all supporting files. Compare to the pinned source, run local checkers and render the illustration example offline.
2. Test both host prompts in `tests/test_modes.py`. Connect startup, subagents, the router, UI builds, revamps and handoff to `skills/frontend/references/batu.md`. Check every route and its target, including overlapping tasks and opt-in effects.
3. Check `python3 tests/run.py`, validate the plugin in isolation, then update the existing PR. Verify the release and installed hosts after merge.
