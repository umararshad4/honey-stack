#!/usr/bin/env node
// check-liquid-glass.mjs — find the glass that doesn't hold up: translucent bars and buttons whose text
// can't stay readable over what scrolls behind them, backdrop-filter on whole pages and full-screen
// layers, url() refraction with no fallback (Safari and Firefox draw nothing), glass with no
// prefers-reduced-transparency or prefers-contrast answer, pointer- and tilt-driven highlights that
// ignore reduced motion (or never ask iOS for the tilt), blur radii that animate, glass nested in
// glass or inside a fading parent (a backdrop root: it sees nothing behind), and "liquid" filters
// that are turbulence noise, or that bend the element's own label instead of its backdrop.
//
// Zero dependencies. Heuristic, not a parser: treat the output as a first pass that a human
// (or Claude) confirms in context.
//
//   node check-liquid-glass.mjs [dirs…] [--only rule,rule] [--json] [--check] [--all]
//
// --only    run some rules: contrast, huge-area, fallback, reduced-transparency, motion,
//           animated-blur, glass-on-glass, backdrop-root, fake-refraction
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
const RULES = ['contrast', 'huge-area', 'fallback', 'reduced-transparency', 'motion', 'animated-blur', 'glass-on-glass', 'backdrop-root', 'fake-refraction'];
const on = r => !opt.only || opt.only.has(r);

// ---------- file walk ----------
const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'build', '.next', 'out', 'coverage', 'vendor', '.svelte-kit',
  '.nuxt', '.turbo', '.cache', '.output', '.vercel', '__snapshots__', '__tests__', '__mocks__', 'storybook-static', 'fixtures']);
const CODE = new Set(['.html', '.htm', '.jsx', '.tsx', '.js', '.ts', '.mjs', '.vue', '.svelte', '.astro']);
const STYLE = new Set(['.css', '.scss', '.less', '.pcss']);
const files = [], pkgs = [];
function walk(p, top) {
  let st; try { st = fs.statSync(p); } catch { return; }
  if (st.isDirectory()) {
    const b = path.basename(p);
    if (!top && (SKIP_DIRS.has(b) || b.startsWith('.'))) return;
    for (const f of fs.readdirSync(p)) walk(path.join(p, f));
    return;
  }
  const ext = path.extname(p).toLowerCase(), base = path.basename(p);
  if (base === 'package.json') { try { pkgs.push({ dir: path.dirname(path.resolve(p)), ...JSON.parse(fs.readFileSync(p, 'utf8')) }); } catch {} return; }
  if (!CODE.has(ext) && !STYLE.has(ext)) return;
  if (/\.min\.|\.d\.ts$|\.test\.|\.spec\.|\.stories\./.test(base)) return;
  const src = fs.readFileSync(p, 'utf8');
  if (src.length > 600_000 || src.split('\n', 5).some(l => l.length > 3000)) return;   // bundles, minified
  /* the skill's own runtime and CSS count as the project's fallbacks, but aren't reported on */
  files.push({ file: p, ext, src, style: STYLE.has(ext), own: /^liquid-glass\.(js|css)$/.test(base) && /^(\/\/|\/\*) liquid-glass\.(js|css) — /.test(src) });
}
opt.dirs.forEach(d => walk(d, true));

// ---------- helpers ----------
function lines(f) { if (!f.nl) { f.nl = [0]; for (let i = 0; i < f.src.length; i++) if (f.src.charCodeAt(i) === 10) f.nl.push(i + 1); } return f.nl; }
function lineAt(f, i) { const nl = lines(f); let lo = 0, hi = nl.length - 1; while (lo < hi) { const m = (lo + hi + 1) >> 1; nl[m] <= i ? lo = m : hi = m - 1; } return lo + 1; }
const clip = s => { s = s.replace(/\s+/g, ' ').trim(); return s.length > 72 ? s.slice(0, 69) + '…' : s; };
/* an opening tag from "<" at i: its attributes (quotes and {…} skipped) and the index after ">" */
function tagAt(src, i) {
  let k = i + 1, depth = 0;
  for (; k < src.length; k++) {
    const c = src[k];
    if (c === '"' || c === "'") { if (depth) continue; const j = src.indexOf(c, k + 1); if (j < 0) break; k = j; continue; }
    if (c === '{') depth++; else if (c === '}') depth--;
    else if (c === '>' && depth <= 0) break;
  }
  const raw = src.slice(i, k + 1), name = raw.match(/^<([\w.:-]+)/)?.[1] ?? '';
  return { name, attrs: raw.slice(name.length + 1, -1), end: k + 1, self: /\/\s*>$/.test(raw) };
}
/* the element's inside, up to its matching close tag (same name, nesting counted), capped */
function inner(src, t, cap = 6000) {
  if (t.self) return '';
  const re = new RegExp(`<(/?)${t.name.replace(/[.$]/g, '\\$&')}\\b[^>]*?(/?)>`, 'g'); re.lastIndex = t.end; let depth = 1, m;
  while ((m = re.exec(src)) && m.index - t.end < cap) { if (m[1]) { if (--depth === 0) return src.slice(t.end, m.index); } else if (!m[2]) depth++; }
  return src.slice(t.end, t.end + Math.min(cap, 1500));
}
const attr = (attrs, re) => attrs.match(new RegExp(`(?:^|\\s)(?::|v-bind:)?(?:${re})\\s*=\\s*(?:"([^"]*)"|'([^']*)'|\\{([^}]*)\\})`));
const classes = attrs => [...attrs.matchAll(/(?:class|className|:class)\s*=\s*(?:"([^"]*)"|'([^']*)'|\{([\s\S]*?)\}(?=\s|\/?$))/g)].map(m => m[1] ?? m[2] ?? m[3] ?? '').join(' ');
const decl = (body, prop) => { const m = body.match(new RegExp(`(?:^|[;{\\s])${prop}\\s*:\\s*([^;]+)`)); return m ? m[1].trim().replace(/\s*!important$/, '') : null; };

/* CSS → flat rules { sels, body, at, media } with nesting resolved, for .css, .scss, .less,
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
        out.push({ sels, sel: sels.join(', '), body: f.body, at: f.at, media: stack.filter(s => /^@media/.test(s.pre)).map(s => s.pre).join(' ') });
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
  for (const m of f.src.matchAll(/\b(?:styled(?:\.\w+|\([^)]*\))(?:\.attrs\([^`]*?\))?|css|createGlobalStyle)\s*`/g)) {
    const s = m.index + m[0].length, e = f.src.indexOf('`', s); if (e < 0) continue;
    const body = f.src.slice(s, e).replace(/\$\{[^}]*\}/g, x => '0'.repeat(x.length));
    const name = f.src.slice(Math.max(0, m.index - 80), m.index).match(/(\w+)\s*=\s*$/)?.[1] ?? '';
    out.push(...parseCss('._{' + body + '}', s - 3, true).map(r => ({ ...r, comp: name, sels: r.sels.map(x => x.replace(/^\._/, '&')), sel: r.sel.replace(/(^|, )\._/g, '$1&') })));
  }
  return f.css = out;
}
const allCss = files.flatMap(f => cssOf(f).map(r => ({ ...r, f })));
const compound = s => s.split(/\s*[\s>+~]\s*/).pop() || '';
const keyTokens = s => [...s.matchAll(/\.[\w-]+|\[role=["']?\w+["']?\]|^\w+|(?<=[\s>+~])\w+/g)].map(m => m[0]);


// ---------- project facts ----------
/* facts are per package (the nearest package.json), so one example in a monorepo that gets it right
   doesn't excuse the others */
const roots = new Map();
const rootOf = file => { let d = path.dirname(path.resolve(file)); const seen = [];
  while (true) { if (roots.has(d)) break; seen.push(d); if (fs.existsSync(path.join(d, 'package.json')) || path.dirname(d) === d) { roots.set(d, d); break; } d = path.dirname(d); }
  const r = roots.get(d); seen.forEach(x => roots.set(x, r)); return r; };
files.forEach(f => f.root = rootOf(f.file));
const fact = test => { const by = new Set(); for (const f of files) if (test(f)) by.add(f.root); return f => by.has(f.root ?? rootOf(f.file)); };
const tw = pkgs.map(p => ({ ...p.dependencies, ...p.devDependencies }.tailwindcss)).find(Boolean);
const prefixPkgs = new Set(pkgs.filter(p => { const d = { ...p.dependencies, ...p.devDependencies };
  return d.autoprefixer || d.tailwindcss || d['lightningcss'] || d['postcss-preset-env'] || d.next || d.vite && d['lightningcss'] || p.browserslist; }).map(p => p.dir));
const prefixed = f => prefixPkgs.has(f.root);
const reducedT = fact(f => /prefers-reduced-transparency/.test(f.src));
const moreContrast = fact(f => /prefers-contrast/.test(f.src));
const reducedM = fact(f => /prefers-reduced-motion|motion-reduce:|motion-safe:|useReducedMotion|reducedMotion/.test(f.src));
const supportsGuard = fact(f => /@supports\s+not\s*\(\s*\(?\s*(-webkit-)?backdrop-filter|@supports\s*\(\s*\(?\s*(-webkit-)?backdrop-filter|supports-\[(-webkit-)?backdrop-filter|supports-backdrop|CSS\.supports\(\s*["'](-webkit-)?backdrop-filter/.test(f.src));
const adaptive = fact(f => /\badapt\(|data-lg-tone|lgTone|elementsFromPoint|getImageData/.test(f.src));

/* how opaque a background is: the most opaque of its colours (a gradient's stops), 1 when it can't tell */
const alphaOf = v => {
  if (v == null) return null;
  if (/^\s*(none|transparent)\s*$/i.test(v)) return 0;
  if (/var\(|currentColor|inherit|url\(/i.test(v) && !/rgba?\(|hsla?\(|#[0-9a-f]{8}\b|transparent/i.test(v)) return 1;
  let best = -1;
  for (const m of v.matchAll(/(rgba?|hsla?|oklch|oklab|lab|lch)\(([^)]*)\)|#([0-9a-f]{8}|[0-9a-f]{4})\b|#([0-9a-f]{6}|[0-9a-f]{3})\b|\btransparent\b|color-mix\([^,]+,[^,]*?(\d+)%\s*,\s*transparent\s*\)/gi)) {
    let a = 1;
    if (m[2] != null) { const parts = m[2].split(/\s*\/\s*|\s*,\s*/); const legacy = /,/.test(m[2]) && parts.length === 4; const slash = /\//.test(m[2]);
      if (slash || legacy) { const s = parts.at(-1).trim(); a = s.endsWith('%') ? parseFloat(s) / 100 : parseFloat(s); } }
    else if (m[3]) a = parseInt(m[3].length === 8 ? m[3].slice(6) : m[3][3].repeat(2), 16) / 255;
    else if (m[5]) a = +m[5] / 100;
    else if (/transparent/i.test(m[0])) a = 0;
    if (!isNaN(a)) best = Math.max(best, a);
  }
  return best < 0 ? 1 : best;
};
const blurPx = v => { const m = v?.match(/blur\(\s*([\d.]+)(px|rem|em)?/); return m ? +m[1] * (m[2] === 'rem' || m[2] === 'em' ? 16 : 1) : 0; };
const TEXTY = /nav|bar|toolbar|header|tab|menu|button|btn|pill|chip|card|panel|popover|dock|sheet|modal|dialog|toast|badge|title|label|caption|tooltip|hud|overlay|dropdown|island|controls?\b/i;
const OVERLAY = /overlay|backdrop|scrim|modal|dialog|drawer|sheet|lightbox|mask|curtain|veil|dim/i;
const PAGEISH = /^(html|body|main|:root|#root|#app|#__next|#__nuxt|\.app|\.App|\.layout|\.page|\.wrapper|\.container|\.site|\.root)$/;

/* glass in CSS: every rule with a backdrop filter that does something */
const glassCss = allCss.filter(r => { const v = decl(r.body, '(?:-webkit-)?backdrop-filter'); return v && !/^\s*(none|initial|unset|inherit)\s*$/.test(v); })
  .map(r => ({ ...r, bf: decl(r.body, 'backdrop-filter') ?? decl(r.body, '-webkit-backdrop-filter'), wk: /-webkit-backdrop-filter\s*:/.test(r.body), std: /(^|[;{\s])backdrop-filter\s*:/.test(r.body) }));
/* glass in markup: Tailwind's backdrop utilities, inline styles, the skill's own class */
const markup = files.filter(f => !f.style && /\.(jsx|tsx|html?|vue|svelte|astro)$/.test(f.ext) || !f.style && /\.(js|ts)$/.test(f.ext) && /<\w[^>]*>[\s\S]*<\/\w+>|\/>/.test(f.src) && /return\s*\(?\s*</.test(f.src));
const TWGLASS = /(?:^|[\s"'`])(?:[\w:-]*:)?backdrop-(?:blur|saturate|brightness|filter)(?:-[\w[\].%/-]+)?(?=[\s"'`]|$)/;
const glassTags = [];
for (const f of markup) for (const m of f.src.matchAll(/<([a-zA-Z][\w.:-]*)\b/g)) {
  const t = tagAt(f.src, m.index), cls = classes(t.attrs).replace(/["'`]/g, ' '), style = attr(t.attrs, 'style');
  const inl = style && /backdrop-?[fF]ilter/.test(style[0]) && !/backdrop-?[fF]ilter\s*:\s*["']?none/.test(style[0]);
  if (TWGLASS.test(' ' + cls + ' ') || inl) glassTags.push({ f, i: m.index, t, cls, inl });
}
/* glass in script: style objects and inline style writes (React, Vue, the DOM) */
const glassJs = [];
for (const f of files.filter(f => !f.style)) for (const m of f.src.matchAll(/\b(?:WebkitBackdropFilter|backdropFilter|webkitBackdropFilter)\s*[:=]\s*([`'"][^`'"]*[`'"]|[^,}\n]+)|setProperty\(\s*["'](?:-webkit-)?backdrop-filter["']\s*,\s*([^)]+)\)/g)) {
  const v = (m[1] ?? m[2] ?? '').trim(); if (/^["'`]?none["'`]?$/.test(v)) continue;
  glassJs.push({ f, i: m.index, v, s: clip(m[0]) });
}
const glassFiles = new Set([...glassCss.map(r => r.f.file), ...glassTags.map(g => g.f.file), ...glassJs.map(g => g.f.file)]);
const usesGlass = fact(f => glassFiles.has(f.file));
const twAlpha = cls => {
  if (/(?:^|\s)bg-transparent(?=\s|$)/.test(cls)) return 0;
  const m = [...cls.matchAll(/(?:^|\s)(?:[\w-]+:)*bg-(?:white|black|(?:[a-z]+-\d{2,3})|background|card|popover|muted|primary|secondary|\[[^\]]+\])\/(\[?[\d.]+%?\]?)/g)].filter(x => !/(hover|focus|active|group-hover|supports-\[[^\]]*\]|supports-[\w-]+|dark):/.test(x[0]));
  if (m.length) { const v = m.at(-1)[1].replace(/[[\]]/g, ''); return v.endsWith('%') ? parseFloat(v) / 100 : +v > 1 ? +v / 100 : +v; }
  if (/(?:^|\s)bg-opacity-(\d+)/.test(cls)) return +cls.match(/bg-opacity-(\d+)/)[1] / 100;
  if (/(?:^|\s)bg-[\w[\]#-]+/.test(cls.replace(/(?:^|\s)(?:[\w-]+:)+bg-\S+/g, ''))) return 1;
  return null;
};
const textIn = (f, t) => inner(f.src, t, 4000).replace(/<[^>]*>|\{[^}]*\}/g, ' ').replace(/&\w+;/g, 'x').replace(/\s+/g, '');

// ---------- findings ----------
const found = [];
const add = (rule, f, idx, sure, snippet, msg) => { if (!f.own) found.push({ rule, file: f.file, line: idx < 0 ? 0 : lineAt(f, idx), sure, snippet: clip(snippet), msg }); };

// 1. contrast: translucent glass whose text has nothing to stand on
if (on('contrast')) {
  for (const r of glassCss) {
    if (r.media && /prefers-reduced-transparency|prefers-contrast|forced-colors/.test(r.media)) continue;
    const bg = decl(r.body, 'background-color') ?? decl(r.body, 'background'), a = alphaOf(bg ?? 'transparent');
    const texty = TEXTY.test(r.sel) || /(^|[;{\s])(color|font(-size|-weight)?)\s*:/.test(r.body), shadow = /text-shadow/.test(r.body);
    if (a == null || a >= .3 || !texty || shadow) continue;
    if (OVERLAY.test(r.sel) && !/menu|popover|toast|tooltip|dropdown/i.test(r.sel)) continue;
    const sure = a < .12 && !adaptive(r.f);
    add('contrast', r.f, r.at, sure, `${r.sel} { backdrop-filter: ${r.bf}; background: ${bg ?? 'none'} }`, `${a === 0 ? 'no tint at all' : `a ${Math.round(a * 100)}% tint`} under its text: over a bright photo white text disappears, over a dark one dark text does, and the blur only softens the problem. Size the tint for 4.5:1 against the worst backdrop (tintFor() in the runtime), switch light and dark glass with what's behind (adapt()), or give the text its own legibility layer.`);
  }
  for (const g of glassTags) {
    const a = twAlpha(g.cls); if (a == null || a >= .3) continue;
    const txt = textIn(g.f, g.t); if (txt.length < 2) continue;
    const white = /(?:^|\s)text-white(?=\s|$)/.test(g.cls) && /bg-white\//.test(g.cls);
    add('contrast', g.f, g.i, (a < .12 || white) && !adaptive(g.f), `<${g.t.name} class="${clip(g.cls)}">`, `${white ? 'white text on white glass at ' + Math.round(a * 100) + '%' : a === 0 ? 'glass with no tint behind its text' : `a ${Math.round(a * 100)}% tint behind its text`}: readable over the hero you designed it on, not over the photo that scrolls under it next. Raise the tint until the text holds 4.5:1 over the worst content behind it, or adapt the tone to what's behind (adapt() in the runtime).`);
  }
}

// 2. huge-area: backdrop filters on whole pages and full-screen layers
if (on('huge-area')) {
  for (const r of glassCss) {
    const page = r.sels.some(s => PAGEISH.test(compound(s).replace(/:[\w-]+(\(.*\))?$/, '')));
    const full = /position\s*:\s*fixed/.test(r.body) && (/(^|[;{\s])inset\s*:\s*0(px)?\s*(;|$)/.test(r.body) || /width\s*:\s*100(vw|%)/.test(r.body) && /height\s*:\s*100(vh|dvh|svh|%)/.test(r.body) || /top\s*:\s*0/.test(r.body) && /bottom\s*:\s*0/.test(r.body) && /left\s*:\s*0/.test(r.body) && /right\s*:\s*0/.test(r.body))
      || /min-height\s*:\s*100(vh|dvh|svh)/.test(r.body) || /height\s*:\s*100(vh|dvh|svh)/.test(r.body) && /width\s*:\s*100(vw|%)/.test(r.body);
    const big = blurPx(r.bf);
    if (page || full) {
      const scrim = OVERLAY.test(r.sel);
      add('huge-area', r.f, r.at, !scrim, `${r.sel} { backdrop-filter: ${r.bf} }`, scrim
        ? `a full-screen ${big ? big + ' px ' : ''}blur behind a modal re-renders the whole viewport every frame something moves under it (video, a scrolling page, the opening animation), which drops frames on phones. A dim (rgb(0 0 0 / .4)) reads the same; if it must blur, keep it ≤ 8 px and never animate the radius.`
        : `the backdrop filter covers the whole viewport: every scroll and every animation re-filters about two million pixels a frame (three times with a chromatic edge), and it's the first thing to stutter on a phone. Glass belongs on small floating surfaces (bars, buttons, menus): keep each under ~15% of the screen and all of it under ~35%.`);
    } else if (big > 40) add('huge-area', r.f, r.at, false, `${r.sel} { backdrop-filter: ${r.bf} }`, `a ${big} px blur samples a ${2 * big + 1} px wide neighbourhood for every pixel: past ~20 px it costs more and looks like fog, not glass. Keep the frost at 2–20 px and let the tint do the rest.`);
  }
  for (const g of glassTags) {
    const full = /(?:^|\s)fixed(?=\s)/.test(g.cls) && /(?:^|\s)inset-0(?=\s|$)/.test(g.cls) || /(?:^|\s)(min-)?h-(screen|dvh|svh)(?=\s|$)/.test(g.cls) && /(?:^|\s)w-(screen|full)(?=\s|$)/.test(g.cls) || /^(body|html|main)$/.test(g.t.name);
    if (!full) continue;
    const scrim = OVERLAY.test(g.cls) || /Overlay|Backdrop|Dialog|Modal|Sheet|Drawer/.test(g.t.name) || textIn(g.f, g.t).length < 2;
    add('huge-area', g.f, g.i, !scrim, `<${g.t.name} class="${clip(g.cls)}">`, scrim
      ? 'a full-screen blur behind an overlay: it re-filters the whole viewport each frame anything moves behind it. A dim (bg-black/40) reads the same at a fraction of the cost; if it must blur, backdrop-blur-sm and nothing animated under it.'
      : 'glass across the whole screen: every scroll re-filters the full viewport. Put the material on the floating surfaces (bars, buttons, menus) and keep the page itself opaque.');
  }
}

// 3. fallback: url() refraction with no blur under it, no prefix, no plan for browsers without backdrop-filter
if (on('fallback')) {
  for (const r of glassCss) {
    if (/url\(/.test(r.bf)) {
      const sibling = glassCss.some(o => o !== r && o.f === r.f && o.sels.some(s => r.sels.includes(s)) && !/url\(/.test(o.bf));
      if (!/blur\(/.test(r.bf) && !sibling && !supportsGuard(r.f))
        add('fallback', r.f, r.at, true, `${r.sel} { backdrop-filter: ${r.bf} }`, 'url() filters in backdrop-filter only render in Chromium: Safari and Firefox parse the rule and draw nothing, so the "glass" is a transparent box with text floating on the content. Keep a blur() + saturate() rule as the default and add the url() only where it renders (the runtime switches it on per engine).');
    }
    if (r.std && !r.wk && !prefixed(r.f) && !/url\(/.test(r.bf))
      add('fallback', r.f, r.at, false, `${r.sel} { backdrop-filter: ${r.bf} }`, 'no -webkit-backdrop-filter: Safari before 18 (iOS 17 and older) only reads the prefixed property, so there the glass is see-through. Add the prefixed line, or an autoprefixer step.');
  }
  for (const g of glassJs) if (/url\(/.test(g.v) && !/blur\(/.test(g.v) && !supportsGuard(g.f) && !/userAgent|isChrome|chromium|isSafari|isFirefox|supports\(/i.test(g.f.src))
    add('fallback', g.f, g.i, true, g.s, 'a url() backdrop filter set from script with no blur() beside it and no engine check: only Chromium renders it, so Safari and Firefox get a see-through box. Set blur() + saturate() as the default and add the url() only where it renders.');
  const seen = new Set();
  for (const r of glassCss) {
    const bg = decl(r.body, 'background-color') ?? decl(r.body, 'background'), a = alphaOf(bg ?? 'transparent');
    if (a == null || a >= .6 || supportsGuard(r.f) || seen.has(r.f.file)) continue; seen.add(r.f.file);
    add('fallback', r.f, r.at, false, `${r.sel} { background: ${bg ?? 'none'} }`, `where backdrop-filter is missing or off (old WebViews, some embedded and enterprise browsers, Firefox before 103), this ${Math.round(a * 100)}% tint is all there is between the text and the content. Add @supports not ((backdrop-filter: blur(1px)) or (-webkit-backdrop-filter: blur(1px))) { … } with an opaque background.`);
  }
  for (const g of glassTags) {
    const a = twAlpha(g.cls); if (a == null || a >= .6 || supportsGuard(g.f) || /supports-/.test(g.cls) || seen.has(g.f.file)) continue; seen.add(g.f.file);
    add('fallback', g.f, g.i, false, `<${g.t.name} class="${clip(g.cls)}">`, `a ${Math.round(a * 100)}% background with nothing for browsers that can't blur: make the opaque version the default and thin it only where the blur exists, as in bg-background/95 supports-[backdrop-filter]:bg-background/60.`);
  }
}

// 4. reduced-transparency: glass with no answer for people who turned transparency off
if (on('reduced-transparency')) {
  const done = new Set();
  const first = [...glassCss.map(r => ({ f: r.f, i: r.at, s: `${r.sel} { backdrop-filter: ${r.bf} }` })), ...glassTags.map(g => ({ f: g.f, i: g.i, s: `<${g.t.name} class="${clip(g.cls)}">` })), ...glassJs.map(g => ({ f: g.f, i: g.i, s: g.s }))]
    .filter(x => !x.f.own).sort((a, b) => a.f.file.localeCompare(b.f.file) || a.i - b.i);
  for (const x of first) {
    if (done.has(x.f.root) || reducedT(x.f)) continue; done.add(x.f.root);
    add('reduced-transparency', x.f, x.i, true, x.s, `this package uses glass and never checks prefers-reduced-transparency: people who turn on Reduce transparency (Windows, and macOS/iOS where the browser passes it on) still get see-through bars over busy content. Add @media (prefers-reduced-transparency: reduce) { … } with an opaque background and no backdrop-filter${moreContrast(x.f) ? '' : ', and the same under prefers-contrast: more'}.`);
  }
}

// 5. motion: highlights that follow the pointer or the tilt and ignore reduced motion, tilt that never asks iOS
if (on('motion')) for (const f of files.filter(f => !f.style && !f.own)) {
  const tilt = f.src.match(/addEventListener\(\s*["']deviceorientation["']|ondeviceorientation\s*=/);
  if (tilt && !/requestPermission/.test(f.src))
    add('motion', f, tilt.index, true, tilt[0], 'deviceorientation never fires on iOS Safari until the page calls DeviceOrientationEvent.requestPermission() from a tap: the tilt-driven highlight is frozen on every iPhone. Ask from a user gesture (light.request() in the runtime) and fall back to a fixed light.');
  const mv = f.src.match(/addEventListener\(\s*["'](pointermove|mousemove|deviceorientation)["'][\s\S]{0,600}?(setProperty\(\s*["']--[\w-]*(light|spec|glare|shine|highlight|angle|tilt|sheen|mouse|pointer|x|y)[\w-]*["']|style\.(background|transform)\s*=)/);
  if (mv && (usesGlass(f) || /glass|glare|shine|specular|sheen/i.test(f.src)) && !reducedM(f))
    add('motion', f, mv.index, false, mv[0].slice(0, 60), `the highlight follows the ${mv[1] === 'deviceorientation' ? 'tilt' : 'pointer'} with no prefers-reduced-motion check: for people who asked for less motion, a light sweeping across every bar is exactly what they turned off. Fix it at one angle under reduced motion (the runtime does), and ease it (a ~90 ms follow) instead of jumping to each event.`);
}

// 6. animated-blur: the blur radius itself animates
if (on('animated-blur')) {
  for (const r of allCss) {
    if (r.f.own) continue;
    const tr = decl(r.body, 'transition') ?? decl(r.body, 'transition-property');
    const isGlass = glassCss.some(g => g.f === r.f && g.sels.some(s => r.sels.includes(s)));
    if (tr && /backdrop-filter/.test(tr)) add('animated-blur', r.f, r.at, false, `${r.sel} { transition: ${tr} }`, 'the blur radius transitions: every frame re-renders the filter at a new radius over the whole box (it stutters in Safari, and Chrome can\'t cache it). Fade a layer that is already blurred (opacity), and keep the radius fixed.');
    else if (tr && isGlass && /(^|[\s,])all\b/.test(tr)) add('animated-blur', r.f, r.at, false, `${r.sel} { transition: ${tr} }`, 'transition: all on glass also animates backdrop-filter whenever a state changes it (hover, open, scrolled). Name the properties that should move (background-color, color, transform, opacity).');
  }
  for (const f of files.filter(f => !f.own)) for (const m of f.src.matchAll(/@(?:-webkit-)?keyframes\s+([\w-]+)\s*\{/g)) {
    const body = f.src.slice(m.index, m.index + 1500); const end = body.search(/\}\s*\}/); const kf = end > 0 ? body.slice(0, end) : body;
    if (/backdrop-filter\s*:/.test(kf)) add('animated-blur', f, m.index, /infinite/.test(f.src.match(new RegExp(`animation[^;]*\\b${m[1]}\\b[^;]*`))?.[0] ?? ''), `@keyframes ${m[1]} { … backdrop-filter … }`, 'a keyframe animation changes the backdrop filter: each frame re-filters everything behind the glass. Animate opacity or transform of a pre-blurred layer instead.');
  }
  for (const g of glassTags) {
    const m = g.cls.match(/(?:^|\s)transition-all(?=\s|$)/);
    if (m) add('animated-blur', g.f, g.i, false, `<${g.t.name} class="${clip(g.cls)}">`, 'transition-all on glass animates its backdrop blur too when a variant changes it (hover:backdrop-blur-lg, a scrolled state). Use transition-colors, or list the properties.');
  }
}

// 7. glass-on-glass: a backdrop filter inside another
if (on('glass-on-glass')) {
  for (const r of glassCss) for (const s of r.sels) {
    const parts = s.split(/\s*[\s>]\s*/).filter(Boolean); if (parts.length < 2) continue;
    const anc = parts.slice(0, -1);
    const outer = glassCss.find(o => o !== r && o.f.root === r.f.root && o.sels.some(os => anc.includes(compound(os))));
    if (outer) { add('glass-on-glass', r.f, r.at, false, `${s} inside ${compound(outer.sels.find(os => anc.includes(compound(os))))}`, 'glass inside glass: in Chrome the outer one is a backdrop root, so the inner glass only sees the outer glass\'s own tint, not the page (it looks flat or empty); everywhere it doubles the cost. Draw the inner selection as a fill (a translucent background, .lg-fill), not a second backdrop filter.'); break; }
  }
  for (const g of glassTags) {
    const body = inner(g.f.src, g.t, 6000);
    const nested = body.match(/<[a-zA-Z][\w.:-]*\b[^>]*?(?:class|className)\s*=\s*\{?["'`][^"'`]*\bbackdrop-(?:blur|filter|saturate)/);
    if (nested) add('glass-on-glass', g.f, g.i + (g.t.end - g.i) + body.indexOf(nested[0]), true, clip(nested[0]), 'a backdrop blur inside a backdrop blur: the inner one can only sample the outer glass (Chrome treats the outer as a backdrop root), so it shows a flat tint instead of the page, at double the cost. Make the inner element a plain translucent fill.');
  }
}

// 8. backdrop-root: glass inside a parent that fades, filters or masks it (it sees nothing behind)
if (on('backdrop-root')) for (const f of markup) {
  if (f.own) continue;
  for (const m of f.src.matchAll(/<([a-zA-Z][\w.:-]*)\b/g)) {
    const t = tagAt(f.src, m.index), cls = classes(t.attrs), style = attr(t.attrs, 'style')?.[0] ?? '';
    const fades = /(?:^|\s)(opacity-(?:[0-9]{1,2})|blur(?:-\w+)?|filter|mix-blend-[\w-]+|mask-[\w-]+)(?=\s|$)/.exec(' ' + cls.replace(/["'`?:{}]/g, ' ').replace(/(?:[\w-]+:)+\S+/g, '') + ' ')
      || /opacity\s*:\s*0?\.\d|filter\s*:\s*\w/.exec(style) || (/^motion\./.test(t.name) && /initial\s*=\s*\{\{[^}]*opacity\s*:\s*0/.test(t.attrs) ? ['initial={{ opacity: 0 }}'] : null);
    if (!fades || TWGLASS.test(' ' + cls + ' ')) continue;
    const body = inner(f.src, t, 6000);
    const g = body.match(/<[a-zA-Z][\w.:-]*\b[^>]*?(?:class|className)\s*=\s*\{?["'`][^"'`]*\bbackdrop-(?:blur|filter|saturate)/);
    if (g) add('backdrop-root', f, m.index, false, `<${t.name} ${fades[0].trim()}> … ${clip(g[0]).slice(0, 30)}`, `the glass sits inside an element with ${fades[0].trim()}: that parent becomes a backdrop root, so while it's faded (or filtered) the glass inside sees only the parent's own content, not the page, and pops into blur when the fade ends. Fade the glass itself, or animate transform/clip on the parent instead.`);
  }
}

// 9. fake-refraction: turbulence noise sold as glass, or a bend on the element's own content
if (on('fake-refraction')) for (const f of files.filter(f => !f.own)) {
  for (const m of f.src.matchAll(/<filter\b[^>]*\bid\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/filter>/g)) {
    const [, id, body] = m;
    if (!/feDisplacementMap/i.test(body)) continue;
    const used = new RegExp(`(backdrop-filter|filter)\\s*:\\s*url\\(\\s*['"]?#${id.replace(/[-$]/g, '\\$&')}`).exec(files.map(x => x.src).join('\n'));
    if (/feTurbulence/i.test(body)) add('fake-refraction', f, m.index, /glass|liquid|lens|refract/i.test(id + (used?.[0] ?? '')), `<filter id="${id}"> feTurbulence → feDisplacementMap`, 'turbulence noise as the displacement map: it wobbles everything behind it (text included) the same way everywhere, and nothing bends at the edge, which is where glass bends. Build the map from the shape: the distance to the edge, through a bezel profile and Snell\'s law (the runtime does this from shape, radius and depth).');
    else if (used && used[1] === 'filter') add('fake-refraction', f, m.index, true, `filter: url(#${id})`, 'the displacement is on filter, not backdrop-filter, so it bends the element\'s own content: its label and icons wobble and the page behind stays straight. Glass bends what\'s behind it: put the url() on backdrop-filter and keep the content crisp on top.');
  }
}

// ---------- report ----------
const sure = found.filter(x => x.sure).length, unsure = found.filter(x => !x.sure).length;
const anyUrl = glassCss.some(r => /url\(/.test(r.bf)) || glassJs.some(g => /url\(/.test(g.v)), anyRT = files.some(reducedT);
if (opt.json) {
  console.log(JSON.stringify({ files: files.length, withGlass: glassFiles.size, glassRules: glassCss.length, glassElements: glassTags.length, glassScripts: glassJs.length, refraction: anyUrl, reducedTransparency: anyRT, tailwind: tw || null, findings: found }, null, 2));
} else {
  console.log(`Scanned ${files.length} files, ${glassFiles.size} with glass (${glassCss.length} backdrop-filter rules, ${glassTags.length} elements, ${glassJs.length} from script).  url() refraction: ${anyUrl ? 'yes' : 'no'} · reduced transparency handled: ${anyRT ? 'yes' : 'no'}${tw ? ` · Tailwind: ${tw}` : ''}\n`);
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
