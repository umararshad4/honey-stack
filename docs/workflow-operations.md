# Production checks, daily drafts and access evidence

Run `honey workflows evaluate KIND` with one JSON object on standard input. These helpers compare evidence you supply. They never run the proposed command, contact a provider, write dates, submit time, install software or open a browser. A `matched` result means the supplied observations agree. It grants no permission and cannot authenticate a claim.

## Production

Keep the manifests and comparison inside the approved environment. Supply private input from a protected stream, never from a logged command line. This synthetic example prepares a simulation.

```json
{
  "phase": "simulate",
  "access": true, "inspected": true,
  "writes": false, "paid": false, "notifications": false,
  "recovery": "backup",
  "plan": {
    "environment": "production", "revision": "aabbcc9", "scope": "locale repair",
    "day": "2026-12-22", "shell": "zsh", "backup_required": true,
    "targets": ["a", "b"], "exclusions": ["c"]
  },
  "current": {
    "environment": "production", "revision": "aabbcc9", "scope": "locale repair",
    "day": "2026-12-22", "shell": "zsh", "backup_required": true,
    "targets": ["b", "a"], "exclusions": ["c"]
  },
  "argv": ["./locale", "--dry-run"]
}
```

- Review the exact program and effects first. `inspected` records that review. The helper cannot infer side effects from option names. The optional `argv` contains only public, reviewed arguments, never credentials, shell programs, customer details or record IDs. Honey quotes the arguments for sh, bash or zsh. An unknown shell, missing evidence, duplicate, overlap or changed scope prevents a command draft. IDs must be strings. The output reports difference counts.
- Choose `inspect`, `simulate`, `apply` or `verify` for the current step. Only `apply` may declare writes, provider charges or notifications. Record recovery as `none`, `backup`, `partial` or `reversible` and explain any recovery limits to the operator. A backup requirement needs verified backup evidence.
- For `apply`, first obtain explicit authorization for the exact operation. Set `authorized` and `writes` to true. Both manifests must agree with any requested `argv`, optional `paid` flag and `expected_notifications` list of recipient references. Mark `interrupted` true after an interrupted attempt to withhold a retry. Empty target sets return no command.
- For `verify`, compare the approved plan and the final pre-write manifest with the observed `changed` and `notified` lists. The check itself is read-only. Investigate missing changes, unexpected changes, touched exclusions, duplicates or notification discrepancies before considering a retry.

## Reports

```json
{
  "day": "2026-12-22",
  "rows": [{
    "ticket": "DEMO-42", "at": "2026-12-22T10:30:00Z",
    "revision": "aabbcc9", "work": "Corrected the reviewer assignment",
    "test": "Portal checks", "tested_revision": "aabbcc9", "result": "passed"
  }],
  "since": "2026-12-18", "recorded": ["2026-12-18", "2026-12-21"]
}
```

Use audience-safe one-line summaries only. Do not include logs, links, customer names or private identifiers. Collect authorized Git and handoff observations for this project before generating the draft. For an already scoped stream omit `project`. For mixed sources attach the appropriate project key to every row. The active profile determines the allowed project and timezone. Rows require an offset or UTC timestamp. The default day is today in that zone.

The output includes `resourcehub` lines and `asana` drafts keyed by ticket. Repeated revisions count once per ticket. Only `passed` or `failed` results with a matching tested revision enter the daily text. Check `gaps` for stale, conflicting, blocked or unchecked evidence. A `lines` override of 1 or 2 applies only to this draft. Without usable tests, a two-line entry places the ticket on its own line.

Supply `since` and the existing `recorded` dates together to list missing Monday–Friday dates through the selected day, up to 366 days inclusive. Review holidays and leave separately. No hours are inferred.

## Access

```json
{
  "requested": "BrowserX", "method": "BrowserY", "unavailable": true, "fallback": "BrowserY",
  "signed_in": true, "account_matches": true, "host_matches": true,
  "readable": true, "human_required": false
}
```

Run the smallest authorized read first. Record the actual method, target and identity checks without the address or account name. Omit `requested` to use the configured browser. A different browser needs both unavailability and a permitted fallback. Stop on failed access or human intervention.

## Release

```json
{
  "source": {"version": "1.2.3", "revision": "aabbcc9"},
  "published": {"version": "1.2.3", "revision": "aabbcc9"},
  "installed": {"version": "1.2.3", "revision": "aabbcc9"},
  "running": {"version": "1.2.2", "revision": "aabbcc8"},
  "hosts": {
    "codex": {"cache": {"version": "1.2.3", "revision": "aabbcc9"}, "trusted": true, "events": false}
  }
}
```

Supply the stable semantic version and the same revision format for each independently observed copy. Omit an unknown build to expose the gap. For plugins include one entry per relevant host (`codex` or `claude`), measuring trust and fresh hook events separately. Use an empty host object for an unobserved host. For visual changes set `visual` true and supply `relaunch_authorized`, `relaunched` and `surface_checked` observations. Include `required_icons` and `icons` lists for variant checks, and a `changelog` boolean when required.
