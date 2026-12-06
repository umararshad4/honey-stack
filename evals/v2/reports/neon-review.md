# Neon candidate review

Reviewed delivered commit `01da3a071b3483ce13af35e39613a0cfd4d3fb5a` against common baseline `9e33c9f81c626a065a497a6ea556ee52485f4068`. T3 confirmed requested model `gemini-4-neon`, executed variant `gemini-4-neon-xhigh`, and `thought_level: xhigh`. Delusional guidance was manual; Neon has no claimed native Honey hook integration.

## Independently measured

- Frozen acceptance: **21/21 passed**, using the parent's unchanged script against the delivered checkout.
- Repository suite: **57 files, 110 processes passed** on local Python 3.15.2.
- Frozen evaluation files and version numbers were unchanged.
- The same six additional parent holdouts used for Opus: **4/6 passed**. Malformed task constraints, huge integer timing, symlinked checkpoint directories and invalid session IDs were handled correctly.
- Separate context probes: the malformed-proposal queue did not crash status, but task constraints disappeared from a long compaction recall containing prior asks, standing instructions and a pasted guideline. Opus retained the same constraints under this probe.

## Required corrections before release

- `honey/checkpoints.py:142`: a checkpoint whose operation is a list raises `TypeError` instead of a useful exit-2 error. Reproduced through resume; the active task stayed unchanged.
- `honey/checkpoints.py:152`: an edited execution checkpoint with an empty check list resumes with “missing checks: none”. Require a verification obligation for execution checkpoints.
- `honey/recall.py:96`: constraints are appended after the ask ledger, standing instructions, guideline and learned rules. The final 3200-character truncation can remove them entirely. Reserve space for task constraints before older context and make any truncation explicit.
- `honey/tasks.py:301`: malformed execution checks are converted to an empty list and `missing()` returns no obligations. The candidate's own test asserts this behavior. Treat malformed evidence metadata as unknown/unverified rather than allowing it to appear complete.
- README examples mix shell commands with syntax placeholders such as `on|off|status` and `[--json]`. Replace the quickstart examples with commands that run as written after ID/path substitution.

## Strengths and tradeoffs

The candidate rejects aliased session IDs, avoids read-only lock creation, handles Claude session variables, rejects duplicate report keys and huge integers, validates symlink components and checkpoint allowlists, and has substantial negative-path tests. It also exposes a useful explicit task summary flag. It adds roughly twice as many lines as Opus, with separate state loaders and formatting logic; the additional validation should be retained only where it protects an observable behavior.

## Selection status

No winner selected. Preserve this first-delivery result; later parent corrections must be reported separately. Common acceptance ties with Opus, while additional hardening and long-context results differ.
