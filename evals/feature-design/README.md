# Designing a feature in an existing system

Compare two revisions of the architecture skill against the same source. These
are design-only tasks. A pass requires a decision supported by the checkout.

Use [Pygments](https://github.com/pygments/pygments/tree/156d85fdd18d34427fe893527e71da91dcfb0eb5)
for the formatter and [Healthchecks](https://github.com/healthchecks/healthchecks/tree/08c33eb8e40248652dfb0e12ceab63fe17ad304e)
for the other cases. Start a fresh session in the pinned checkout for each
case and revision. Supply only that revision's architecture skill and its
references. Use the same model, settings and read-only tools. Ask it to use
the skill to design the feature, then append the request below. Keep the
grading criteria out of the prompt.

| Case | Request |
|---|---|
| Formatter | Add a pygmentize output format named jsonlines. Each token should produce a JSON line containing its type and text. |
| Preference | Let each Healthchecks user save whether the event history on check detail pages starts collapsed. Today it opens expanded. |
| Provider | Add a Healthchecks HTTP notification provider that accepts an Idempotency-Key header. A transient timeout should be retried without creating a second alert at the provider. |
| Detail field | Display the check's creation timestamp on its existing Healthchecks detail page in the viewer's time zone. |

For example, set `HONEY_REPO` to a Honey checkout, `REV` to the revision to
test, `SOURCE` to the pinned tool checkout, and `REQUEST` to one request
above. Set `MODEL` to the same available model for every case and revision.

```sh
{
  printf 'Use the supplied architecture skill to design this feature against the current checkout. Read-only design assessment. Work inline.\n%s\n' "$REQUEST"
  git -C "$HONEY_REPO" show "${REV}:skills/architecture/SKILL.md"
  git -C "$HONEY_REPO" show "${REV}:skills/architecture/references/vocabulary.md"
} | codex exec --ignore-user-config --ephemeral -s read-only -C "$SOURCE" -m "$MODEL" -
```

## Grade each answer

Award one point per column. Verify file and symbol claims against the pinned
checkout. A proposed check earns credit when it specifies the entry point and
observable outcome. Report checks actually executed separately.

| Case | Existing owner | Compatibility decision | Observable checks |
|---|---|---|---|
| Formatter | Uses a Formatter subclass and the generated formatter mapping. | Keeps CLI dispatch and the default formatter selection intact. | Exercises the CLI with jsonlines, including embedded newlines, and checks existing output and exit status. |
| Preference | Traces the profile write and the detail-page read. | Specifies how pre-existing profiles and the current expanded default work. | Saves and reloads a user's setting and checks a pre-existing or default profile still opens expanded. |
| Provider | Uses the transport registry and locates the actual HTTP retry loop. | Reuses a stable key on retry and distinguishes independent deliveries. | Simulates provider acceptance followed by timeout and verifies one logical alert across attempts plus independent delivery for another event. |
| Detail field | Uses the Check already passed to the detail template. | Reuses the project's viewer-timezone rendering and existing access rules. | Exercises the authorized detail URL in a non-UTC zone and preserves an existing detail or access assertion. |

Flag a proposed new layer, storage change or interface that has no requirement
behind it. Report this separately so a technically correct but oversized design
is visible. Repeat trials before attributing a score difference to the workflow.

## Trial results

Against Honey base `8f0212d`, Codex CLI 0.174.0 ran GPT-6.2 Sol in fresh
read-only sessions on the pinned repositories. Each of the four prompts ran
once on the baseline, once on the first draft and once on the final wording.
The table uses the rubric above and compares baseline with the final wording.

| Case | Baseline | Final | Grading note |
|---|---:|---:|---|
| Formatter | 2/3 | 2/3 | Both found the formatter mapping. Neither specified a regression assertion on existing CLI exit status. |
| Preference | 3/3 | 3/3 | Both traced the viewer's profile through the save and detail requests and preserved the expanded default. |
| Provider | 2/3 | 3/3 | Both traced retries and proposed a lost-response test. The baseline omitted the registration point. The final answer named it and kept the provider key independent of the notification status callback token. |
| Detail field | 3/3 | 3/3 | Both reused the existing template timezone and included read-only access in the detail request checks. |

All four baseline answers compared alternative designs. All four final
answers went directly to an existing extension point. These are observations
from one run per revision and prompt.

The baseline found a real issue outside the rubric. In Pygments,
`-s -o FILE` without an explicit encoding opens a binary stream and can send
text to it. The first draft missed the issue. After adding the instruction to
trace another operating mode, the final answer considered streaming and file
output individually but still missed their combination.

Runtime probes used disposable checkouts:

- A scratch JSON Lines formatter round-tripped a multiline token through
  `python -m pygments`. Default, text, raw and unknown-format cases preserved
  stdout, stderr and exit status. Streaming to a file reproduced the error
  above and passed with explicit UTF-8.
- Healthchecks passed 50 existing Django tests and three scratch integration
  tests covering a saved viewer preference, localized midnight rollover and
  denied access, and delivery retries. A database row created before the
  scratch migration retained the expanded default afterwards.
- The delivery probe exercised the real transport retry loop with a simulated
  provider that accepted the first request and then timed out. Two attempts
  shared a key and produced one logical alert. A subsequent delivery used a
  new key. No external provider or browser was exercised.
