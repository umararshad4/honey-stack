# Upstream source

Source: https://github.com/emilkowalski/skills (https://aiforui.dev/skills)
Commit: `64eb3deb9a5fbfa041faf783e0bc3fd635872e9c`
Checked: 2026-11-24
License: MIT (`LICENSE` retained verbatim)

All 20 skill directories plus `ui-cheatsheet.md` and `performance-cheatsheet.md` are vendored verbatim from upstream. Entry files are named `GUIDE.md` (and internal `SKILL.md` cross-references updated to `GUIDE.md`) so host plugin loaders do not register duplicate top-level Honey skills or collide with Honey's own `prototype` skill. All rules, recipes, checklists, catalogs, and standards are otherwise unchanged.
