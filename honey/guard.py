"""PreToolUse guard for destructive shell commands (ported from the user's MCT guard-dangerous-command.py).

Tokenizes the command (respecting quotes and shell operators) and inspects the actual command name and
arguments, so dangerous words used as data pass while real destructive commands are caught, including ones
behind interpreter wrappers (`bash -lc`), git global options and pipes (`xargs rm -rf`).

Best-effort SAFETY NET, not a sandbox: runtime indirection (`a=/; rm -rf $a`) or decoded payloads get through.
check() returns (reason, severity): severity "ask" = recoverable-but-risky (git history, cloud resources),
"deny" = catastrophic. Under bypassPermissions or on Codex every hit is a deny.
"""
from __future__ import annotations

import os
import posixpath
import re
import shlex

HOME_PREFIXES = ("~", "$HOME", "${HOME}", "$USERPROFILE", "${USERPROFILE}", "%USERPROFILE%")
DRIVE_RE = re.compile(r"^[A-Za-z]:(?:[\\/]|$)")  # Windows drive paths: C:/, C:\, bare C:
INTERPRETERS = {"bash", "sh", "zsh", "dash", "ksh", "fish", "ash"}
# git global options that take a value (consume the following token).
GIT_VALUE_OPTS = {"-c", "-C", "--git-dir", "--work-tree", "--namespace", "--exec-path", "--super-prefix"}
_SQL_DESTRUCTIVE = re.compile(r"\b(?:DROP\s+(?:TABLE|DATABASE|SCHEMA)|TRUNCATE)\b", re.I)
DANGEROUS_RM_TARGETS = {"/", "/*", "*", ".", "..", "./", "/.", "/*/"}
# Raw block devices (write here destroys a disk). Matches /dev/sda, /dev/rdisk0, etc.
DEVICE_RE = re.compile(r"/dev/(r?disk\d|sd[a-z]|nvme\d|hd[a-z]|vd[a-z]|mmcblk\d|loop\d)", re.IGNORECASE)
PROTECTED_WRITE_RE = re.compile(r"/(etc/(passwd|shadow|sudoers|hosts)|boot/)", re.IGNORECASE)


def _is_abs_or_home(target: str) -> bool:
    return target.startswith("/") or target.startswith(HOME_PREFIXES) or bool(DRIVE_RE.match(target))


def _norm(path: str) -> str:
    """Shell-style path for comparison: forward slashes, no `.`/`..`, case-folded on Windows."""
    path = posixpath.normpath(path.replace("\\", "/"))
    return path.casefold() if os.name == "nt" else path


def _is_abs(path: str) -> bool:
    path = path.replace("\\", "/")
    return path.startswith("/") or bool(DRIVE_RE.match(path))


def _deep_enough(root: str, parts: int) -> bool:
    """At least `parts` path components below the filesystem or drive root (never `/` or a bare `C:`)."""
    names = [name for name in root.split("/") if name]
    if names and DRIVE_RE.match(names[0] + "/"):
        names = names[1:]
    return len(names) >= parts


def _temp_roots() -> set[str]:
    import tempfile  # only when an absolute rm/find target needs it: tempfile pulls shutil, lzma and zstd
    roots = {"/tmp", "/private/tmp", tempfile.gettempdir(), os.environ.get("TMPDIR", ""), os.environ.get("TEMP", "")}
    # A temp variable set to `/` or `C:\` must not exempt the whole disk.
    return {r for r in (_norm(r) for r in roots if r and _is_abs(r)) if _deep_enough(r, 1)}


def _workspace_root(cwd) -> str | None:
    """cwd as a root whose contents may be cleaned; None for /, home or anything shallower."""
    if not isinstance(cwd, str) or not _is_abs(cwd):
        return None
    root = _norm(cwd)
    home = _norm(os.path.expanduser("~"))
    if not _deep_enough(root, 3) or home == root or home.startswith(root + "/"):
        return None
    return root


def _is_scoped_cleanup(target: str, cwd=None) -> bool:
    """True when an absolute target sits strictly inside the workspace or a temp dir, not the root itself
    and not a top-level glob over it (`<root>/*`)."""
    for prefix in HOME_PREFIXES:
        if target == prefix or target.startswith((prefix + "/", prefix + "\\")):
            target = os.path.expanduser("~") + target[len(prefix):]
            break
    if not _is_abs(target):
        return False
    path = _norm(target)
    for root in _temp_roots() | ({_workspace_root(cwd)} - {None}):
        if path.startswith(root + "/"):  # roots are normalized and never `/`, so this is a strict prefix
            first = path[len(root) + 1:].split("/", 1)[0]
            # `<root>/*` sweeps the whole root; `<root>/lh-*.json` names its own files.
            if re.sub(r"\[[^\]]*\]|[*?.]", "", first):
                return True
    return False


# Commands that run the command after them. Their own options are skipped; the listed ones take a value.
_PREFIX_CMDS = {"sudo": {"-u", "-g", "-h", "-p", "-C", "-U", "-r", "-t", "-T", "-D"}, "doas": {"-u", "-C"},
                "env": {"-u", "-C", "-S"}, "nice": {"-n"}, "ionice": {"-c", "-n", "-p"}, "nohup": set(),
                "time": {"-f", "-o"}, "command": set(), "exec": {"-a"}, "builtin": set(), "caffeinate": {"-t", "-w"},
                "stdbuf": {"-i", "-o", "-e"}, "timeout": {"-s", "-k", "--signal", "--kill-after"}, "chrt": set(),
                "taskset": set(), "unbuffer": set(), "watch": {"-n", "-d"}, "then": set(), "do": set(),
                "else": set(), "if": set(), "while": set(), "until": set(), "!": set(), "{": set()}
_ASSIGN = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*=")


def _command_positions(segment: list[str]) -> list[int]:
    """Indices of tokens that run as commands: the first word (after VAR=value assignments and wrappers such
    as sudo/env/timeout) and the command after find -exec. An argument that merely names a dangerous tool
    (`which mkfs.ext4`, `grep "rm -rf"`) is data, not a command."""
    out, i, n = [], 0, len(segment)
    while i < n:
        while i < n and _ASSIGN.match(segment[i]):
            i += 1
        if i >= n:
            break
        out.append(i)
        base = segment[i].rsplit("/", 1)[-1]
        if base not in _PREFIX_CMDS:
            break
        valued = _PREFIX_CMDS[base]
        i += 1
        positional = 1 if base == "timeout" else 0  # timeout DURATION COMMAND
        while i < n and (segment[i].startswith("-") or (base == "env" and _ASSIGN.match(segment[i]))):
            i += 2 if segment[i] in valued else 1
        i += positional
    for j, tok in enumerate(segment):
        if tok in ("-exec", "-execdir", "-ok", "-okdir") and j + 1 < n:
            out.append(j + 1)
    return sorted(set(out))


def _tokens(command: str) -> list[str]:
    lexer = shlex.shlex(command, posix=True, punctuation_chars=True)
    lexer.whitespace_split = True
    return list(lexer)


def _split_segments(tokens: list[str]) -> list[list[str]]:
    operators = {";", "|", "||", "&&", "&", "(", ")", "\n", "<", ">", ">>", ">|", "|&"}
    segments: list[list[str]] = []
    current: list[str] = []
    for token in tokens:
        if token in operators:
            if current:
                segments.append(current)
                current = []
        else:
            current.append(token)
    if current:
        segments.append(current)
    return segments


def _rm_is_destructive(args: list[str], stdin_fed: bool = False, cwd=None) -> bool:
    recursive = force = False
    targets: list[str] = []
    for arg in args:
        if arg in ("--recursive", "--recursive=true"):
            recursive = True
        elif arg == "--force":
            force = True
        elif arg.startswith("--"):
            continue
        elif arg.startswith("-") and len(arg) > 1:
            flags = arg[1:]
            if "r" in flags or "R" in flags:
                recursive = True
            if "f" in flags:
                force = True
        else:
            targets.append(arg)
    if not (recursive and force):
        return False
    # Fed by a pipe/xargs (targets arrive on stdin) — recursive force rm is unsafe.
    if stdin_fed and not targets:
        return True
    return any(target in DANGEROUS_RM_TARGETS or (_is_abs_or_home(target) and not _is_scoped_cleanup(target, cwd))
               for target in targets)


def _git_subcommand_args(args: list[str]) -> list[str]:
    """Strip leading git global options to find the real subcommand + its args."""
    i = 0
    while i < len(args):
        a = args[i]
        if a in GIT_VALUE_OPTS:
            i += 2
            continue
        if a.startswith("-"):
            i += 1
            continue
        return args[i:]
    return []


def _git_is_destructive(args: list[str]) -> str | None:
    sub = _git_subcommand_args(args)
    if not sub:
        return None
    if sub[0] == "reset" and "--hard" in sub:
        return "Destructive git reset --hard without explicit human approval."
    if sub[0] == "clean":
        flags = "".join(a[1:] for a in sub if a.startswith("-") and not a.startswith("--"))
        if "f" in flags and "d" in flags:
            return "Destructive git clean -fd[x] without explicit human approval."
    if sub[0] == "push":
        if ("--force" in sub or any(a.startswith("-") and not a.startswith("--") and "f" in a[1:] for a in sub)
                or any(a.startswith("+") and len(a) > 1 for a in sub[1:])):  # +refspec is a force push
            return "Git push --force without explicit human approval (use --force-with-lease)."
    if sub[0] == "checkout" and any(a in (".", "*", ":/") for a in sub[1:]):
        return "Discarding all working-tree changes (git checkout -- .)."
    if sub[0] == "restore" and "--staged" not in sub and any(a in (".", "*", ":/") for a in sub[1:]):
        return "Discarding all working-tree changes (git restore .)."
    if sub[0] == "stash" and len(sub) > 1 and sub[1] in ("drop", "clear"):
        return "Dropping stashed work (git stash drop/clear)."
    flags = "".join(a[1:] for a in sub[1:] if a.startswith("-") and not a.startswith("--"))
    if sub[0] == "branch" and ("D" in flags or (("d" in flags or "--delete" in sub) and ("f" in flags or "--force" in sub))):
        return "Force-deleting a branch (git branch -D)."
    return None


def _interp_inline_command(segment: list[str]) -> str | None:
    """If a segment is an interpreter invoked with -c (possibly bundled flags like
    -lc/-ec/-xc), return the inline command string it would run."""
    for i, tok in enumerate(segment):
        if tok.rsplit("/", 1)[-1] not in INTERPRETERS:
            continue
        for j in range(i + 1, len(segment)):
            a = segment[j]
            if a == "-c" or (a.startswith("-") and not a.startswith("--") and "c" in a[1:]):
                return segment[j + 1] if j + 1 < len(segment) else None
            if a.startswith("-"):
                continue
            break  # a non-flag operand before any -c means a script path, not inline
    return None


_HEREDOC_RE = re.compile(r"(?<!<)<<(-?)[ \t]*(['\"]?)([A-Za-z_][\w.-]*)\2")


_SHELL_CONSUMERS = INTERPRETERS | {"eval", "source", ".", "xargs"}


def _unquoted(prefix: str) -> bool:
    """True when `prefix` ends outside any quote and comment, so a following `<<` is a real operator.
    ANSI-C / locale quoting (`$'...'`, `$"..."`) parses differently in shlex than in bash: treat as quoted,
    which keeps the following lines under inspection."""
    if "$'" in prefix or '$"' in prefix:
        return False
    try:
        return shlex.split(prefix, comments=True) == shlex.split(prefix)
    except ValueError:
        return False


_SUBSTITUTION_RE = re.compile(r"\$\(([^()]*)\)|`([^`]*)`")


def _split_heredocs(command: str) -> tuple[str, list[str]]:
    """Drop heredoc bodies from the command text: they are data for the receiving program. Bodies a shell
    consumes (`bash <<EOF`, `cat <<EOF | sh`, `eval "$(cat <<EOF`) are returned to be checked as commands.
    Fails closed: a quoted `<<` or a heredoc with no terminator line keeps its lines in the command text."""
    lines = command.split("\n")
    kept: list[str] = []
    shell_bodies: list[str] = []
    i = 0
    while i < len(lines):
        line = lines[i]
        kept.append(line)
        i += 1
        for m in _HEREDOC_RE.finditer(line):
            if not _unquoted(line[:m.start()]):
                continue
            strip_tabs, word = m.group(1) == "-", m.group(3)
            end = i
            while end < len(lines) and (lines[end].lstrip("\t") if strip_tabs else lines[end]) != word:
                end += 1
            if end >= len(lines):
                break  # no terminator: not a well-formed heredoc, keep and inspect the rest as commands
            body = "\n".join(lines[i:end])
            i = end + 1
            head, tail = line[:m.start()], line[m.end():]
            before = re.split(r"[;&|(`]", head)[-1].split()
            piped = re.search(r"\|\s*(?:\S*/)?(" + "|".join(re.escape(c) for c in sorted(_SHELL_CONSUMERS)) + r")(?=[\s;&|()<>`]|$)", tail)
            # Unquoted delimiter: bash runs command substitutions inside the body, so it is a command too.
            expands = not m.group(2) and ("$(" in body or "`" in body)
            if expands or piped or "$(" in head or "`" in head or (before and before[0].rsplit("/", 1)[-1] in _SHELL_CONSUMERS):
                shell_bodies.append(body)
                if expands:  # backtick/$( ) fragments don't tokenize as commands inside the body text
                    shell_bodies.extend(x or y for x, y in _SUBSTITUTION_RE.findall(body))
    return "\n".join(kept), shell_bodies


_FIND_GLOBAL_FLAGS = {"-H", "-L", "-P"}


def _find_start_paths(args: list[str]) -> list[str]:
    """Start paths of `find`: operands after global options (-H/-L/-P, -O<n>, -D <opts>) and before the
    first expression token."""
    paths: list[str] = []
    skip_next = False
    for idx, arg in enumerate(args):
        if skip_next:
            skip_next = False
            continue
        if not paths and (arg in _FIND_GLOBAL_FLAGS or re.fullmatch(r"-O\d*", arg)):
            continue
        if not paths and arg == "-D":
            skip_next = True
            continue
        if arg.startswith(("-", "(", "!")):
            break
        paths.append(arg)
    return paths


_MAX_DEPTH = 8


def dangerous_reason(command, cwd=None, _depth: int = 0) -> str | None:
    """Return a warning reason if the command is destructive, else None. `cwd` (the tool call's working
    directory) lets recursive cleanup strictly inside the workspace pass; temp dirs always do."""
    if isinstance(command, (list, tuple)):
        command = " ".join(str(part) for part in command)
    if not isinstance(command, str) or not command.strip():
        return None
    if _depth > _MAX_DEPTH:
        return "A command nested too deeply to inspect."
    command, shell_bodies = _split_heredocs(command)
    for body in shell_bodies:
        inner = dangerous_reason(body, cwd, _depth + 1)
        if inner:
            return inner
    compact = re.sub(r"\s+", " ", command.strip())
    nospace = compact.replace(" ", "")

    if ":(){" in nospace and ":|:" in nospace:
        return "Fork bomb."

    # Redirects to a raw device or a protected system file (reliable on raw text).
    for redirect in re.finditer(r"(?:>\||>>?)\s*(\S+)", compact):
        target = redirect.group(1)
        if DEVICE_RE.search(target):
            return "Writing directly to a raw block device."
        if PROTECTED_WRITE_RE.search(target):
            return "Overwriting a protected system file."

    try:
        tokens = _tokens(command)
    except ValueError:
        return _raw_fallback(compact, cwd)
    # Each line is its own command list. If a quoted value spans lines, the lines cannot be split
    # safely, so every word is inspected as a possible command (the conservative pre-1.6 behavior).
    try:
        segments = [seg for line in command.replace("\\\n", " ").split("\n") for seg in _split_segments(_tokens(line))]
        positions = _command_positions
    except ValueError:
        segments = _split_segments(tokens)
        positions = lambda segment: range(len(segment))  # noqa: E731
    for seg_index, segment in enumerate(segments):
        # Recurse into interpreter / eval payloads.
        inline = _interp_inline_command(segment)
        if inline:
            inner = dangerous_reason(inline, cwd, _depth + 1)
            if inner:
                return inner
        for i, token in enumerate(segment):
            if token.rsplit("/", 1)[-1] == "eval" and segment[i + 1:]:
                inner = dangerous_reason(" ".join(segment[i + 1:]), cwd, _depth + 1)
                if inner:
                    return inner

        fed_by_pipe = seg_index > 0
        for idx in positions(segment):
            token = segment[idx]
            base = token.rsplit("/", 1)[-1]
            args = segment[idx + 1:]

            if base == "rm" and _rm_is_destructive(args, stdin_fed=fed_by_pipe or "xargs" in segment[:idx], cwd=cwd):
                return "Recursive force deletion of an absolute, home, or root path."
            if base == "xargs":
                # xargs rm -rf <stdin> — targets come from the pipe, treat as unsafe.
                rest = segment[idx + 1:]
                if rest and rest[0].rsplit("/", 1)[-1] == "rm" and _rm_is_destructive(rest[1:], stdin_fed=True):
                    return "Xargs rm -rf fed from a pipe."
            if base.startswith("mkfs") or base in ("wipefs", "blkdiscard", "shred"):
                if base != "shred" or any(DEVICE_RE.search(a) for a in args):
                    return f"Destructive disk operation ({base})."
            if base == "dd" and any(a.startswith("of=") and DEVICE_RE.search(a) for a in args):
                return "Dd writing to a device."
            if base == "tee" and any(DEVICE_RE.search(a) for a in args):
                return "Tee to a raw block device."
            deletes = "-delete" in args or any(
                a in ("-exec", "-execdir") and k + 1 < len(args) and args[k + 1].rsplit("/", 1)[-1] == "rm"
                for k, a in enumerate(args))
            if base == "find" and deletes and any(
                t in DANGEROUS_RM_TARGETS - {".", "./"} or (_is_abs_or_home(t) and not _is_scoped_cleanup(t, cwd))
                for t in _find_start_paths(args)
            ):
                return "Find -delete over an absolute/home/root path."
            if base in ("chmod",) and ("-R" in args or "--recursive" in args) and any(
                a.endswith("777") or a == "000" for a in args
            ):
                return "Broad unsafe recursive permission change (chmod -R 777)."
            if base in ("chown", "chgrp") and ("-R" in args or "--recursive" in args) and any(
                t in DANGEROUS_RM_TARGETS or (_is_abs_or_home(t) and len(t.rstrip("/").split("/")) <= 2)
                for t in args if not t.startswith("-")
            ):
                return f"Recursive ownership change of a system root ({base} -R)."
            if base == "git":
                reason = _git_is_destructive(args)
                if reason:
                    return reason
            operands = [a for a in args if not a.startswith("-")]  # global options may precede the subcommand
            if base == "terraform" and ("destroy" in operands or any(a in ("-destroy", "--destroy") for a in args)):
                return "Terraform destroy without explicit human approval."
            if base == "kubectl" and "delete" in operands:
                return "Kubectl delete without explicit human approval."
            if base in ("psql", "mysql", "sqlite3", "mongosh") and any(_SQL_DESTRUCTIVE.search(a) for a in args):
                return f"Destructive SQL (DROP/TRUNCATE) via {base}."

    return None


def _raw_fallback(compact: str, cwd=None) -> str | None:
    """Unparseable command (unbalanced quotes): best-effort word split per segment for rm, regexes for the rest."""
    for piece in re.split(r"&&|\|\||[;&|]", compact):
        words = [w.strip("\"'") for w in piece.split()]
        for idx, word in enumerate(words):
            if word.rsplit("/", 1)[-1] == "rm" and _rm_is_destructive(words[idx + 1:], cwd=cwd):
                return "Recursive force deletion of a dangerous path."
    patterns = [
        (r"\bmkfs|\bwipefs|\bblkdiscard", "Destructive disk operation."),
        (r"\bdd\b.*\bof=/dev/", "Dd writing to a device."),
        (r"\bgit\b.*\breset\s+--hard\b", "Destructive git reset --hard."),
        (r"\bgit\b.*\bclean\s+-[a-zA-Z]*f[a-zA-Z]*d", "Destructive git clean."),
        (r"\bgit\b.*\bpush\b.*(--force\b|\s-[a-zA-Z]*f\b)", "Git push --force."),
        (r"\bchmod\s+-R\s+777\b", "Broad unsafe permission change."),
        (r"(?:>>?|>\|)\s*/dev/(r?disk|sd|nvme|hd|vd|mmcblk|loop)", "Writing to a raw block device."),
    ]
    for pattern, reason in patterns:
        if re.search(pattern, compact, re.IGNORECASE):
            return reason
    return None


_ASK_PREFIXES = ("Destructive git", "Git push", "Discarding", "Dropping stashed",
                 "Force-deleting", "Terraform", "Kubectl", "Destructive SQL")


def check(command, cwd=None):
    """(reason, severity) for a destructive command, else (None, None). Never raises."""
    try:
        reason = dangerous_reason(command, cwd)
    except Exception:
        return None, None  # a guard bug must never break the tool call
    if not reason:
        return None, None
    return reason, ("ask" if reason.startswith(_ASK_PREFIXES) else "deny")
