# Automation outcomes and handoff quality

Enable the automation group for `sync` and `schedule`, and the metrics group for `metrics`. Run each command in the intended project. Each reads one JSON object from standard input. Use local aliases for sources and accounts. Never paste credentials, inbox content or customer identifiers.

## Sync

`honey workflows evaluate sync` compares observations supplied by the caller. Obtain them independently from the authorized source and destination first. The command makes no connection to either service. It stores a private summary only.

Example input for a mailbox sync, with illustrative Unix timestamps. Use the actual observation time within the past 30 days for `checked_at` and the corresponding cutoff for each `through`.

```json
{
  "stream": "mail-sync", "account": "personal", "scope": "inbox",
  "run_id": "run-42", "run_status": "completed", "checked_at": 1797946200,
  "source": {"status": "ok", "account": "personal", "scope": "inbox", "complete": true, "through": 1797946200, "snapshot": "v21"},
  "destination": {"status": "ok", "account": "personal", "scope": "inbox", "complete": true, "through": 1797946200, "snapshot": "v21"}
}
```

Use a stable scope including the query and window definition. Each snapshot must represent the complete comparable result through that cutoff, such as a content digest. Do not use a count or a timestamp alone. A partial page must set `complete` to false. A blocked read can send just `{"status":"blocked"}`.

- Run status can be completed, interrupted, cancelled or failed. Read status can be ok, blocked, partial, failed or unknown.
- A completed run with matching, fully covered observations establishes a baseline. Later results are changed or unchanged relative to the last good baseline. Check `last_verified_at`, `compared_to`, `coverage`, `summary` and `next`. These values describe the supplied evidence only.
- A blocked, partial, unknown or failed observation leaves the previous watermark intact. Reusing a run ID or submitting an earlier or equal timestamp cannot advance it. Use one cutoff per run in a stream.
- For searches set `"mode":"search"`, supply `qualified` as a nonnegative integer and omit the destination. Two consecutive verified empty searches suggest revisiting sources or buyer criteria. Exclusions stay in force.
- `notify` is a hint for the caller. It highlights changed results and newly observed failures, and groups repeated identical failures. Honey sends nothing.

## Schedule

`honey workflows evaluate schedule` replays launch decisions at the candidate time using Unix seconds. This is a read-only simulation. No launcher integration is assumed and `enforced` is always false.

```json
{
  "runs": [
    {"run_id": "d1", "at": 100, "finished_at": 120, "kind": "direct", "provider": "provider-a", "account": "work", "result": "limit", "reset_at": 900},
    {"run_id": "s1", "at": 140, "kind": "optional", "provider": "provider-a", "account": "work", "result": "failed"}
  ],
  "candidate": {"at": 200, "kind": "optional", "provider": "provider-a", "account": "work", "workspace_ok": true}
}
```

Use `limit` only for a terminal usage-limit error and `reset_at` only for an authoritative reset. Other results include `completed`, `failed` and `routing`. If omitted, finish time equals start time. Inputs without an identified provider and account, stale usage snapshots, unrelated accounts and nonoptional candidates cannot trigger deferral.

The example recommends `would-defer` until 900. Six hours is the upper bound from each observed terminal error. A completed direct run on the same provider and account ends the pause early. Skipped runs cannot extend it. The replay counts `suppressed_failures` and `lost_completions` for the supplied history. Duplicate run IDs for one provider and account count once. A candidate with an existing optional run ID returns `duplicate`. A missing workspace returns `check-routing` independently. Otherwise the default is `observe`. No retry or schedule change follows.

## Metrics

Run `echo '{}' | honey workflows evaluate metrics` to inspect project counts. Eligible handoffs come from observed implementation and delivery turns. Repeated delivery of one revision counts once, using the observed test snapshot or the task revision and mutation after an observed edit. A reply without either observation counts as unobserved. The first five retained handoffs form the pilot. Fewer than five gives an incomplete result. Passing requires at most one repeat across all five and zero observed contradictions or read-only violations. Positive claims lacking observed proof leave the pilot incomplete.

A repeat asks for an omitted link, push status, screenshot or test result within the same task revision. Explicit gaps count as reported. One request can cover two missing fields and still count as a single prompt. Short natural-language matching is approximate. Unclear prompts and claims that lack observable evidence have separate counters. The pilot cannot detect entirely unobserved sessions or establish that every assertion is true. A missing Stop can be counted when a later prompt arrives.

The weekly section aggregates counts for enabled projects over the last seven days by handoff date. Repeated omissions can suggest a format change. No rule changes automatically.

## Storage

Each project has a separate, locally locked journal under Honey's ignored state directory. Observations are bounded to the most recent 1,500 entries of each kind within 30 days. Expired rows are ignored on read and pruned at the next write. Rows contain hashes, outcome codes, coverage, timestamps and counts. No prompts, URLs, account names, raw snapshots or source data are stored by these evaluators. Forgetting the project clears the journal.

## Optional job launcher

`honey workflows evaluate schedule` remains a simulation. Separately, an external launcher can run `honey workflows gate` **before** each optional job, using the schedule input above with a current, verified `workspace_ok`. The gate uses the machine clock. Pass only a matching provider and opaque account key, and recent terminal results. A launcher may also supply one `window` object with the same provider and account, integer Unix seconds `checked_at` and `reset_at`, and a numeric `remaining`. An exhausted sample is usable for at most five minutes. A more recent successful direct run supersedes the sample.

Enable this in one project with `echo '{"gate":true}' | honey workflows setup --input - --apply`. Repeat with `false` to switch it off. The gate returns 0 for allow, 3 for a skipped wakeup (routing, duplicate, cooldown or exhausted quota), and 2 for a malformed request. A launcher should independently check its workspace, account binding, job identity and enabled state. A skipped wakeup needs no catch-up run. Use an ordinary exit-code check, for example:

```sh
honey workflows gate < "$observations" && run_optional_search
```

This command never starts a job or edits a schedule. Only jobs wired to the gate use it. Direct, urgent and unclassified work bypass the quota check. Local operations without a model account still get a routing check. Historical runs and account aliases do not grant permission to start a command.

## Adaptive handoff reminders

Set `{"adaptive":true}` through the same project setup command. With learning and metrics enabled, Honey brings a relevant missing field to the front of the next implementation or delivery checklist when it prompted follow-ups on two distinct handoffs in the past seven days. Only links, push status, screenshots and tests can be promoted. The reminder expires with the observations. It cannot change permissions, exclusions, reporting formats or group membership. Set `adaptive` to false to stop reminders while keeping measurements.
