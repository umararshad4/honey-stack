# Business and personal workflows

Pipe one normalized JSON object into `honey workflows evaluate KIND`. Use the business group for leads and proposals, and the personal group for profiles, usage and finance. These offline checks evaluate supplied evidence as of the specified date. They cannot verify that a website was consulted or that a person approved an artifact. Use authorized, current sources before making claims.

Use short labels, opaque account aliases and public HTTPS links without credentials, query strings or fragments. Omit private notes, internal tickets, customer images, account numbers and raw provider logs. These evaluations have no network, posting, payment or file-writing step.

## leads

Run `honey workflows evaluate leads` after reviewing a permitted Monster snapshot or export. Set the project’s `country`, `excluded_companies` and `excluded_countries` first. Normalize country names consistently, or include all aliases in exclusions. This example assumes a candidate based in CA.

```json
{
  "as_of": "2026-07-01",
  "snapshot": "2026-06-30",
  "existing": [{
    "buyer": "Studio", "country": "GB", "client": "Studio", "clientCountry": "GB",
    "kind": "contract", "need": "Retest login", "route": "Application form",
    "url": "https://example.org/job", "checked": "2026-07-01", "verified": true,
    "deadline": "2026-07-04", "status": "new", "remote": true,
    "eligible_from": ["CA"], "upfront": 0,
    "proof": {"approved": true, "public": true, "link": "https://example.org/demo"}
  }],
  "fresh": []
}
```

Keep existing deals in `existing` and new source records in `fresh`. Preserve buyer, country, client and clientCountry. For a confirmed direct buyer use the same party twice. Resolve each proof ID to the matching approved sample and check its public visibility. Set verified only after checking the original source, actual buying intent, deadline, route and eligibility on the review date.

Normalize each deal’s history, suppression list and pending state into a single status, including held parties even when their details are otherwise incomplete. Use `new` only after clearing all holds. Any recorded non-new status, including contacted, declined, pending or opt-out, suppresses matching buyer, client and optional person across both lists. Company matching ignores punctuation and case. Country matching uses exact normalized values.

Order each list by priority. Honey evaluates existing records first, returning at most three unique matches among buyer, contract and tender. Partner, listing and resume are counted separately. Same-day deadlines, fees, office requirements and policy exclusions disqualify a record. Missing evidence appears as counts by reason. Stars never bypass the checks.

## proposal

Run `honey workflows evaluate proposal` for a private email and quote. For currencies with two decimal places use integer cents. The estimate covers quantity at unit price. The cap includes extra units at that same price.

```json
{"service":"Retesting","quantity":3,"unit_cents":1049,"extra_units":1,"currency":"USD","assumptions":"One environment"}
```

The example estimates USD 31.47 and caps at USD 41.96. Optional counts `replies` and `paid_trials`, plus `advertised_cents` and `received_cents`, stay separate. Omitted observations remain unknown.

## profile

Run `honey workflows evaluate profile` with the intended identity and the accounts observed on the target surface. A single exact match allows a private comparison. Use labels for images and YYYY-MM for dates, or `present` for an ongoing role. Entries matching the profile’s `excluded_employers` are omitted from both views and counted.

```json
{
  "target":"work", "accounts":["work"],
  "before":{"image":"old headshot","visibility":"network","experience":[]},
  "after":{"image":"new headshot","visibility":"network","experience":[
    {"employer":"Studio","start":"2025-01","end":"present"}
  ]}
}
```

## usage

Run `honey workflows evaluate usage` for one provider, account, model and currency at a time. Include timestamp offsets. Start is inclusive, end exclusive. Token counts must separate ordinary input, output, cache creation and cache reads. Use non-overlapping records and a unique stable ID for each message or observation.

```json
{
  "scope":{"provider":"P","account":"work","model":"M","currency":"USD","start":"2026-07-01T00:00:00Z","end":"2026-07-02T00:00:00Z"},
  "events":[{
    "provider":"P","account":"work","model":"M","unit":"tokens","at":"2026-07-01T01:00:00Z","id":"msg-1",
    "counts":{"input":100,"output":10,"cache_write":20,"cache_read":40}
  }],
  "rates":{"input":100,"output":200,"cache_write":100,"cache_read":25},
  "invoice":{"scope":{"provider":"P","account":"work","model":"M","currency":"USD","start":"2026-07-01T00:00:00Z","end":"2026-07-02T00:00:00Z"},"basis":"api","cents":1}
}
```

For cumulative counters add `stream` with a distinct ID per fork. Supply the inherited balance in `baseline` using the same four keys on the first in-window event. Use `reset: true` for a known zero start or a confirmed counter reset. An unexplained decrease or absent baseline skips that interval and flags a gap.

Optional rates are integer cents per million tokens. Estimates are decimal strings in cents for counted events. An API invoice with identical scope and no observed gaps enables invoice minus estimate. A subscription invoice uses basis `subscription` and stays separate. Optional `quota_percent` and `app_cents` are independent whole numbers. Missing IDs, blocked records and absent invoices require follow-up. The evaluator cannot infer missing exports from unseen data.

## finance

Run `honey workflows evaluate finance` after reading dated primary sources for the specific jurisdiction and currency. The example is fictitious. Use one complete evidence row per source, record the last valid day as `expires` and leave unknowns missing. The optional rate is source text. Incomplete, blocked, stale and mismatched rows produce gaps without returning a rate.

```json
{
  "as_of":"2026-07-01","jurisdiction":"AA","currency":"USD",
  "sources":[{
    "jurisdiction":"AA","currency":"USD","url":"https://example.org/terms",
    "primary":true,"read":true,"published":"2026-06-10","checked":"2026-07-01","expires":"2026-07-31",
    "fees":"Monthly","eligibility":"Residents","tax":"Depends on status","access":"Notice required","rate":"Variable"
  }]
}
```
