"""Route React QA and provision a separate, pinned consumer outside the application."""
from __future__ import annotations

import os
import re

from honey import paths
from honey.rsi import observe

PACKAGE = '@0no-co/react-tla'
CLI = 'node_modules/@0no-co/react-tla/src/cli/react-tla.mjs'
SKILLS = {'qa', 'find-bugs', 'honey:qa', 'honey:find-bugs'}
_REQUEST = re.compile(
    r"(?:^|[.!?,;\n]\s*|\b(?:please|then|and|can you|could you|would you|let[’']s|(?:want|need) you to)\s+)"
    r'(?:(?:also|please|now|just|quickly|fully)\s+)*(?:'
    r'(?:(?:use |run )?[/$](?:honey:)?(?:qa|find-bugs)|qa|test|retest|smoke[- ]test|regression[- ]test)\b'
    r'(?![-.]\w|\s+(?:plan|results?|coverage|files?|strategy|suite|cases?)\b)'
    r'|(?:run|do|perform|execute|start|use)\s+(?:(?:the|a|our|all|full|unit|integration|e2e|smoke|regression|'
    r'browser|frontend|react|end[- ]to[- ]end|project|automated|existing|relevant)\s+)*(?:qa|tests?|testing|vitest|jest|playwright)\b'
    r'|(?:run\s+)?(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?test\b)', re.I)
_SKIP = re.compile(r"\b(?:offline|no network|no downloads?|no installs?|without installing|without downloading|"
                   r"(?:do not|don['’]?t|never|skip|avoid|no)\b[^.\n]{0,50}\b(?:install\w*|download\w*|test\w*|qa|react-tla)|"
                   r"without (?:any )?(?:network|downloads?|installs?)|"
                   r"(?:only|just) run (?:npm|pnpm|yarn|bun|jest|vitest|playwright)|"
                   r"(?:npm test|pnpm test|yarn test|bun test|jest|vitest|playwright) only)\b", re.I)


def _declares_react(directory):
    from honey import local
    try:
        manifest = local.read_object(os.path.join(directory, 'package.json'), 512 * 1024, no_links=True)
    except (ValueError, OSError):
        return False
    for key in ('dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies'):
        deps = manifest.get(key)
        if isinstance(deps, dict) and any(isinstance(deps.get(name), str) and deps[name].strip()
                                          for name in ('react', 'react-dom', 'react-native')):
            return True
    return False


def detected(root):
    """Bound monorepo discovery. Never expand globs or read scripts from package metadata."""
    from itertools import islice
    from honey import local
    if _declares_react(root):
        return True
    for name in ('apps', 'packages', 'frontend', 'web', 'client'):
        directory = os.path.join(root, name)
        try:
            if local.linked(os.lstat(directory)) or not os.path.isdir(directory):
                continue
            if name not in ('apps', 'packages'):
                if _declares_react(directory):
                    return True
                continue
            with os.scandir(directory) as entries:
                for entry in islice(entries, 32):
                    if (not entry.name.startswith('.') and entry.name != 'node_modules'
                            and entry.is_dir(follow_symlinks=False) and not local.linked(entry.stat(follow_symlinks=False))
                            and _declares_react(entry.path)):
                        return True
        except OSError:
            continue
    return False


def guide(ctx, prompt=None):
    """Run only for test requests or a known skill invocation, once per turn."""
    from honey import find_bugs
    turn = ctx.state.get('turn', 0)
    if prompt is not None:
        if _SKIP.search(prompt):
            ctx.state['react_skip'] = turn
            return ''
        if not _REQUEST.search(prompt.strip()):
            return ''
    cwd = ctx.payload.get('cwd')
    if (ctx.sub or not ctx.sid or ctx.state.get('off') or not isinstance(cwd, str) or not os.path.isabs(cwd)
            or turn in (ctx.state.get('react_skip'), ctx.state.get('react_guided'))
            or not find_bugs.enabled(react=True) or not detected(cwd)):
        return ''
    ctx.state['react_guided'] = turn
    ctx.dirty = True
    skill = '$find-bugs' if ctx.agent == 'codex' else 'honey:find-bugs'
    try:
        if not ready():
            observe.spawn(['_react-tla', os.path.realpath(cwd)])
    except OSError:
        pass  # The foreground command can still provision the checker.
    return (f'React test request. Use {skill} and its React guide alongside the requested tests. '
            'Run `honey react-tla` from the target workspace to join setup, then check the relevant behavior. '
            'Keep application evidence separate from bundled fixtures. Continue ordinary tests if unavailable.')


def _cache():
    from honey.hashing import sha256
    with open(os.path.join(paths.REPO, 'honey', 'react-tla', 'package-lock.json'), 'rb') as stream:
        key = sha256(stream.read()).hexdigest()[:16]
    return paths.path('cache', 'react-tla-' + key)


def ready():
    cache = _cache()
    cli = os.path.join(cache, CLI)
    expected = os.path.join(os.path.realpath(paths.home()), 'cache', os.path.basename(cache), CLI)
    return (os.path.isfile(cli) and os.path.isfile(os.path.join(cache, '.ready'))
            and os.path.realpath(cli) == os.path.normpath(expected))


def _tools(root):
    """Resolve executables outside the checkout and drop Node preloads and tool overrides."""
    import shutil

    def external(path):
        if not path or not os.path.isabs(path):
            return False
        resolved = os.path.realpath(path)
        if 'node_modules' in path.split(os.sep):
            return False
        try:
            return os.path.commonpath([root, resolved]) != root
        except ValueError:  # different Windows drives
            return True

    safe = [directory for directory in os.environ.get('PATH', '').split(os.pathsep) if external(directory)]
    env = {k: v for k, v in os.environ.items() if k.upper() not in
           {'NODE_OPTIONS', 'NODE_PATH', 'TLA_CHECKER', 'REACT_TLA_REVISION', 'NPM_CONFIG_PREFIX', 'NODE_ENV'}}
    env['PATH'] = os.pathsep.join(safe)
    node = shutil.which('node', path=env['PATH'])
    npm = shutil.which('npm.cmd' if os.name == 'nt' else 'npm', path=env['PATH'])
    if not external(node):
        raise RuntimeError('Node.js 22+ is required')
    return node, npm if external(npm) else None, env


def ensure(root, offline=False):
    from pathlib import Path
    import subprocess
    import tempfile
    from honey import local, tla_install
    from honey.rsi import store

    node, npm, env = _tools(root)
    cache = Path(_cache()).absolute()
    source = Path(paths.REPO, 'honey', 'react-tla')
    version = subprocess.run([node, '--version'], cwd=source, env=env, timeout=10, capture_output=True)
    major = re.match(rb'v(\d+)\.', version.stdout)
    if version.returncode or not major or int(major[1]) < 22:
        raise RuntimeError('Node.js 22+ is required')
    if ready():
        return cache, node, env
    if offline or not npm:
        raise RuntimeError('checker unavailable offline or npm missing')
    with store.session_lock(paths.path('state', 'react-tla')):
        if ready():
            return cache, node, env
        cache.parent.mkdir(parents=True, exist_ok=True)
        if local.linked(cache.parent.lstat()) or os.path.lexists(cache):
            raise RuntimeError('unsafe or incomplete React checker cache')
        with tempfile.TemporaryDirectory(dir=cache.parent, prefix='.react-tla-') as tmp:
            stage = Path(tmp, 'consumer')
            stage.mkdir()
            tla_install.npm_ci(source, stage, npm, env)
            probe = subprocess.run([node, CLI, '--help'], cwd=stage, env=env, capture_output=True, timeout=15)
            if probe.returncode or b'react-tla check' not in probe.stdout:
                raise RuntimeError('react-tla failed its CLI check')
            (stage / '.ready').touch()
            stage.rename(cache)
    return cache, node, env


def main(argv, background=False):
    import argparse
    import json
    import subprocess
    import sys
    from honey import find_bugs

    parser = argparse.ArgumentParser(prog='honey react-tla', description='Prepare the isolated React checker for a React project.')
    parser.add_argument('--cwd', default=os.getcwd())
    parser.add_argument('--offline', action='store_true', help='use the existing cache only')
    parser.add_argument('command', nargs=argparse.REMAINDER, help='pass a command after -- to react-tla')
    args = parser.parse_args(argv)
    root = os.path.realpath(args.cwd)
    try:
        if not find_bugs.enabled(react=True) or os.environ.get('HONEY_DISABLE') == '1':
            raise RuntimeError('React checks are disabled')
        if not detected(root):
            raise RuntimeError('no React dependency detected here. Use --cwd with the app package')
        cache, node, env = ensure(root, args.offline)
        if background:
            return 0
        if args.command:
            command = args.command[1:] if args.command[0] == '--' else args.command
            return subprocess.run([node, CLI, *command], env=env, cwd=cache).returncode
        package = cache / 'node_modules' / PACKAGE
        print(json.dumps(dict(consumer=str(cache), guide=str(package / 'skills/react-tla/SKILL.md'),
                              version=json.loads((package / 'package.json').read_text(encoding='utf-8'))['version'],
                              revision=(package / 'react-tla.sha').read_text().strip(),
                              react_pin=(package / 'react.sha').read_text().strip())))
        return 0
    except (OSError, RuntimeError, ValueError, subprocess.TimeoutExpired) as exc:
        if not background:
            print(f'react-tla unavailable: {exc}', file=sys.stderr)
        return 1
