#!/usr/bin/env node
// check-cursor-craft.mjs — find the custom cursors that feel cheap or break the page: cursors moved
// with top/left (a layout per mouse move), cursors that trail the pointer on a lerp or a CSS
// transition, drawn cursors with no pointer: fine / hover check (so a phone gets a dot stuck in the
// corner), cursor: none with no fallback (a failed script or a touch screen leaves no cursor at
// all), cursor layers that swallow clicks (no pointer-events: none), layout reads inside mousemove,
// cursor: url() with no keyword fallback or hotspot, grab without grabbing, and trails or magnets
// with no reduced-motion path.
//
// Zero dependencies. Heuristic, not a parser: treat the output as a first pass that a human
// (or Claude) confirms in context.
//
//   node check-cursor-craft.mjs [dirs…] [--only rule,rule] [--json] [--check] [--all]
//
// --only    run some rules: position, pointer-media, cursor-none, follow-lag, hit-through,
//           layout-read, cursor-url, grab, reduced-motion
// --json    machine-readable output
// --check   exit 1 when there are ✗ findings (for CI / pre-commit)
// --all     list every ? finding instead of folding them per file

import fs from 'node:fs';
import path from 'node:path';

// ---------- args ----------
const argv = process.argv.slice(2);
const opt = { dirs: [], only: null, json: false, check: false, all: false };
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a === '--only') opt.only = new Set(argv[++i].split(',').map(s => s.trim()));
  else if (a === '--json') opt.json = true;
  else if (a === '--check') opt.check = true;
  else if (a === '--all') opt.all = true;
  else opt.dirs.push(a);
}
if (!opt.dirs.length) opt.dirs.push('.');
const RULES = ['position', 'pointer-media', 'cursor-none', 'follow-lag', 'hit-through', 'layout-read', 'cursor-url', 'grab', 'reduced-motion'];
const on = r => !opt.only || opt.only.has(r);

// ---------- file walk ----------
const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'build', '.next', 'out', 'coverage', 'vendor', '.svelte-kit',
  '.nuxt', '.turbo', '.cache', '.output', '.vercel', '__snapshots__', '__tests__', '__mocks__', 'storybook-static', 'fixtures']);
const CODE = new Set(['.html', '.htm', '.jsx', '.tsx', '.js', '.ts', '.mjs', '.cjs', '.vue', '.svelte', '.astro']);
const STYLE = new Set(['.css', '.scss', '.less', '.pcss']);
const files = [], pkgDirs = new Map();
function walk(p, top) {
  let st; try { st = fs.statSync(p); } catch { return; }
  if (st.isDirectory()) {
    const b = path.basename(p);
    if (!top && (SKIP_DIRS.has(b) || b.startsWith('.'))) return;
    for (const f of fs.readdirSync(p)) walk(path.join(p, f));
    return;
  }
  const ext = path.extname(p).toLowerCase(), base = path.basename(p);
  if (base === 'package.json') { try { pkgDirs.set(path.dirname(p), JSON.parse(fs.readFileSync(p, 'utf8'))); } catch {} return; }
  if (!CODE.has(ext) && !STYLE.has(ext)) return;
  if (/\.min\.|\.d\.ts$|\.test\.|\.spec\.|\.stories\.|^cursor-craft\.(js|css)$|^check-cursor-craft\.mjs$/.test(base)) return;
  const src = fs.readFileSync(p, 'utf8');
  if (src.length > 600_000 || src.split('\n', 5).some(l => l.length > 3000)) return;   // bundles, minified
  files.push({ file: p, ext, src, style: STYLE.has(ext) });
}
opt.dirs.forEach(d => walk(d, true));
if (!pkgDirs.size) opt.dirs.forEach(d => pkgDirs.set(path.resolve(d), {}));
/* facts are per package (the nearest package.json above the file), so one guarded cursor in a monorepo
   doesn't excuse another app's */
const pkgOf = f => { let d = path.dirname(path.resolve(f.file)); for (;;) { if (pkgDirs.has(d) || [...pkgDirs.keys()].some(k => path.resolve(k) === d)) return d; const up = path.dirname(d); if (up === d) return '.'; d = up; } };
files.forEach(f => f.pkg = pkgOf(f));

// ---------- helpers ----------
function lines(f) { if (!f.nl) { f.nl = [0]; for (let i = 0; i < f.src.length; i++) if (f.src.charCodeAt(i) === 10) f.nl.push(i + 1); } return f.nl; }
function lineAt(f, i) { const nl = lines(f); let lo = 0, hi = nl.length - 1; while (lo < hi) { const m = (lo + hi + 1) >> 1; nl[m] <= i ? lo = m : hi = m - 1; } return lo + 1; }
const clip = s => { s = s.replace(/\s+/g, ' ').trim(); return s.length > 72 ? s.slice(0, 69) + '…' : s; };
/* text between the bracket at i and its partner, skipping strings, templates and comments */
function balanced(src, i) {
  const open = src[i], close = { '(': ')', '{': '}', '[': ']' }[open];
  let depth = 0;
  for (let k = i; k < src.length; k++) {
    const c = src[k];
    if (c === '"' || c === "'" || c === '`') { for (k++; k < src.length && src[k] !== c; k++) if (src[k] === '\\') k++; continue; }
    if (c === '/' && src[k + 1] === '/') { k = src.indexOf('\n', k); if (k < 0) break; continue; }
    if (c === '/' && src[k + 1] === '*') { k = src.indexOf('*/', k + 2); if (k < 0) break; k++; continue; }
    if (c === open) depth++;
    else if (c === close && --depth === 0) return src.slice(i + 1, k);
  }
  return src.slice(i + 1);
}
const decl = (body, prop) => { const m = body.match(new RegExp(`(?:^|[;{\\s])${prop}\\s*:\\s*([^;]+)`)); return m ? m[1].trim().replace(/\s*!important$/, '') : null; };

/* CSS → flat rules { sels, body, at, media } with nesting resolved, for .css, .scss, .less, <style>
   blocks and styled-components / css`` templates */
function splitSel(s) { const out = []; let d = 0, cur = ''; for (const c of s) { if (c === '(' || c === '[') d++; if (c === ')' || c === ']') d--; if (c === ',' && !d) { out.push(cur.trim()); cur = ''; } else cur += c; } if (cur.trim()) out.push(cur.trim()); return out; }
function parseCss(text, offset, scss) {
  let t = text.replace(/\/\*[\s\S]*?\*\//g, m => m.replace(/[^\n]/g, ' '));
  if (scss) t = t.replace(/(^|[^:"'\\])\/\/[^\n]*/g, (m, p) => p + ' '.repeat(m.length - p.length));
  t = t.replace(/#\{[^}]*\}/g, m => 'x'.repeat(m.length));
  const out = [], stack = []; let buf = '', at = 0;
  for (let i = 0; i < t.length; i++) {
    const c = t[i];
    if (c === '"' || c === "'") { const j = t.indexOf(c, i + 1); if (j < 0) break; if (!buf.trim()) at = i; buf += t.slice(i, j + 1); i = j; continue; }
    if (c === '(' && /url\s*$/.test(buf)) { const j = t.indexOf(')', i); if (j < 0) break; buf += t.slice(i, j + 1); i = j; continue; }   // data: URIs carry ; and {
    if (c === '{') { const pre = buf.trim(); stack.push({ pre, at: offset + at, body: '', rule: !pre.startsWith('@') && !stack.some(f => /^@(-\w+-)?keyframes|^@font-face/.test(f.pre)) }); buf = ''; continue; }
    if (c === ';') { if (stack.length) stack.at(-1).body += buf + ';'; buf = ''; continue; }
    if (c === '}') {
      const f = stack.pop(); if (!f) { buf = ''; continue; }
      f.body += buf; buf = '';
      if (f.rule && f.pre) {
        let sels = [''];
        for (const g of [...stack.filter(s => s.rule), f]) {
          const next = [];
          for (const p of sels) for (const s of splitSel(g.pre)) next.push(!p ? s.replace(/&/g, '') : s.includes('&') ? s.replace(/&/g, p) : `${p} ${s}`);
          sels = next.slice(0, 60);
        }
        out.push({ sels, sel: sels.join(', '), body: f.body, at: f.at, media: stack.filter(s => /^@(media|supports|container)/.test(s.pre)).map(s => s.pre).join(' ') });
      }
      continue;
    }
    if (!buf.trim() && /\S/.test(c)) at = i;
    buf += c;
  }
  return out;
}
function cssOf(f) {
  if (f.css) return f.css;
  const scss = /\.(scss|less)$/.test(f.ext);
  if (f.style) return f.css = parseCss(f.src, 0, scss);
  const out = [];
  for (const m of f.src.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/gi)) out.push(...parseCss(m[1], m.index + m[0].indexOf(m[1]), /lang=["'](scss|less)/.test(m[0])));
  for (const m of f.src.matchAll(/\b(?:styled(?:\.\w+|\([^)]*\))(?:\.attrs\([^`]*?\))?|css|createGlobalStyle|injectGlobal)\s*`/g)) {
    const s = m.index + m[0].length, e = f.src.indexOf('`', s); if (e < 0) continue;
    const body = f.src.slice(s, e).replace(/\$\{[^}]*\}/g, x => '0'.repeat(x.length));
    out.push(...parseCss('._{' + body + '}', s - 3, true).map(r => ({ ...r, sels: r.sels.map(x => x.replace(/^\._/, '&')), sel: r.sel.replace(/(^|, )\._/g, '$1&') })));
  }
  return f.css = out;
}
const allCss = files.flatMap(f => cssOf(f).map(r => ({ ...r, f })));
const code = files.filter(f => !f.style);

// ---------- project facts ----------
/* what a drawn cursor looks like: an element named for it (cursor, follower, pointer dot, blob, ring),
   or a library that draws one */
const CURSORISH = /(?:^|[^\w-])(?:#|\.)?(?:[\w-]*[-_])?(?:cursor|follower|mouse[-_]?(?:follower|dot|ball|circle|blob)|pointer[-_](?:dot|ring|circle|follower)|cursor[-_]?(?:dot|ring|outline|inner|outer|follower|ball|circle|blob))(?:[-_][\w-]*)?(?![\w-])/i;
const CURSOR_SEL = s => { const c = s.split(/\s*[\s>+~]\s*/).pop() || ''; return /[.#]/.test(c) && CURSORISH.test(c) && !/cursor[-_]?(pointer|default|text|wait|help|move|grab|not[-_]?allowed|auto|none|zoom)/i.test(c); };
const CURSOR_WORD = /\b(?:custom[-_]?cursor|cursor[-_]?(?:dot|ring|outline|inner|outer|follower|ball|circle|blob|el|ref|wrapper|layer)|cursor(?:Ref|El|Dot|Ring|Node|X|Y|Pos)|mouse[-_]?follower|follower(?:Ref|El)?|pointer[-_](?:dot|ring|follower))\b/i;
const CURSOR_LIBS = /^(mouse-follower|react-animated-cursor|kursor|cursor-effects|react-custom-cursor|@cursorify\/react|magic-cursor|blobity|cuberto-mouse-follower|ipad-cursor|react-cursor-position|motion-cursor)$/;
const MOVE = /addEventListener\(\s*['"`](?:mousemove|pointermove|pointerrawupdate)['"`]|\bon(?:Mouse|Pointer)Move\s*[=:]|\bonmousemove\s*=|\bonpointermove\s*=|useMousePosition|useMouse\b|mousemove\b|pointermove\b/;
const GUARD = /\(\s*(?:any-)?pointer\s*:\s*fine\s*\)|\(\s*(?:any-)?hover\s*:\s*hover\s*\)|\(\s*(?:any-)?pointer\s*:\s*coarse\s*\)|\(\s*hover\s*:\s*none\s*\)|pointerType\s*[!=]==?\s*['"`](?:mouse|touch|pen)|\bpointer-fine:|\bpointer-coarse:|\bhover-hover:|matchMedia\(\s*['"`]\(\s*(?:any-)?(?:pointer|hover)|ontouchstart|maxTouchPoints|isTouchDevice|isMobile\b|useMediaQuery\(\s*['"`]\(\s*(?:pointer|hover)/;
const REDUCED = /prefers-reduced-motion|useReducedMotion|motion-reduce:|motion-safe:|reducedMotion/;
const facts = new Map();
const fact = pkg => facts.get(pkg) ?? facts.set(pkg, { guard: false, reduced: false, grabbing: false, libs: [] }).get(pkg);
for (const f of files) {
  const F = fact(f.pkg);
  if (GUARD.test(f.src)) F.guard = true;
  if (REDUCED.test(f.src)) F.reduced = true;
  if (/grabbing/.test(f.src)) F.grabbing = true;
}
for (const [dir, p] of pkgDirs) { const deps = Object.keys({ ...p.dependencies, ...p.devDependencies }); const libs = deps.filter(d => CURSOR_LIBS.test(d)); if (libs.length) fact(dir).libs.push(...libs); }

/* a file draws a cursor when it styles a cursor-named element as fixed/absolute, or moves one from
   a mousemove handler */
const drawn = new Map();   // file → index of the first sign
const drawnSnip = new Map();
for (const r of allCss) if (r.sels.some(CURSOR_SEL) && /(^|;)\s*position\s*:\s*(fixed|absolute)/.test(r.body) && !drawn.has(r.f)) { drawn.set(r.f, r.at); drawnSnip.set(r.f, `${r.sel} { position: ${decl(r.body, 'position')} }`); }
for (const f of code) {
  if (drawn.has(f) || !MOVE.test(f.src)) continue;
  const m = f.src.match(/(?:querySelector(?:All)?|getElementById|getElementsByClassName|useRef|className|class|id)\s*[=(:]\s*\{?\s*['"`][^'"`]*\b(?:[\w-]*[-_])?(?:cursor|follower)(?:[-_][\w-]*)?\b(?<!cursor-(?:pointer|default|text|wait|help|move|grab|auto|none|not-allowed))[^'"`]*['"`]|\b(?:cursor|follower|cursorDot|cursorRing|dotRef|cursorRef|followerRef)(?:El|Ref|Node|Dot|Ring)?\b\.(?:current\.)?style\b/i);
  if (m) drawn.set(f, m.index);
}
for (const f of code) if (!drawn.has(f) && (/(^|[-_.])(?:custom-?)?cursor|follower/i.test(path.basename(f.file)) || /\.style\.cursor\s*=\s*['"`]none|cursor\s*:\s*['"`]none/.test(f.src)) && !/^cursor-craft|check-cursor/.test(path.basename(f.file)) && MOVE.test(f.src)) {
  const m = f.src.search(MOVE); drawn.set(f, Math.max(0, m));
}
const LIB_USE = /from\s+['"](mouse-follower|react-animated-cursor|kursor|cursor-effects|react-custom-cursor|@cursorify\/react|magic-cursor|blobity|ipad-cursor)['"]|new\s+MouseFollower\b|<AnimatedCursor\b|<SmoothCursor\b|<Cursor\b[^>]*\/>/;
for (const f of code) if (!drawn.has(f)) { const m = f.src.match(LIB_USE); if (m) drawn.set(f, m.index); }

// ---------- findings ----------
const found = [];
const add = (rule, f, idx, sure, snippet, msg) => { const line = idx < 0 ? 0 : lineAt(f, idx); if (!found.some(x => x.rule === rule && x.file === f.file && x.line === line)) found.push({ rule, file: f.file, line, sure, snippet: clip(snippet), msg }); };
/* the bodies of mousemove / pointermove handlers: inline arrows and functions, and named handlers */
function handlers(f) {
  if (f.h) return f.h;
  const out = [], src = f.src, names = new Set();
  for (const m of src.matchAll(/addEventListener\(\s*['"`](mousemove|pointermove|pointerrawupdate)['"`]\s*,\s*/g)) {
    const s = m.index + m[0].length, rest = src.slice(s, s + 200);
    const name = rest.match(/^(?:[A-Za-z_$][\w$]*\.)*([A-Za-z_$][\w$]*)\s*[,)]/)?.[1];
    if (name) { names.add(name); continue; }
    const b = src.indexOf('{', s); if (b < 0 || b - s > 120) { out.push({ at: m.index, body: rest.split(/[,)]\s*(?:\{|$)/)[0] }); continue; }
    out.push({ at: m.index, body: balanced(src, b) });
  }
  for (const m of src.matchAll(/\bon(?:Mouse|Pointer)Move\s*=\s*\{\s*/g)) {
    const s = m.index + m[0].length, name = src.slice(s, s + 80).match(/^(?:this\.)?([A-Za-z_$][\w$]*)\s*\}/)?.[1];
    if (name) { names.add(name); continue; }
    const b = src.indexOf('{', s); if (b > 0 && b - s < 120) out.push({ at: m.index, body: balanced(src, b) });
  }
  for (const n of names) {
    const d = src.match(new RegExp(`(?:function\\s+${n}\\s*\\(|(?:(?:const|let|var)\\s+|\\.)${n}\\s*=\\s*(?:useCallback\\()?\\s*(?:async\\s*)?(?:function\\s*)?(?:\\([^)]*\\)|[\\w$]+)\\s*(?:=>)?\\s*|${n}\\s*\\([^)]*\\)\\s*)\\{?`));
    if (!d) continue;
    if (!d[0].endsWith('{')) { out.push({ at: d.index, body: src.slice(d.index + d[0].length, src.indexOf('\n', d.index + d[0].length)), named: n }); continue; }   // an expression body
    const b = d.index + d[0].length - 1;
    out.push({ at: d.index, body: balanced(src, b), named: n });
  }
  return f.h = out;
}
const COORD = /\b(?:client|page|screen|offset|movement)[XY]\b|\bmouse[XY]?\b|\bpointer[XY]?\b|\b(?:pos|position|coords|point|target|cur|current|smooth|follow)[XY]?\b|\b[xy]\b/;

// 1. position: a cursor moved with top/left (or a layout-bound CSS variable): layout on every move
if (on('position')) {
  for (const f of code) {
    if (!MOVE.test(f.src)) continue;
    const cursorFile = drawn.has(f) || CURSOR_WORD.test(f.src);
    for (const h of handlers(f)) {
      for (const m of h.body.matchAll(/\.style\.(left|top)\s*=\s*([^;\n]+)|\.style\.setProperty\(\s*['"`](left|top)['"`]\s*,\s*([^)\n]+)|\.css\(\s*\{[^}]*\b(left|top)\s*:\s*([^,}\n]+)|\b(?:gsap|TweenMax|TweenLite)\.(?:to|set)\([^,]+,\s*\{[^}]*\b(left|top)\s*:\s*([^,}\n]+)/g)) {
        const val = m[2] ?? m[4] ?? m[6] ?? m[8] ?? '';
        if (!COORD.test(val) && !/[A-Za-z_$]/.test(val)) continue;
        const at = f.src.indexOf(m[0], h.at);
        add('position', f, at < 0 ? h.at : at, cursorFile, m[0],
          `a pointer-following element is moved with ${m[1] ?? m[3] ?? m[5] ?? m[7]}: every mouse move runs layout. Move it with transform: translate3d(x, y, 0) (or the translate property) and keep left/top at 0.`);
      }
    }
    // React and friends: style={{ left: x, top: y }} in a file that tracks the mouse
    for (const m of f.src.matchAll(/style=\{\{[^}]*\b(left|top)\s*:\s*([^,}]+)/g)) {
      if (!COORD.test(m[2]) || /^\s*['"`]?-?\d/.test(m[2]) || !cursorFile) continue;
      add('position', f, m.index, true, m[0], 'a cursor positioned with left/top from state re-lays out the page on every move (and re-renders the component). Write transform: translate3d() to a ref in the move handler instead of setting state.');
    }
  }
  // CSS: a cursor whose left/top read a variable the script updates
  for (const r of allCss) {
    if (!r.sels.some(CURSOR_SEL)) continue;
    const l = decl(r.body, 'left'), t = decl(r.body, 'top');
    if ([l, t].some(v => v && /var\(--[\w-]*(?:x|y|mouse|pointer|cursor|left|top)[\w-]*/i.test(v)))
      add('position', r.f, r.at, true, `${r.sel} { left/top: var(…) }`, 'the cursor reads its position into left/top from a custom property, which is layout on every move. Use transform: translate(var(--x), var(--y)) instead.');
  }
}

// 2. pointer-media: a drawn cursor with no fine-pointer check: on a phone it sits in the corner or follows taps
if (on('pointer-media')) {
  const seen = new Set();
  for (const [f, at] of drawn) {
    if (fact(f.pkg).guard || seen.has(f.pkg + f.file)) continue; seen.add(f.pkg + f.file);
    add('pointer-media', f, at, true, drawnSnip.get(f) ?? f.src.slice(at, at + 80).split('\n')[0],
      'a drawn cursor with no (hover: hover) and (pointer: fine) check anywhere in this package. On touch it sits where the last tap was, or in the corner. Start it only when matchMedia("(hover: hover) and (pointer: fine)").matches, hide it on pointerType !== "mouse", and wrap its CSS in the same query.');
  }
  for (const [dir, F] of facts) if (F.libs.length && !F.guard && ![...drawn.keys()].some(f => f.pkg === dir))
    found.push({ rule: 'pointer-media', file: path.join(dir, 'package.json'), line: 0, sure: false, snippet: F.libs.join(', '), msg: 'a cursor library is installed but nothing in this package checks for a fine pointer. Check that it is only started on (hover: hover) and (pointer: fine).' });
}

// 3. cursor-none: the system cursor hidden with nothing guaranteed in its place
if (on('cursor-none')) {
  const SCOPED = /\.(?:has|is|with|js|uses|show)[-_][\w-]*|\.[\w-]*(?:custom|drawn|fancy)[-_]?cursor[\w-]*|\.[\w-]*cursor[-_](?:on|active|enabled|ready|visible|hidden|hide)\b|\[data-[\w-]*cursor[\w-]*|\.cc-on\b|:has\(/i;
  for (const r of allCss) {
    if (!/(^|;)\s*cursor\s*:\s*none\b/.test(r.body)) continue;
    const guarded = /pointer\s*:\s*fine|hover\s*:\s*hover/.test(r.media);
    const fields = r.sels.filter(s => /(^|[\s>+~(,])(input|textarea|select)\b|\[contenteditable/.test(s.split(/\s*[\s>+~]\s*/).pop() || ''));
    if (fields.length) { add('cursor-none', r.f, r.at, true, `${r.sel} { cursor: none }`, 'cursor: none on a text field takes away the I-beam people use to place the caret. Fields keep the system cursor; let the drawn one hand over to it there.'); continue; }
    const global = r.sels.some(s => /^(\*|html|body|:root)(\s+\*)?$|^(html|body|:root)\s*,|^\*\s*,/.test(s.trim()) || /^(html|body|:root)\s+\*$/.test(s.trim()));
    const scoped = r.sels.every(s => SCOPED.test(s));
    if (guarded && scoped) continue;
    if (global && !scoped) add('cursor-none', r.f, r.at, true, `${r.sel} { cursor: none }`,
      `the whole page hides the system cursor${guarded ? '' : ' with no (hover: hover) and (pointer: fine) query'}, before any script has drawn a replacement. If the script fails, loads late or the pointer is a pen or a touch, there is no cursor at all. Hide it only under a class the script adds once it runs (.has-cursor, html.cc-on), inside @media (hover: hover) and (pointer: fine), and give fields the system cursor back.`);
    else if (!scoped) add('cursor-none', r.f, r.at, guarded, `${r.sel} { cursor: none }`,
      `cursor: none ${guarded ? '' : 'outside a (pointer: fine) query '}with no class from the script that draws the replacement: if that script hasn't run, this element has no cursor. Scope it to a class the script adds.`);
    else if (!guarded) add('cursor-none', r.f, r.at, false, `${r.sel} { cursor: none }`, 'scoped to a class, but not inside @media (hover: hover) and (pointer: fine): a touch laptop or a pen can match it. Add the query.');
  }
  for (const f of code) {
    for (const m of f.src.matchAll(/(?:\.style\.cursor\s*=\s*|cursor\s*:\s*)['"`]none['"`]/g)) {
      const near = f.src.slice(Math.max(0, m.index - 600), m.index + 200);
      if (GUARD.test(near)) continue;
      add('cursor-none', f, m.index, false, m[0], 'the system cursor is hidden from script with no fine-pointer check nearby. Make sure it only happens on a mouse, and comes back in fields and when the pointer leaves the window.');
    }
    for (const m of f.src.matchAll(/(?<![\w:-])cursor-none(?![\w-])/g)) {
      const before = f.src.slice(Math.max(0, m.index - 40), m.index);
      if (/pointer-fine:|\[@media\(pointer:fine\)\]:|hover-hover:$/.test(before) || /['"`\s]$/.test(before) && /pointer-fine:cursor-none|\[@media/.test(f.src.slice(m.index - 30, m.index + 12))) continue;
      add('cursor-none', f, m.index, false, f.src.slice(Math.max(0, m.index - 30), m.index + 20), 'Tailwind cursor-none with no pointer-fine: variant (Tailwind 4: pointer-fine:cursor-none; 3: [@media(pointer:fine)]:cursor-none). On a touch screen or before the script runs it hides nothing useful, and in a field it hides the I-beam.');
    }
  }
}

// 4. follow-lag: the cursor eases toward the pointer instead of being on it
const movedSel = new Set(allCss.filter(r => /(^|;)\s*position\s*:\s*fixed/.test(r.body)).flatMap(r => r.sels.map(s => s.split(/\s*[\s>+~]\s*/).pop())));
if (on('follow-lag')) {
  for (const r of allCss) {
    const cs = r.sels.filter(s => CURSOR_SEL(s) && !/::?(before|after)\b/.test(s));
    if (!cs.length) continue;
    const tr = decl(r.body, 'transition') ?? '', prop = decl(r.body, 'transition-property') ?? '';
    const layer = /(^|;)\s*position\s*:\s*fixed/.test(r.body) || cs.some(s => movedSel.has(s.split(/\s*[\s>+~]\s*/).pop()));
    if (!layer && !/\b(left|top)\b/.test(tr + ' ' + prop)) continue;   // a child's transform transition is its shape (a scale), not its position
    if (/\b(all|transform|left|top|translate)\b/.test(tr + ' ' + prop) && !/(^|,)\s*(width|height|opacity|background|border|scale)/.test(tr.split(',')[0])) {
      const what = (tr + ' ' + prop).match(/\b(all|transform|left|top|translate)\b/)[1];
      add('follow-lag', r.f, r.at, true, `${r.sel} { transition: ${clip(tr || prop)} }`,
        `the cursor's position is transitioned (${what}), so every move animates and the drawn cursor always trails the real one. Transition only its shape (width, height, border-radius, opacity, scale); the position must land on the frame it changes.`);
    }
  }
  for (const f of code) {
    if (!MOVE.test(f.src) || !(drawn.has(f) || CURSOR_WORD.test(f.src))) continue;
    for (const h of handlers(f)) { const m = h.body.match(/\.to\(\s*[^,]+,\s*\{[^}]*\b(?:x|y|left|top)\s*:[^}]*\}/); if (m && !/duration\s*:\s*0(?:\.0\d*)?\s*[,}]/.test(m[0])) { const at = f.src.indexOf(m[0], h.at); add('follow-lag', f, at < 0 ? h.at : at, false, m[0], 'every mouse move starts a tween toward the pointer, so the cursor always arrives late (its duration is the lag). Set the position directly in the handler (gsap.quickSetter, or a transform) and tween only the shape.'); } }
    for (const m of f.src.matchAll(/([\w$.]+)\s*\+=\s*\(\s*([\w$.]+)\s*-\s*\1\s*\)\s*\*\s*(0?\.\d+|[\w$.]+)|\blerp\s*\(|\b(?:gsap\.quickTo|quickTo)\s*\([^)]*duration\s*:\s*(0?\.\d+)|\b(?:gsap|TweenMax|TweenLite)\.to\([^)]*\b(?:x|y|left|top)\s*:[^)]*duration\s*:\s*(0?\.\d+|\d+)|useSpring\s*\(|\bspring\(/g)) {
      const d = m[4] ?? m[5]; if (d != null && +d < .05) continue;
      add('follow-lag', f, m.index, false, m[0], 'the cursor eases toward the pointer (a lerp, a tween or a spring on its position). A trailing follower is a style choice; the pointer itself is not. Keep one element exactly on the pointer (or the system cursor), let only a decoration trail, and spring the shape, not the position.');
      break;
    }
  }
}

// 5. hit-through: the cursor layer takes the clicks meant for what's under it
if (on('hit-through')) {
  const pe = new Set();
  for (const r of allCss) if (/(^|;)\s*pointer-events\s*:\s*none/.test(r.body)) r.sels.forEach(s => pe.add((s.split(/\s*[\s>+~]\s*/).pop() || '').replace(/:[\w-]+(\([^)]*\))?/g, '')));
  for (const r of allCss) {
    if (!/(^|;)\s*position\s*:\s*fixed/.test(r.body) || /(^|;)\s*pointer-events\s*:\s*none/.test(r.body)) continue;
    const s = r.sels.find(CURSOR_SEL); if (!s) continue;
    const key = (s.split(/\s*[\s>+~]\s*/).pop() || '').replace(/:[\w-]+(\([^)]*\))?/g, '');
    if (pe.has(key) || [...pe].some(p => p && key.includes(p))) continue;
    add('hit-through', r.f, r.at, true, `${r.sel} { position: fixed }`, 'a fixed cursor layer with no pointer-events: none sits under the pointer at every moment: it receives the clicks, the hovers and the text selection meant for the page. Add pointer-events: none (and to its children).');
  }
  for (const f of code) {
    for (const m of f.src.matchAll(/(?:className|class)\s*=\s*["'`{]([^"'`}]*\bfixed\b[^"'`}]*)["'`}]/g)) {
      if (!CURSOR_WORD.test(m[1]) && !/(?:id|ref)\s*=\s*["'{][^"'}]*(?:cursor|follower)/i.test(f.src.slice(Math.max(0, m.index - 120), m.index + m[0].length + 120))) continue;
      if (/pointer-events-none/.test(m[1])) continue;
      if (!(drawn.has(f) || CURSOR_WORD.test(m[1]))) continue;
      add('hit-through', f, m.index, true, m[0], 'a fixed cursor element with no pointer-events-none: it swallows clicks and hovers meant for the page under it.');
    }
  }
}

// 6. layout-read: geometry read on every mouse move
if (on('layout-read')) {
  for (const f of code) for (const h of handlers(f)) {
    const m = h.body.match(/\.getBoundingClientRect\(\)|\.offset(?:Width|Height|Left|Top)\b|\.client(?:Width|Height)\b|getComputedStyle\(|\.scroll(?:Top|Left)\b/);
    if (!m) continue;
    const at = f.src.indexOf(m[0], h.at);
    add('layout-read', f, at < 0 ? h.at : at, false, m[0], `geometry read inside a ${h.named ? `mousemove handler (${h.named})` : 'mousemove handler'}: after any style write it forces a layout per move. Cache the rects on pointerenter, scroll and resize (a ResizeObserver), and read only event coordinates while moving.`);
  }
}

// 7. cursor-url: image cursors that are ignored, blurry or click from the wrong pixel
if (on('cursor-url')) {
  const check = (f, idx, value, where) => {
    const v = value.trim().replace(/\s*!important$/, '');
    if (!/url\(/.test(v)) return;
    const last = v.split(/,(?![^(]*\))/).pop().trim();
    if (/url\(|image-set\(/.test(last)) { add('cursor-url', f, idx, true, `${where}cursor: ${clip(v)}`, 'cursor: url() with no keyword after it is invalid CSS and the whole declaration is dropped. End the list with a keyword: url(pen.png) 3 21, crosshair.'); return; }
    if (!/\)\s*-?\d/.test(v)) add('cursor-url', f, idx, false, `${where}cursor: ${clip(v)}`, 'no hotspot: the click lands on the image\'s top-left pixel. Give the x y of the pixel that acts (a pen\'s tip, a crosshair\'s centre): url(pen.png) 3 21, crosshair.');
    else if (/\.png|\.jpe?g|\.gif|data:image\/png/.test(v) && !/image-set\(/.test(v)) add('cursor-url', f, idx, false, `${where}cursor: ${clip(v)}`, 'a raster cursor with one resolution is blurry on a 2× screen. Use image-set(url(pen.png) 1x, url(pen@2x.png) 2x) 3 21, then the single url, then the keyword.');
  };
  for (const r of allCss) { const v = decl(r.body, 'cursor'); if (v) check(r.f, r.at, v, `${r.sel} { `); }
  for (const f of code) {
    const seen = new Set();
    for (const m of f.src.matchAll(/(?:\.style\.cursor\s*=\s*|cursor\s*:\s*)(['"])((?:(?!\1).)*url\((?:(?!\1).)*)\1/g)) { seen.add(m.index); check(f, m.index, m[2], ''); }
    if (!/cursor/i.test(f.src)) continue;
    // template literals and strings that build a cursor value: url(…) [x y], keyword
    for (const m of f.src.matchAll(/[`'"](?:-webkit-)?(?:url|image-set)\(/g)) {
      const tail = f.src.slice(m.index, m.index + 2500).match(/\)((?:\s*(?:\$\{[^}]*\}|-?\d[\d.]*)){0,2})\s*,\s*(auto|default|crosshair|pointer|grab|grabbing|move|text|cell|none|copy|alias|zoom-in|zoom-out|not-allowed|context-menu|help|progress|wait)\s*[`'"]/);
      if (!tail || [...seen].some(i => Math.abs(i - m.index) < 40)) continue;
      if (!tail[1].trim()) add('cursor-url', f, m.index, false, clip(f.src.slice(m.index, m.index + 60)) + ' … ' + tail[0], "a cursor image with no hotspot: the click lands on its top-left pixel. Give the x y of the pixel that acts: url(…) 12 12, auto.");
    }
  }
}

// 8. grab: an open hand that never closes
if (on('grab')) {
  for (const r of allCss) if (/(^|;)\s*cursor\s*:\s*(-webkit-)?grab\b/.test(r.body) && !fact(r.f.pkg).grabbing)
    add('grab', r.f, r.at, false, `${r.sel} { cursor: grab }`, 'cursor: grab with no grabbing anywhere in this package: the hand never closes while the thing is held. Set cursor: grabbing on the element (and on <html>, so it holds when the pointer outruns the element) from pointerdown to pointerup.');
  for (const f of code) for (const m of f.src.matchAll(/cursor\s*:\s*['"`]grab['"`]|\bcursor-grab\b(?!bing)/g)) if (!fact(f.pkg).grabbing)
    add('grab', f, m.index, false, m[0], 'grab with no grabbing in this package: show the closed hand while the pointer is down, on the document too.');
}

// 9. reduced-motion: trails, magnets and morphs that ignore the setting
if (on('reduced-motion')) {
  for (const [f, at] of drawn) {
    if (fact(f.pkg).reduced) continue;
    const m = f.src.match(/trail|magnet|lerp|spring|morph|stretch|quickTo|requestAnimationFrame/i);
    if (!m) continue;
    add('reduced-motion', f, m.index ?? at, false, f.src.slice(m.index, m.index + 60).split('\n')[0], 'a cursor with a trail, magnet or morph and no prefers-reduced-motion check in this package. Under reduce, change shapes at once, keep content still and drop the trail; keep the cursor itself.');
  }
}

// ---------- report ----------
const sure = found.filter(x => x.sure).length, unsure = found.filter(x => !x.sure).length;
const drawnCount = drawn.size, guarded = [...facts.values()].some(F => F.guard);
if (opt.json) {
  console.log(JSON.stringify({ files: files.length, drawnCursors: [...drawn.keys()].map(f => f.file), fineGuard: guarded, findings: found }, null, 2));
} else {
  console.log(`Scanned ${files.length} files.  drawn cursors: ${drawnCount ? drawnCount + ' file' + (drawnCount === 1 ? '' : 's') : 'none'} · fine-pointer check: ${guarded ? 'yes' : 'no'}\n`);
  for (const r of RULES) {
    const list = found.filter(x => x.rule === r).sort((a, b) => b.sure - a.sure || a.file.localeCompare(b.file) || a.line - b.line);
    if (!list.length) continue;
    console.log(`■ ${r}  ${list.filter(x => x.sure).length} ✗ · ${list.filter(x => !x.sure).length} ?`);
    const folded = new Map();
    for (const x of list) {
      const same = list.filter(y => !y.sure && !x.sure && y.file === x.file && y.msg === x.msg);
      if (!opt.all && !x.sure && same.length > 3) {
        if (folded.has(x.file + x.msg)) continue; folded.set(x.file + x.msg, 1);
        console.log(`    ? ${x.file}  ${same.length}× lines ${same.slice(0, 8).map(y => y.line).join(', ')}${same.length > 8 ? '…' : ''}`);
        console.log(`      ${x.msg}`); continue;
      }
      console.log(`    ${x.sure ? '✗' : '?'} ${x.file}${x.line ? ':' + x.line : ''}  ${x.snippet}`);
      console.log(`      ${x.msg}`);
    }
    console.log('');
  }
  console.log(`${sure} problem${sure === 1 ? '' : 's'} (✗)${unsure ? `, ${unsure} to check by eye (?)` : ''}.`);
  console.log('Heuristic: read each one in context before changing it.');
}
if (opt.check && sure) process.exit(1);
