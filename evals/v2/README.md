# Honey 2.0 three-session trial

`acceptance.py` is frozen before candidate work. It exercises the approved CLI contracts in temporary, isolated Honey state without network or model calls. It may target another checkout with `--repo`.

```bash
python3 evals/v2/acceptance.py --name candidate --model MODEL --baseline COMMON_SHA --output /tmp/candidate.json
```

The baseline passes only 3 of 21 checks: those three are rejection checks that the old CLI also satisfies by rejecting unknown commands. Positive-path checks establish that the new features actually exist. This baseline is expected, not a regression claim.

The user selected Opus 5.5 with provider-default effort, Gemini 4 Neon with extra-high thinking and GPT-6.2 Astra with extra-high reasoning. Every session receives the same approved design and explicit Delusional guidance. These runs compare model-and-mode combinations; they do not isolate a causal benefit of the mode. Concurrent work on one host also makes elapsed timings descriptive rather than reliable performance rankings.

The parent reruns all checks, reviews each diff and records findings before integrating a selected result. Reports supplied to the new comparison command are declared evidence; the command does not execute or independently verify them.
