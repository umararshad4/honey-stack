#!/usr/bin/env node
// check-page-transitions.mjs — find the route transitions that feel like a slideshow instead of a product:
// view-transition-name values that can be on the page twice (one name in a list item, which aborts the
// whole transition), startViewTransition and @view-transition with no reduced-motion guard, transitions that
// run on every navigation however long it takes (and freeze the page while the update callback waits for the
// network), headers, sidebars and tab bars that slide with the page or have an animation of their own, slides
// with no direction (Back slides the same way as forward), multi-page sites that could use
// @view-transition { navigation: auto } and don't, and transitions longer than a navigation should take.
//
// Zero dependencies. Heuristic, not a parser: treat the output as a first pass that a human
// (or Claude) confirms in context.
//
//   node check-page-transitions.mjs [dirs…] [--only rule,rule] [--json] [--check] [--all]
//
// --only    run some rules: duplicate-name, reduced-motion, long-load, chrome, direction, mpa, duration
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
const RULES = ['duplicate-name', 'reduced-motion', 'long-load', 'chrome', 'direction', 'mpa', 'duration'];
const on = r => !opt.only || opt.only.has(r);

// ---------- file walk ----------
const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'build', '.next', 'out', 'coverage', 'vendor', '.svelte-kit',
  '.nuxt', '.turbo', '.cache', '.output', '.vercel', '.astro', '__snapshots__', '__tests__', '__mocks__', 'storybook-static', 'fixtures', '_site', 'public/build']);
const CODE = new Set(['.html', '.htm', '.jsx', '.tsx', '.js', '.ts', '.mjs', '.vue', '.svelte', '.astro']);
const STYLE = new Set(['.css', '.scss', '.less', '.pcss']);
/* server templates: only read to tell a multi-page site from an app */
const TEMPLATE = /\.(erb|njk|liquid|hbs|handlebars|twig|php|jinja2?|j2|ejs|eta|pug|cshtml|gohtml|tmpl)$/i;
const files = [], pkgs = [], configs = [];
function walk(p, top) {
  let st; try { st = fs.statSync(p); } catch { return; }
  if (st.isDirectory()) {
    const b = path.basename(p);
    if (!top && (SKIP_DIRS.has(b) || b.startsWith('.'))) return;
    for (const f of fs.readdirSync(p)) walk(path.join(p, f));
    return;
  }
  const ext = path.extname(p).toLowerCase(), base = path.basename(p);
  if (base === 'package.json') { try { pkgs.push(JSON.parse(fs.readFileSync(p, 'utf8'))); } catch {} return; }
  if (/^(\.eleventy\.js|eleventy\.config\.\w+|_config\.yml|hugo\.(toml|ya?ml)|config\.toml|Gemfile|astro\.config\.\w+|next\.config\.\w+|svelte\.config\.\w+)$/.test(base)) configs.push(base);
  const tpl = TEMPLATE.test(base);
  if (!CODE.has(ext) && !STYLE.has(ext) && !tpl) return;
  if (/\.min\.|\.d\.ts$|\.test\.|\.spec\.|\.stories\.|^page-transitions\.(js|css)$|^check-page-transitions\.mjs$/.test(base)) return;
  const src = fs.readFileSync(p, 'utf8');
  if (src.length > 600_000 || src.split('\n', 5).some(l => l.length > 3000)) return;   // bundles, minified
  files.push({ file: p, ext, src, style: STYLE.has(ext), tpl });
}
opt.dirs.forEach(d => walk(d, true));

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
/* CSS → flat rules { sels, body, at, media } with nesting resolved, for .css, .scss, .less,
   <style> blocks and styled-components / css`` templates */
function splitSel(s) { const out = []; let d = 0, cur = ''; for (const c of s) { if (c === '(' || c === '[') d++; if (c === ')' || c === ']') d--; if (c === ',' && !d) { out.push(cur.trim()); cur = ''; } else cur += c; } if (cur.trim()) out.push(cur.trim()); return out; }
function parseCss(text, offset, scss) {
  let t = text.replace(/\/\*[\s\S]*?\*\//g, m => m.replace(/[^\n]/g, ' '));
  if (scss) t = t.replace(/(^|[^:"'\\])\/\/[^\n]*/g, (m, p) => p + ' '.repeat(m.length - p.length));
  t = t.replace(/#\{[^}]*\}/g, m => 'x'.repeat(m.length));
  const out = [], stack = []; let buf = '', at = 0;
  for (let i = 0; i < t.length; i++) {
    const c = t[i];
    if (c === '"' || c === "'") { const j = t.indexOf(c, i + 1); if (j < 0) break; if (!buf.trim()) at = i; buf += t.slice(i, j + 1); i = j; continue; }
    if (c === '{') { const pre = buf.trim(); stack.push({ pre, at: offset + at, body: '', rule: !pre.startsWith('@') && !stack.some(f => /^@(-\w+-)?keyframes|^@font-face|^@view-transition/.test(f.pre)) }); buf = ''; continue; }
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
        out.push({ sels, sel: sels.join(', '), body: f.body, at: f.at, media: stack.filter(s => /^@media|^@supports/.test(s.pre)).map(s => s.pre).join(' ') });
      }
      continue;
    }
    if (!buf.trim() && /\S/.test(c)) at = i;
    buf += c;
  }
  return out;
}
/* the CSS text of a file: the whole file, its <style> blocks, styled-components and css`` templates */
function cssText(f) {
  if (f.style) return [[f.src, 0]];
  const out = [];
  for (const m of f.src.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/gi)) out.push([m[1], m.index + m[0].indexOf(m[1])]);
  for (const m of f.src.matchAll(/\b(?:styled(?:\.\w+|\([^)]*\))|css|createGlobalStyle|injectGlobal)\s*`/g)) {
    const s = m.index + m[0].length, e = f.src.indexOf('`', s); if (e > s) out.push([f.src.slice(s, e).replace(/\$\{[^}]*\}/g, x => '0'.repeat(x.length)), s]);
  }
  return out;
}
function cssOf(f) {
  if (f.css) return f.css;
  const scss = /\.(scss|less)$/.test(f.ext);
  return f.css = cssText(f).flatMap(([t, o]) => parseCss(t, o, scss || f.ext === '.vue' || f.ext === '.svelte'));
}
/* @keyframes name { … } → Map name → body, per file */
function keyframesOf(f) {
  if (f.kf) return f.kf;
  f.kf = new Map();
  for (const [t, o] of cssText(f)) for (const m of t.matchAll(/@(?:-webkit-)?keyframes\s+([\w-]+)\s*\{/g)) {
    const body = balanced(t, m.index + m[0].length - 1);
    f.kf.set(m[1], { body, at: o + m.index });
  }
  return f.kf;
}
const decl = (body, prop) => { const m = body.match(new RegExp(`(?:^|[;{\\s])${prop}\\s*:\\s*([^;]+)`)); return m ? m[1].trim().replace(/\s*!important$/, '') : null; };

const found = [];
const add = (rule, f, i, sure, snippet, msg) => found.push({ rule, file: f.file, line: i == null ? 0 : lineAt(f, i), sure, snippet: clip(snippet), msg });

// ---------- project facts ----------
/* project facts are per package (the nearest package.json), so one example in a monorepo that
   gets it right doesn't excuse the others */
const roots = new Map();
const rootOf = file => { let d = path.dirname(path.resolve(file)); const seen = [];
  while (true) { if (roots.has(d)) break; seen.push(d); if (fs.existsSync(path.join(d, 'package.json')) || path.dirname(d) === d) { roots.set(d, d); break; } d = path.dirname(d); }
  const r = roots.get(d); seen.forEach(x => roots.set(x, r)); return r; };
files.forEach(f => f.root = rootOf(f.file));
const fact = test => { const by = new Set(); for (const f of files) if (test(f)) by.add(f.root); return f => by.has(f.root ?? rootOf(f.file)); };
const allCss = files.flatMap(f => cssOf(f).map(r => ({ ...r, f })));
const VTP = /::view-transition-(old|new|group|image-pair)\(\s*([^)]+?)\s*\)/;
const vtRules = allCss.filter(r => r.sels.some(s => VTP.test(s)));
const deps = Object.assign({}, ...pkgs.map(p => ({ ...p.dependencies, ...p.devDependencies })));
const router = deps.next ? 'next' : deps['@sveltejs/kit'] ? 'sveltekit' : deps.astro ? 'astro' : deps['react-router'] || deps['react-router-dom'] || deps['@remix-run/react'] ? 'react-router' : deps['vue-router'] || deps.nuxt ? 'vue-router' : deps['@tanstack/react-router'] ? 'tanstack-router' : null;
/* the runtime (or its CSS, linked or imported) brings the reduced-motion rules, the direction and the budget */
const usesRuntime = fact(f => /from\s+["'][^"']*page-transitions(\.js)?["']|import\(\s*["'][^"']*page-transitions|<link[^>]+page-transitions\.css|@import\s+(url\()?["'][^"']*page-transitions\.css|import\s+["'][^"']*page-transitions\.css/.test(f.src));
const startCalls = files.filter(f => !f.style).flatMap(f => [...f.src.matchAll(/\bstartViewTransition\s*\(/g)].map(m => ({ f, i: m.index, arg: balanced(f.src, m.index + m[0].length - 1) })));
const crossDoc = files.flatMap(f => cssText(f).flatMap(([t, o]) => [...t.replace(/\/\*[\s\S]*?\*\//g, x => ' '.repeat(x.length)).matchAll(/@view-transition\s*\{([^}]*)\}/g)].map(m => ({ f, i: o + m.index, body: m[1] }))));
const astroRouter = files.some(f => /<(ClientRouter|ViewTransitions)\b/.test(f.src));
const rrTransition = files.filter(f => !f.style && /<(Link|NavLink|Form)\b[^>]*\bviewTransition\b|navigate\([^)]*viewTransition\s*:\s*true|unstable_viewTransition/.test(f.src));
const svelteNav = files.filter(f => !f.style && /\bonNavigate\s*\(/.test(f.src) && /startViewTransition/.test(f.src));
const anyVT = startCalls.length || crossDoc.length || vtRules.length || astroRouter || rrTransition.length || files.some(f => /view-transition-name|viewTransitionName|transition:name/.test(f.src));
/* a reduced-motion guard: CSS for ::view-transition inside a reduced-motion query (either way round), or a
   matchMedia check in the file that starts the transition */
const cssGuard = fact(f => usesRuntime(f) || cssOf(f).some(r => /prefers-reduced-motion/.test(r.media) && r.sels.some(s => VTP.test(s) || /^(\*|html|:root)/.test(s) && /animation/.test(r.body)))
  || cssText(f).some(([t]) => /@media[^{]*prefers-reduced-motion[^{]*\{[^]*?@view-transition/.test(t)));
const jsGuard = f => /prefers-reduced-motion/.test(f.src) || usesRuntime(f);

/* keyframes that move: translate / transform with a translate, or slide-named */
const kfAll = new Map(); files.forEach(f => keyframesOf(f).forEach((v, k) => kfAll.set(k, { ...v, f })));
const moves = name => { const k = kfAll.get(name); return k ? /translate|transform\s*:[^;]*(translate|matrix)/.test(k.body) : /slide|push|swipe/i.test(name); };
const animNames = body => {
  const out = [], a = decl(body, 'animation-name'), s = decl(body, 'animation');
  if (a) out.push(...a.split(',').map(x => x.trim()));
  if (s) for (const part of s.split(/,(?![^(]*\))/)) { const n = part.trim().split(/\s+/).find(w => !/^(-?\d|\.|cubic-bezier|steps|linear|ease|infinite|both|forwards|backwards|none|normal|reverse|alternate|running|paused|var\()/.test(w)); if (n) out.push(n); else if (/^\s*none\b/.test(part)) out.push('none'); }
  return out;
};
const slideRules = vtRules.filter(r => /::view-transition-(old|new)/.test(r.sel) && (animNames(r.body).some(moves) || /translate/.test(decl(r.body, 'translate') ?? '')));
const directionAnywhere = fact(f => /:active-view-transition-type\(|\btypes\s*:\s*\[|\.types\.(add|clear)|navigation\.activation|navigationType|\bpopstate\b|\bdelta\b\s*[<>]|isBackward|direction|data-[\w-]*dir|\bdir(ection)?\s*===?\s*["'](back|backward|forward)|useNavigationType|history\.state\??\.idx|astro:before-(preparation|swap)|data-pt-dir|transition:animate=["']slide/.test(f.src) || usesRuntime(f));

const CHROME = /\b(header|nav|aside|footer)\b|(^|[-_.#\s])(site-?header|app-?header|top-?bar|topbar|navbar|nav-?bar|sidebar|side-?nav|sidenav|tab-?bar|tabbar|tabs|tablist|toolbar|tool-?bar|menu-?bar|app-?bar|bottom-?bar|bottom-?nav|chrome|shell|masthead|breadcrumbs?)([-_.\s]|$)|role=["']?(tablist|navigation|banner)/i;
const CHROME_NAME = /^(pt-chrome[\w-]*|(site-|app-|main-|top-|global-)?(header|nav|navbar|navigation|sidebar|sidenav|side-nav|aside|footer|tab-?bar|tabs|tablist|toolbar|topbar|top-bar|menubar|app-?bar|bottom-?bar|bottom-?nav|chrome|shell|masthead|breadcrumbs?)(-[\w-]+)?)$/i;

// 1. duplicate-name: names that can be on the page twice
if (on('duplicate-name')) {
  const SINGLE = /^(#[\w-]+|:root|html|body|main|header|footer|nav|aside|h1|\[data-pt-(page|chrome)[^\]]*\]|\[role=["']?(main|banner|navigation)["']?\]|::?[\w-]+)$/i;
  const MANY = /^(li|tr|td|img|article|figure|a|button|\.[\w-]*(item|card|row|cell|thumb|avatar|tile|entry|post|result|option|tag|chip|photo|image|product|person|user|list-?item)s?)(:[\w-]+(\([^)]*\))?)*$/i;
  const byName = new Map();
  for (const r of allCss) {
    const v = decl(r.body, 'view-transition-name'); if (!v || /^(none|auto|match-element|var\(|inherit|initial|unset|attr\()/.test(v)) continue;
    for (const s of r.sels) {
      if (VTP.test(s)) continue;
      const c = s.split(/\s*[\s>+~]\s*/).pop() || '';
      (byName.get(v) ?? byName.set(v, []).get(v)).push({ r, s });
      if (SINGLE.test(c) || CHROME.test(c) || /:nth-|:first-child|:last-child|:only-child|\[aria-current|\[aria-selected|\.(active|current|selected|is-active|open)\b|:target|#[\w-]+/.test(c)) continue;
      add('duplicate-name', r.f, r.at, MANY.test(c), `${s} { view-transition-name: ${v} }`, `${MANY.test(c) ? 'every' : 'each'} element matching "${c}" gets the name "${v}". Two on the page at once and the browser aborts the whole transition (InvalidStateError: duplicate view-transition-name), so nothing animates. Name only the item being opened, just before the transition (go(…, { key }) in the runtime, React Router's useViewTransitionState), or give each a unique name from its id.`);
    }
  }
  for (const [v, list] of byName) {
    const files2 = new Set(list.map(x => x.r.f.file)), sels = new Set(list.map(x => x.s));
    if (sels.size > 1 && files2.size === 1 && !list.some(x => /:root|html|body/.test(x.s))) {
      const x = list[1];
      add('duplicate-name', x.r.f, x.r.at, false, `${[...sels].slice(0, 3).join(' · ')} { view-transition-name: ${v} }`, `"${v}" is given by ${sels.size} different selectors. If two of them match on the same page (the list and a preview, two layouts), the transition aborts. Make sure only one can exist at a time.`);
    }
  }
  /* inline names inside a loop: .map(), v-for, {#each}, *ngFor, forEach, for (…) */
  for (const f of files.filter(f => !f.style)) {
    const loops = [];
    for (const m of f.src.matchAll(/\.(map|forEach|flatMap)\s*\(/g)) { const body = balanced(f.src, m.index + m[0].length - 1); loops.push([m.index, m.index + m[0].length + body.length]); }
    for (const m of f.src.matchAll(/\bfor\s*\([^)]*\)\s*\{/g)) { const body = balanced(f.src, m.index + m[0].length - 1); loops.push([m.index, m.index + m[0].length + body.length]); }
    for (const m of f.src.matchAll(/\{#each\b[\s\S]*?\{\/each\}|\{%-?\s*for\b[\s\S]*?\{%-?\s*endfor|@foreach\b[\s\S]*?@endforeach|<\?php\s+foreach[\s\S]*?endforeach/g)) loops.push([m.index, m.index + m[0].length]);
    for (const m of f.src.matchAll(/<(\w[\w.-]*)\b[^>]*\s(v-for|\*ngFor|x-for)\s*=/g)) { const close = f.src.indexOf(`</${m[1]}>`, m.index); loops.push([m.index, close < 0 ? m.index + 1500 : close]); }
    const inLoop = i => loops.some(([a, b]) => i > a && i < b);
    const RX = /(view-transition-name\s*:\s*|viewTransitionName\s*[:=]\s*|transition:name\s*=\s*|setProperty\(\s*["']view-transition-name["']\s*,\s*)(["'`]?)([^;"'`}\n)]*)\2/g;
    for (const m of f.src.matchAll(RX)) {
      const v = m[3].trim(); if (!v || /^(none|auto|match-element|attr\()/.test(v)) continue;
      if (/\$\{|\{\{|\+|\{[^}]*\}|<%|\$\w|\bvar\(/.test(m[0]) || m[2] === '' && /^[a-z_$][\w$.]*(\[|\()?/i.test(v) && !/^[a-z-]+$/.test(v)) continue;   // computed per item
      if (cssText(f).some(([t, o]) => m.index >= o && m.index < o + t.length)) continue;            // CSS: handled above
      if (!inLoop(m.index)) continue;
      add('duplicate-name', f, m.index, true, m[0], `the constant name "${v}" is set inside a loop, so every item gets it: with two or more items the transition aborts and nothing animates. Name only the item being opened (go(…, { key }), useViewTransitionState(href) ? "${v}" : undefined), or build the name from the item's id.`);
    }
  }
}

// 2. reduced-motion: transitions with nothing for prefers-reduced-motion
if (on('reduced-motion') && anyVT) {
  for (const c of startCalls) if (!jsGuard(c.f) && !cssGuard(c.f))
    add('reduced-motion', c.f, c.i, true, 'startViewTransition(' + c.arg.slice(0, 50), 'a view transition with no reduced-motion guard: slides and shared elements run for people who asked for less motion (vestibular disorders, migraines). Crossfade instead under prefers-reduced-motion: reduce (the runtime\'s CSS and go() do), or skip the transition and just update.');
  for (const c of crossDoc) if (!cssGuard(c.f))
    add('reduced-motion', c.f, c.i, true, '@view-transition {' + c.body + '}', 'cross-document transitions with no reduced-motion guard. Wrap the rule in @media (prefers-reduced-motion: no-preference) { @view-transition { navigation: auto } }, or keep it and crossfade the ::view-transition pseudo-elements under prefers-reduced-motion: reduce.');
  if (!startCalls.length && !crossDoc.length) for (const f of rrTransition) if (!cssGuard(f))
    add('reduced-motion', f, f.src.search(/viewTransition/), false, 'viewTransition', 'router-driven view transitions with no ::view-transition rules under prefers-reduced-motion: the browser\'s default is a crossfade, which is fine; any slide or shared element you add needs a reduced-motion override.');
}

// 3. long-load: transitions on every navigation, whatever it costs
if (on('long-load')) {
  for (const c of startCalls) {
    const awaited = c.arg.match(/await\s+([\w.$]*\s*\(|[\w.$]+)/g) ?? [];
    const net = awaited.find(a => /fetch|axios|\.get\b|\.post\b|load|query|api\b|api\.|request|import\b|getData|getServerSide|trpc|client\.|supabase|firebase|graphql|gql/i.test(a) && !/navigation\.complete|tick|flushSync|updateComplete|transition\.finished/.test(a));
    if (net) add('long-load', c.f, c.i, true, 'startViewTransition(… ' + net + ' …)', `the update callback awaits ${net.replace(/^await\s+/, '').replace(/\s*\($/, '()')}. Rendering is paused while it waits: the page freezes (nothing paints, nothing answers), and after 4 s the browser gives up with a TimeoutError. Load first, then start the transition with the data in hand, and skip the slide if the load took more than ~100 ms (go(render, { load }) does both).`);
    else if (/router\.(push|replace)\s*\(/.test(c.arg) && !/prefetch/.test(c.f.src))
      add('long-load', c.f, c.i, false, 'startViewTransition(… router.push …)', 'router.push inside the update callback waits for the route\'s payload with the page frozen. Prefetch the route (Link prefetch, router.prefetch on intent) so it is ready, and give the transition a budget (go(update) skips it after 100 ms).');
  }
  for (const f of svelteNav) if (!/performance\.now|Date\.now|setTimeout|budget/.test(f.src) && !usesRuntime(f))
    add('long-load', f, f.src.search(/onNavigate/), false, 'onNavigate(… startViewTransition …)', 'every navigation transitions, including ones whose load functions took a second: the slide then lands long after the click and reads as lag, not as an answer. Note the time in beforeNavigate and return early from onNavigate (no transition) when it took more than ~100 ms.');
  for (const f of rrTransition) {
    const loaders = files.some(g => g.root === f.root && /export\s+(async\s+)?function\s+(client)?[lL]oader|export\s+const\s+(client)?[lL]oader\b|loader\s*:/.test(g.src));
    if (loaders && !files.some(g => g.root === f.root && /prefetch\s*=\s*["'](intent|render|viewport)|useNavigation\(|pending\(/.test(g.src)))
      add('long-load', f, f.src.search(/viewTransition/), false, 'viewTransition with route loaders', 'React Router waits for the loaders, then slides: after a slow loader the transition lands seconds after the click. Add prefetch="intent" to the links, and mark late navigations from useNavigation().state (pending() in the runtime) so the CSS crossfades them instead.');
  }
}

// 4. chrome: headers, sidebars and tab bars that move
if (on('chrome') && anyVT) {
  const chromeNamed = fact(f => cssOf(f).some(r => /view-transition-name/.test(r.body) && r.sels.some(s => CHROME.test(s.split(/\s*[\s>+~]\s*/).pop() || '')))
    || !f.style && /<(header|nav|aside)\b[^>]*(view-transition-name|viewTransitionName|transition:name|transition:persist|data-pt-chrome)|data-pt-chrome|(class|className)\s*=\s*["'][^"']*\b(sidebar|navbar|tab-?bar|topbar|app-?bar)\b[^"']*["'][^>]*(view-transition-name|viewTransitionName|transition:name|transition:persist)/.test(f.src));
  const chromeMarkup = fact(f => !f.style && /<(header|nav|aside)\b|role=["'](tablist|navigation|banner)["']|(class|className)\s*=\s*["'][^"']*\b(sidebar|sidenav|navbar|tab-?bar|tabbar|topbar|app-?bar|bottom-?nav)\b/.test(f.src));
  /* the whole page slides (root, or a name that wraps everything) and the chrome has no name of its own */
  const shell = new Set();
  for (const r of slideRules) {
    const target = r.sels.map(s => s.match(VTP)?.[2]).find(Boolean) ?? '';
    if (shell.has(r.f.file + target)) continue;
    if (!/^(root|\*|page|app|body|layout|shell)$/i.test(target)) continue;      // the snapshot that holds the whole shell
    if (chromeMarkup(r.f) && !chromeNamed(r.f) && shell.add(r.f.file + target))
      add('chrome', r.f, r.at, true, `${clip(r.sel)} { ${clip(decl(r.body, 'animation') ?? decl(r.body, 'animation-name') ?? '')} }`, `the ${target === '*' ? 'every-group' : target} snapshot slides, and the header, sidebar and tab bar are part of it, so the whole app shell slides with the page on every navigation. Give each piece of chrome its own view-transition-name (data-pt-chrome in the runtime) and keep it out of the animation; slide only the page.`);
  }
  /* a chrome name with a slide, or a crossfade / group morph left to the defaults */
  const chromeRules = vtRules.filter(r => r.sels.some(s => { const n = s.match(VTP)?.[2] ?? ''; return CHROME_NAME.test(n.replace(/^\*\./, '')) || /^\*\.pt-chrome$/.test(n); }));
  for (const r of chromeRules) {
    const names = animNames(r.body).filter(n => n !== 'none');
    if (names.some(moves) || /translate/.test(decl(r.body, 'translate') ?? '') && !/^0|none/.test(decl(r.body, 'translate')))
      add('chrome', r.f, r.at, true, `${clip(r.sel)} { ${clip(decl(r.body, 'animation') ?? '')} }`, 'persistent chrome with a slide of its own: the header, sidebar or tab bar is the one thing that should hold still while the page changes. Use animation: none on its group and new image, and display: none on its old image (the new one is then the live element).');
  }
  const declared = new Map();
  for (const r of allCss) { const v = decl(r.body, 'view-transition-name'); if (v && CHROME_NAME.test(v) && !r.sels.some(s => VTP.test(s))) declared.set(v, r); }
  for (const f of files.filter(f => !f.style)) for (const m of f.src.matchAll(/(?:view-transition-name\s*:\s*|viewTransitionName\s*[:=]\s*["'`]|transition:name\s*=\s*["'])([\w-]+)/g)) if (CHROME_NAME.test(m[1]) && !declared.has(m[1])) declared.set(m[1], { f, at: m.index, sel: m[0] });
  for (const [v, r] of declared) {
    const styled = vtRules.some(x => x.f.root === r.f.root && x.sels.some(s => { const n = s.match(VTP)?.[2] ?? ''; return n === v || n === '*.pt-chrome' || n === '*' && /animation\s*:\s*none/.test(x.body); }) && /animation\s*:\s*none|animation-name\s*:\s*none|display\s*:\s*none/.test(x.body));
    if (!styled && !usesRuntime(r.f) && !astroRouter)
      add('chrome', r.f, r.at, false, `view-transition-name: ${v}`, `"${v}" is named, so it no longer slides with the page, but its defaults still run: its old and new pictures crossfade over the transition and its group morphs if its box changed (a scrollbar, a sticky state). Add ::view-transition-group(${v}) { animation: none } ::view-transition-old(${v}) { display: none } ::view-transition-new(${v}) { animation: none }, so the live element shows.`);
  }
}

// 5. direction: slides that don't know which way they're going
if (on('direction')) {
  const seen = new Set();
  for (const r of slideRules) {
    if (directionAnywhere(r.f) || seen.has(r.f.root)) continue;
    seen.add(r.f.root);
    add('direction', r.f, r.at, true, `${clip(r.sel)} { ${clip(decl(r.body, 'animation') ?? decl(r.body, 'animation-name') ?? '')} }`, 'the pages slide, but nothing tells the transition which way the user is going: Back slides the same way as forward, so returning to the list feels like going deeper. Set a direction before each transition (startViewTransition({ update, types: ["back"] }), navigation.activation in pagereveal, html[data-pt-dir] from track() in the runtime) and reverse the keyframes for it; tabs go by their index, links up the hierarchy go back.');
  }
}

// 6. mpa: multi-page sites that could transition across documents
if (on('mpa')) {
  for (const f of files.filter(f => !f.style)) {
    for (const m of f.src.matchAll(/<meta\s+name=["']view-transition["'][^>]*>/g))
      add('mpa', f, m.index, true, m[0], 'the <meta name="view-transition"> opt-in was an early Chrome experiment and no longer does anything. Use @view-transition { navigation: auto; } in the CSS of both pages.');
  }
  for (const c of crossDoc) if (!/navigation\s*:\s*auto/.test(c.body))
    add('mpa', c.f, c.i, true, '@view-transition {' + c.body + '}', '@view-transition without navigation: auto opts nothing in. Write @view-transition { navigation: auto; } on both the old and the new page (same origin only).');
  for (const c of startCalls) if (/location\.(href\s*=|assign\(|replace\()|window\.location\s*=/.test(c.arg))
    add('mpa', c.f, c.i, true, 'startViewTransition(… location …)', 'startViewTransition can\'t span a full page load: the document that started it is gone before the new one renders, so nothing animates. For multi-page sites use @view-transition { navigation: auto } (and pageswap / pagereveal for names and direction).');
  const htmlPages = files.filter(f => /\.(html?)$/.test(f.ext) && /<html\b|<body\b/i.test(f.src));
  const templates = files.filter(f => f.tpl && /<a\s[^>]*href=|<html|<body|<main/.test(f.src));
  const astroPages = files.filter(f => f.ext === '.astro' && /[\\/]pages[\\/]/.test(f.file));
  const linked = htmlPages.filter(f => /<a\s[^>]*href=["'](?!https?:|#|mailto:|tel:)[^"']+/i.test(f.src));
  const spa = router && router !== 'astro' || astroRouter || deps['@hotwired/turbo'] || deps.swup || deps['barba.js'] || deps['@barba/core'] || files.some(f => /hx-boost|data-turbo|new\s+Swup|startViewTransition/.test(f.src));
  const mpa = linked.length >= 2 || templates.length >= 2 || astroPages.length >= 2 && !astroRouter || configs.some(c => /eleventy|_config\.yml|hugo|Gemfile/.test(c)) && (htmlPages.length + templates.length) > 0;
  if (mpa && !spa && !crossDoc.length) {
    const f = linked[0] ?? templates[0] ?? astroPages[0] ?? htmlPages[0];
    if (f) add('mpa', f, null, false, `${linked.length + templates.length + astroPages.length} linked pages, no @view-transition`, 'a multi-page site with no cross-document transitions: every click is a hard cut, and the header blinks. One CSS rule on every page, @view-transition { navigation: auto; }, inside a prefers-reduced-motion: no-preference query, crossfades same-origin navigations; name the header and nav so they hold still, and add the runtime\'s crossDocument() for direction and shared elements.');
  }
}

// 7. duration: transitions longer than a navigation should take
if (on('duration')) {
  for (const r of vtRules) {
    const values = [decl(r.body, 'animation-duration'), ...(decl(r.body, 'animation') ?? '').split(/,(?![^(]*\))/)].filter(Boolean);
    const d = Math.max(0, ...values.map(v => { const m = v.match(/(\d*\.?\d+)(ms|s)\b/); return m ? +m[1] * (m[2] === 's' ? 1000 : 1) : 0; }));
    if (d > 300 && !/prefers-reduced-motion/.test(r.media))
      add('duration', r.f, r.at, d > 400, `${clip(r.sel)} { … ${d} ms }`, `a ${d} ms page transition. Navigation is the most repeated motion in an app: past ~300 ms it starts to feel like waiting for the animation, and people who click quickly see it every time. Keep slides at 200–300 ms (the runtime: 280 slide, 240 tab, 300 push), shared elements on the same duration.`);
  }
}

// ---------- report ----------
const sure = found.filter(x => x.sure).length, unsure = found.filter(x => !x.sure).length;
const vtFiles = new Set([...startCalls.map(c => c.f.file), ...crossDoc.map(c => c.f.file), ...vtRules.map(r => r.f.file), ...files.filter(f => /view-transition-name|viewTransitionName|transition:name|<ClientRouter|<ViewTransitions|\bviewTransition\b/.test(f.src)).map(f => f.file)]);
const guard = files.some(f => cssGuard(f)) || startCalls.some(c => jsGuard(c.f));
if (opt.json) {
  console.log(JSON.stringify({ files: files.length, transitions: vtFiles.size, sameDocument: startCalls.length, crossDocument: crossDoc.length, reducedMotionGuard: guard, direction: files.some(directionAnywhere), router, findings: found }, null, 2));
} else {
  console.log(`Scanned ${files.length} files, ${vtFiles.size} with view transitions.  startViewTransition: ${startCalls.length || 'no'} · @view-transition: ${crossDoc.length ? 'yes' : 'no'} · reduced-motion guard: ${guard ? 'yes' : 'no'} · direction: ${files.some(directionAnywhere) ? 'yes' : 'no'}${router ? ` · router: ${router}` : ''}\n`);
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
