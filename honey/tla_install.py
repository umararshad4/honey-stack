"""Stage locked checker packages. The standard installer provisions TLA-ts."""
from __future__ import annotations

import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import uuid

from honey import local

SOURCE = Path(__file__).with_name('tla')
MARKER = '.honey-install'


def _ready(directory, version):
    package = directory / 'node_modules' / 'tla'
    try:
        info = local.read_object(package / 'package.json', 128 * 1024, no_links=True)
    except (OSError, ValueError):
        return False
    return (info.get('name') == 'tla' and info.get('version') == version
            and (package / 'dist' / 'cli.js').is_file())


def plan(home):
    target = Path(home).absolute() / 'cache' / 'tla'
    version = json.loads((SOURCE / 'package.json').read_text(encoding='utf-8'))['dependencies']['tla']
    if _ready(target, version):
        return None
    return dict(kind='tla', path=str(target), version=version,
                summary=f'install TLA-ts (tla@{version}) for find-bugs with npm ci into {target} (optional)')


def npm_ci(source, stage, npm, env=None):
    """Only call on a private staging directory, never a user project."""
    for filename in ('package.json', 'package-lock.json'):
        shutil.copyfile(source / filename, stage / filename)
    result = subprocess.run(
        [npm, 'ci', '--global=false', '--ignore-scripts', '--no-audit', '--no-fund', '--fetch-retries=1'],
        cwd=stage, env=env, stdin=subprocess.DEVNULL, capture_output=True, timeout=90)
    if result.returncode:
        raise RuntimeError('npm ci failed')


def apply(step):
    node = shutil.which('node')
    npm = shutil.which('npm.cmd' if os.name == 'nt' else 'npm')
    if not node or not npm:
        raise RuntimeError('Node.js and npm are required')
    target = Path(step['path'])
    target.parent.mkdir(parents=True, exist_ok=True)
    if local.linked(target.parent.lstat()) or (os.path.lexists(target) and
            (local.linked(target.lstat()) or not target.is_dir())):
        raise RuntimeError('unsafe checker cache location')
    # npm ci clears node_modules. Run it only in a new, private staging directory.
    with tempfile.TemporaryDirectory(dir=target.parent, prefix='.tla-') as tmp:
        stage = Path(tmp) / 'checker'
        stage.mkdir()
        npm_ci(SOURCE, stage, npm)
        if not _ready(stage, step['version']):
            raise RuntimeError('npm ci returned an incomplete package')
        # TLC help exits 1 on tla 0.0.24. Verify the banner as well as the exit status.
        probe = subprocess.run([node, 'node_modules/tla/dist/cli.js', '-help'], cwd=stage,
                               stdin=subprocess.DEVNULL, capture_output=True, timeout=15)
        if probe.returncode not in (0, 1) or b'TLC' not in probe.stdout:
            raise RuntimeError('checker failed to start with this Node.js version')
        token = uuid.uuid4().hex
        (stage / MARKER).write_text(token, encoding='ascii')
        backup = target.with_name('tla-before-' + token)
        if target.exists():
            target.rename(backup)
        try:
            stage.rename(target)
        except OSError:
            if backup.exists() and not target.exists():
                backup.rename(target)
            raise
    return dict(step, token=token)


def undo(record):
    target = Path(record['path'])
    token = record['token']
    backup = target.with_name('tla-before-' + token)
    if os.path.lexists(target):
        marker = target / MARKER
        if local.linked(target.lstat()) or not marker.is_file() or marker.read_text(encoding='ascii') != token:
            return f'preserved replaced TLA-ts cache at {target}'
        # Preserve any local changes, like the rest of Honey's reversible installer.
        target.rename(target.with_name('tla-removed-' + token))
    if backup.exists():
        backup.rename(target)
    return f'undid TLA-ts setup at {target}'
