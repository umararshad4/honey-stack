# Three-session Honey 2.0 comparison

All three started at `9e33c9f81c626a065a497a6ea556ee52485f4068`, received the same approved design, and used explicit Delusional guidance. The user selected the models and effort settings below. The parent reran the frozen acceptance script, each full repository suite and the same additional review probes against the delivered commits before choosing a base.

| Candidate | Requested configuration | Frozen acceptance | Full suite on parent macOS | Additional review probes |
|---|---|---|---|---|
| Opus | Opus 5.5, provider-default effort | 21/21 | 107 processes passed | 3/8 |
| Neon | Gemini 4 Neon, extra-high thinking | 21/21 | 110 processes passed | 5/8 |
| Astra | GPT-6.2 Astra, extra-high reasoning | 21/21 | 111 processes passed | 8/8 |

The suite sizes differ because each implementation adds its own tests. Those process counts are not quality scores. Frozen acceptance ties. The eight additional parent probes separate malformed-data handling, empty-check checkpoint refusal, exact session IDs, linked directories, numeric handling and long-context recall. They were added after delivery and are distinct from the original acceptance suite.

## Selected result

**Astra is the release base for this task.** It passed every additional review probe, retained task constraints under long context, and used compact shared scope/file validators. Neon handled more malformed-data cases than Opus but could omit constraints from a long recall. Opus retained constraints but needed several data-validation fixes. Detailed findings and delivered SHAs are in the individual review files and `manifest.json`.

The parent also integrates the earlier local mode/diagnostic/CI improvements, an explicit release-version target, test-shard coverage checks, and workflow-skill guidance that makes the new status/checkpoint/handoff tools usable during real work. Later integration fixes are recorded separately; they do not improve a candidate's first-delivery score.

## Integration corrections

The final branch adds tested handling for malformed task/check metadata and recovery of corrupt hook scope. It adopts an explicit `--request` task summary and preserves constraints when rebinding checks in the same workspace, with `--clear-constraints` for intentional removal. Workflow skills use the new commands at handoff boundaries. These changes were made after the three delivered candidates were scored.

## Limits

- This is one implementation task with three enabled conditions. It cannot show that Delusional mode beats ordinary Honey or prove a general model ranking.
- Model, effort, provider and native hook availability differ. T3 reported Neon's executed variant as `gemini-4-neon-xhigh`. Opus and Neon reported manual guidance; Astra reported observed native delivery with partial coverage. Badge text alone was never treated as proof.
- Concurrent runs share a host; elapsed times do not select the winner. The report comparison command processes declared data; the parent independently ran the checks reported here.
- The large-integer review probe originally required rejection. It was corrected to accept exact preservation or useful refusal, and all three were rerun. The frozen 21-check acceptance script was never changed.
- Local tests run on macOS. Release readiness additionally requires the final integrated tree and Linux/Windows CI, then separate verification of the published 2.0.0 tag and metadata.
