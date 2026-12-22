# Project workflows

A project profile lets Honey select one checklist from the current request. For example, “Read this ticket” calls for the history, attachments and linked requirements. “Implement it” calls for local changes, tests and a review. “Open a PR against staging” adds delivery checks. A side question keeps the active task intact.

Guidance is advisory. Honey cannot prevent a host from sending a message or guarantee the assistant reads a checklist. Tool permissions and the current request still govern every action. No profile grants authority. No background service or extra model call is required.

## Set up once

Run from the intended checkout. Use a private JSON file outside the repository to customize the defaults. This example is for an illustrative two-portal team.

```json
{
  "groups": ["engineering", "reports", "metrics"],
  "timezone": "UTC", "lines": 1,
  "portals": ["Office", "Vendor"],
  "roles": ["Reviewer", "Translator"],
  "environments": ["local"]
}
```

```sh
honey workflows setup --input - < "$HOME/team-profile.json"
honey workflows setup --apply --input - < "$HOME/team-profile.json"
honey workflows status
```

Setup previews without saving unless given `--apply`. Omitting the input uses defaults for a new profile and re-enables an existing profile. Updates merge the supplied keys. Lists replace the previous list. The complete settings appear in the preview. Select only the groups you need. All groups are available by default on opt-in.

| Group | Automatic guidance and available helpers |
|---|---|
| engineering | Ticket intake, review, design, implementation, delivery, focused status questions and the handoff below |
| production | [Compare target sets, inspect side effects and prepare one reviewed command](workflow-operations.md) |
| reports | [Draft tracker updates and daily entries by local date](workflow-operations.md) |
| access | [Check browser access, builds, installed versions and running copies](workflow-operations.md) |
| automation | [Compare sync observations, simulate quotas and gate optional launches](workflow-outcomes.md) |
| metrics | [Count repeated requests and optionally adapt handoff reminders](workflow-outcomes.md) |
| business | [Screen leads and prepare a quote](workflow-business.md) |
| personal | [Compare profiles, usage records and dated finance evidence](workflow-business.md) |

Use `honey workflows help KIND` for input examples and `honey workflows evaluate KIND` with one JSON object on stdin, up to 1 MiB. The assistant should gather authorized observations through existing tools. The helpers do not sign in, fetch tickets, access a database, send drafts or change schedules. Supply normalized evidence, without credentials, raw logs or customer material. The source and destination of a sync must have been checked separately.

Use the same country names or codes across the private `country`, `excluded_countries` and lead data. Set `excluded_companies` for both buyer and end client and `excluded_employers` for profile drafts. Configure `browser` as a short name and `timezone` as an installed IANA zone. UTC works without a timezone database.

## Change one choice

- “Two lines this time” after a report changes the next draft. A one-time `lines` field on the reports input has the same effect.
- “Always use two lines for this project’s daily recap” as a complete user message saves that field when reporting is enabled. One or two lines are supported. Other changes use setup.
- `honey workflows undo` restores the previous profile. `honey workflows disable` pauses guidance and evaluations. `honey workflows forget` removes the profile and its outcome counters. Existing Honey sessions and user files stay in place.
- `honey off` pauses session guidance. Disabling Honey automation stops workflow guidance. Pausing learning with `rsi off` also pauses new handoff measurements.

Profiles use the local Git common directory and registered worktree membership. A clone with the same remote gets no settings. Outside Git, use the same exact directory. Each project is configured separately. No command scans your home directory. The versioned file at `$HONEY_HOME/state/workflow-preferences.json` is capped at 32 KiB. The state directory is ignored by Honey’s local Git history. The setup command checks this when Honey home is a Git repository. Private outcome history has a 30-day window. Files from the handoff input stay on stdin.

## Prepare a handoff

The same session and task directory must be used for each command. On Claude add `--agent claude` and the actual `--session` if the host does not supply it. Inspect the current task and proposed matrix before choosing tests.

```sh
honey task status --json
honey task handoff --for-reply --json
honey task run --check verification --cell local/Office/Reviewer -- python3 -m unittest tests.test_office.Reviewer
honey task handoff --for-reply --json
```

Replace the sample command with a test that actually exercises that cell. Use a required check name shown by task status. Use a separate command per case. The runner pins the label to the test attempt, scope and workspace snapshot. Honey can observe that the command passed. The tester is responsible for choosing a command that covers the labelled role. A rerun of the same command supersedes the prior attempt. The view covers at most 256 combinations and uses the existing bounded task history of 40 recent calls. Missing dimensions use `default`. Use focused profiles for large matrices.

The ordinary handoff output is unchanged. The new JSON view adds `reply`. Copy its entire `binding` into the facts input after testing. This illustrative fragment omits the binding, so it cannot be submitted as-is.

```json
{
  "ticket": "DEMO-42",
  "title": "Preserve reviewer notes",
  "link": "https://example.org/tickets/42",
  "work": "Preserved reviewer notes during reassignment",
  "cells": [
    {"id":"local/Office/Reviewer","screenshot":"artifacts/reviewer.png"},
    {"id":"local/Vendor/Translator","status":"blocked","reason":"Sign-in unavailable"}
  ],
  "requirements": [
    {"id":"ask-1","before":"Notes disappeared","change":"Retained existing notes",
     "surfaces":["Review form"],"deviation":"None","cells":["local/Office/Reviewer"]}
  ]
}
```

```sh
honey task handoff --for-reply --facts - --json < "$HOME/reply-facts.json"
```

- Supply the latest binding. Another task or revision is rejected. Local edits make previous observations stale. A dirty checkout cannot establish a tested commit. Outside Git the handoff cannot verify a source snapshot.
- Omitted cases remain unchecked unless the runner observed a matching test. A supplied pass without a matching test is labelled reported. Mark blocked or failed cases explicitly. Exclusions need a reason. Supply an accessible workspace-relative screenshot for visible work. Honey checks the file and reports its presence. Inspect the image separately for content and relevance.
- Requirement IDs come from the handoff. Missing details stay visible. An audience-safe work summary and ticket ID produce private drafts when reporting is enabled. Avoid signed links. No tracker or date ledger is updated.
- Add `--remote` only for an authorized live lookup. This reads the exact branch and PR through Git and gh from the current checkout. Check the expected base, remote commit and gaps. A missing or ambiguous response cannot prove absence. CI and deployment remain separate checks. No push or PR creation is performed.
- Without native hooks the automatic hints and measurements may be absent. Check `honey status` separately on each host. Use the explicit task and evaluation commands for manual coverage.
