#!/usr/bin/env node
// check-canvas-navigation.mjs — find the canvases that navigate like a prototype: wheel zoom that
// isn't anchored to the cursor (the point under it slides away), wheel handlers with no ctrlKey
// check (a trackpad pinch pans the board or zooms the whole page; a two-finger scroll zooms), no
// Safari gesture events, the non-standard mousewheel event, wheel and touch listeners whose preventDefault() is silently ignored because
// they're passive (window, document and body listeners in Chrome, React's onWheel), non-passive
// listeners that never prevent anything, a permanent will-change: transform on a zoomed layer (text
// blurs when you zoom in) or a transform written straight from the event with no frame batching,
// pan surfaces with no touch-action, zoom with no limits, wheel zoom with no keyboard zoom, and
// zoom done with CSS zoom.
//
// Zero dependencies. Heuristic, not a parser: treat the output as a first pass that a human
// (or Claude) confirms in context.
//
//   node check-canvas-navigation.mjs [dirs…] [--only rule,rule] [--json] [--check] [--all]
//
// --only    run some rules: zoom-anchor, pinch, passive, will-change, touch-action, zoom-limits,
//           keyboard, css-zoom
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
const RULES = ['zoom-anchor', 'pinch', 'passive', 'will-change', 'touch-action', 'zoom-limits', 'keyboard', 'css-zoom'];
const on = r => !opt.only || opt.only.has(r);

// ---------- file walk ----------
const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'build', '.next', 'out', 'coverage', 'vendor', '.svelte-kit',
  '.nuxt', '.turbo', '.cache', '.output', '.vercel', '__snapshots__', '__tests__', '__mocks__', 'storybook-static', 'fixtures',
  'test', 'tests', 'e2e', 'cypress', 'playwright']);
const CODE = new Set(['.html', '.htm', '.jsx', '.tsx', '.js', '.ts', '.mjs', '.cjs', '.vue', '.svelte', '.astro']);
const STYLE = new Set(['.css', '.scss', '.less', '.pcss']);
const files = [];
function walk(p, top) {
  let st; try { st = fs.statSync(p); } catch { return; }
  if (st.isDirectory()) {
    const b = path.basename(p);
    if (!top && (SKIP_DIRS.has(b) || b.startsWith('.'))) return;
    for (const f of fs.readdirSync(p)) walk(path.join(p, f));
    return;
  }
  const ext = path.extname(p).toLowerCase(), base = path.basename(p);
  if (!CODE.has(ext) && !STYLE.has(ext)) return;
  if (/\.min\.|\.d\.ts$|\.test\.|\.spec\.|\.stories\.|^canvas-navigation\.(js|css)$|^check-canvas-navigation\.mjs$/.test(base)) return;
  let src; try { src = fs.readFileSync(p, 'utf8'); } catch { return; }
  if (src.length > 800_000 || src.split('\n', 5).some(l => l.length > 3000)) return;   // bundles, minified
  files.push({ file: p, ext, src, style: STYLE.has(ext) });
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
  return src.slice(i + 1, i + 4000);
}
/* split a call's argument text at top-level commas */
function args(s) {
  const out = []; let d = 0, cur = '', q = null;
  for (let k = 0; k < s.length; k++) {
    const c = s[k];
    if (q) { cur += c; if (c === '\\') { cur += s[++k] ?? ''; continue; } if (c === q) q = null; continue; }
    if (c === '"' || c === "'" || c === '`') { q = c; cur += c; continue; }
    if ('([{'.includes(c)) d++; if (')]}'.includes(c)) d--;
    if (c === ',' && !d) { out.push(cur.trim()); cur = ''; } else cur += c;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}
/* the body of a handler expression: an inline function, a named function in the same file, or a
   method in a file named after the expression's path (this.wheel.handle → App.wheel.ts) */
function bodyOf(f, expr) {
  const own = bodyIn(f, expr); if (own || !/\./.test(expr)) return own;
  const parts = expr.replace(/^this\./, '').split('.').slice(0, -1).filter(p => p.length > 2);
  for (const g of files) if (g !== f && !g.style && parts.some(p => path.basename(g.file).toLowerCase().includes(p.toLowerCase()))) { const b = bodyIn(g, expr); if (b) return b; }
  return '';
}
function bodyIn(f, expr, depth = 0) {
  expr = expr.trim().replace(/^(?:async\s+)?/, '').replace(/\.bind\([^)]*\)$/, '').replace(/^this\./, '').replace(/^useCallback\(/, '');
  if (/^(function\b|\(|[\w$]+\s*=>)/.test(expr)) {
    const arrow = expr.indexOf('=>'), brace = expr.indexOf('{');
    if (arrow >= 0 && (brace < 0 || brace > arrow)) { const after = expr.slice(arrow + 2).trim(); return after.startsWith('{') ? balanced(after, 0) : after; }
    return brace >= 0 ? balanced(expr, brace) : expr;
  }
  const name = expr.match(/^[\w$.]+/)?.[0]?.split('.').pop(); if (!name) return '';
  const re = new RegExp(`(?:function\\s+${name}\\s*\\(|(?:const|let|var)\\s+${name}\\s*=\\s*(?:useCallback\\(\\s*)?(?:async\\s*)?(?:function\\s*)?\\([^)]*\\)\\s*(?::\\s*[\\w<>\\[\\]|. ]+)?\\s*=?>?|(?:const|let|var)\\s+${name}\\s*=\\s*(?:async\\s*)?[\\w$]+\\s*=>|^\\s*(?:private\\s+|public\\s+|protected\\s+)?(?:async\\s+)?${name}\\s*\\([^)]*\\)\\s*(?::\\s*[\\w<>\\[\\]|. ]+)?\\s*|${name}\\s*:\\s*(?:async\\s*)?(?:function\\s*)?\\([^)]*\\)\\s*=?>?|\\.${name}\\s*=\\s*(?:async\\s*)?function\\s*\\w*\\s*\\([^)]*\\)\\s*)`, 'm');
  let m = f.src.match(re);
  if (!m) {   // class fields and wrapped handlers: name = withBatchedUpdates((event) => { … }), name = throttle(function (e) { … })
    const k = f.src.search(new RegExp(`(?:^|[\\s;{.])(?:private\\s+|public\\s+|protected\\s+|readonly\\s+|static\\s+)*${name}\\s*=(?!=)`));
    if (k < 0) return '';
    const win = f.src.slice(k, k + 400);
    const alias = win.match(/^[^=]*=\s*(?:this\.|self\.|that\.)?([\w$]+)\.bind\(/);      // this._wheel = this.onWheel.bind(this)
    if (alias && alias[1] !== name && depth < 3) return bodyIn(f, alias[1], depth + 1);
    const j = win.search(/=>\s*\{|\)\s*\{/);
    return j < 0 ? win : balanced(f.src, k + win.indexOf('{', j));
  }
  const b = f.src.indexOf('{', m.index + m[0].length - 1);
  if (b < 0 || b - (m.index + m[0].length) > 40) { const rest = f.src.slice(m.index + m[0].length, m.index + m[0].length + 400); return rest.split('\n')[0]; }
  return balanced(f.src, b);
}

/* CSS → flat rules { sel, body, at } for .css/.scss/.less and <style> blocks (nesting flattened loosely) */
function cssRules(f) {
  if (f.css) return f.css;
  const out = [], chunks = f.style ? [[f.src, 0]] : [...f.src.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/gi)].map(m => [m[1], m.index + m[0].indexOf(m[1])]);
  for (const [text, off] of chunks) {
    const t = text.replace(/\/\*[\s\S]*?\*\//g, m => m.replace(/[^\n]/g, ' '));
    const re = /([^{};]+)\{([^{}]*)\}/g; let m;
    while ((m = re.exec(t))) out.push({ sel: m[1].trim(), body: m[2], at: off + m.index });
  }
  return f.css = out;
}

// ---------- what each file does ----------
const LIBS = [
  ['d3-zoom', /from\s+['"]d3(-zoom)?['"]|require\(['"]d3(-zoom)?['"]\)|\bd3\.zoom\(|\bzoom\(\)\s*\.scaleExtent/],
  ['@xyflow / reactflow', /from\s+['"](@xyflow\/\w+|reactflow|react-flow-renderer)['"]/],
  ['react-zoom-pan-pinch', /from\s+['"]react-zoom-pan-pinch['"]/],
  ['panzoom', /from\s+['"](@panzoom\/panzoom|panzoom)['"]|require\(['"](@panzoom\/panzoom|panzoom)['"]\)/],
  ['tldraw', /from\s+['"](tldraw|@tldraw\/\w+)['"]/],
  ['excalidraw', /from\s+['"]@excalidraw\/excalidraw['"]/],
  ['pixi-viewport', /from\s+['"]pixi-viewport['"]/],
  ['use-gesture', /from\s+['"]@use-gesture\/\w+['"]/],
  ['canvas-navigation', /canvas-navigation(\.js)?['"]/],
];
const libsUsed = new Set();
const ZOOMWORD = /\b(zoom|scale|zoomLevel|zoomFactor|camera\.z|viewport\.z|k)\b\s*(\*=|\/=|=(?!=)|\+=|-=)|\bset(Zoom|Scale|Camera|Viewport|Transform)\s*\(|\bzoom(In|Out|To|By|At)?\s*\(|\bscale\s*\(\s*[^)]*\bdelta|Math\.(exp|pow)\([^)]*delta|delta[XY]?\s*[*/]\s*[\d.]+[^;\n]*\b(zoom|scale)/i;
const PANWORD = /\b(pan|offset|translate|scroll|camera|viewport|origin|position|pos|tx|ty|x|y)\w*\s*(\+=|-=)\s*[^;\n]*delta[XY]|\bset(Pan|Offset|Position|Camera|Viewport|Translate)\s*\([^)]*delta[XY]|\bpanBy\s*\(|\bscroll(By|To)?\s*\([^)]*delta/i;
const ANCHOR = /\.(clientX|clientY|offsetX|offsetY|pageX|pageY|layerX|layerY)\b|\b(getPointerPosition|pointer(Pos|Position)?|mouse(Pos|Position|X|Y)|cursor(Pos|Position|X|Y)?|zoomAt|zoomToPoint|zoomTo\w*Point|anchor|getBoundingClientRect|toWorld|screenToWorld|clientToWorld)\b/;
const CLAMP = /Math\.(min|max)\s*\(|\bclamp\w*\s*\(|\b(min|max)(Zoom|Scale)\b|\bZOOM_(MIN|MAX)\b|\b(MIN|MAX)_(ZOOM|SCALE)\b|scaleExtent|\blimits?\b/i;

const found = [];
const add = (rule, f, idx, sure, snippet, msg) => found.push({ rule, file: f.file, line: idx < 0 ? 0 : lineAt(f, idx), sure, snippet: clip(snippet), msg });

/* every wheel / touch / gesture listener: where, on what, its handler body and its options */
const listeners = [];
for (const f of files) {
  if (f.style) continue;
  for (const l of LIBS) if (l[1].test(f.src)) (f.libs ??= []).push(l[0]), libsUsed.add(l[0]);
  for (const m of f.src.matchAll(/([\w$.\]\)]+)?\s*\.\s*addEventListener\s*\(/g)) {
    const a = args(balanced(f.src, m.index + m[0].length - 1));
    const konst = a[0]?.match(/^[\w$]+\.(WHEEL|MOUSE_WHEEL|TOUCH_START|TOUCH_MOVE|GESTURE_START|GESTURE_CHANGE|GESTURE_END)$/i)?.[1];   // EVENT.WHEEL
    const type = a[0]?.match(/^['"`](\w+)['"`]$/)?.[1] ?? konst?.toLowerCase().replace(/_/g, '').replace('mousewheel', 'wheel'); if (!type) continue;
    if (!/^(wheel|mousewheel|DOMMouseScroll|touchstart|touchmove|gesturestart|gesturechange|gestureend)$/.test(type)) continue;
    const target = (m[1] || '').replace(/\?$/, '');
    listeners.push({ f, idx: m.index, kind: 'dom', type, target, handler: a[1] ?? '', options: a.slice(2).join(','), body: bodyOf(f, a[1] ?? ''), snippet: f.src.slice(m.index, m.index + 90) });
  }
  for (const m of f.src.matchAll(/(?<![.\w$])addEventListener\s*\(/g)) {     // a helper: addEventListener(target, type, handler, options)
    const a = args(balanced(f.src, m.index + m[0].length - 1)); if (a.length < 3) continue;
    const konst = a[1]?.match(/^[\w$]+\.(WHEEL|TOUCH_START|TOUCH_MOVE|GESTURE_START|GESTURE_CHANGE|GESTURE_END)$/i)?.[1];
    const type = a[1]?.match(/^['"`](\w+)['"`]$/)?.[1] ?? konst?.toLowerCase().replace(/_/g, '');
    if (!type || !/^(wheel|mousewheel|touchstart|touchmove|gesturestart|gesturechange|gestureend)$/.test(type)) continue;
    listeners.push({ f, idx: m.index, kind: 'dom', type, target: a[0].replace(/\.current$/, ''), handler: a[2], options: a.slice(3).join(','), body: bodyOf(f, a[2]), snippet: f.src.slice(m.index, m.index + 90) });
  }
  for (const m of f.src.matchAll(/\bon(Wheel|TouchStart|TouchMove)(Capture)?\s*=\s*\{/g)) {
    const expr = balanced(f.src, m.index + m[0].length - 1);
    listeners.push({ f, idx: m.index, kind: 'react', type: m[1].toLowerCase().replace('touch', 'touch'), target: 'react', handler: expr, options: '', body: bodyOf(f, expr), snippet: f.src.slice(m.index, m.index + 90) });
  }
  for (const m of f.src.matchAll(/(?:@|v-on:)(wheel|touchmove|touchstart)((?:\.\w+)*)\s*=\s*"([^"]*)"/g))
    listeners.push({ f, idx: m.index, kind: 'vue', type: m[1], target: 'vue', handler: m[3], options: m[2], body: bodyOf(f, m[3]) || m[3], snippet: m[0] });
  for (const m of f.src.matchAll(/\bon:(wheel|touchmove|touchstart)((?:\|\w+)*)\s*=\s*\{/g)) {
    const expr = balanced(f.src, m.index + m[0].length - 1);
    listeners.push({ f, idx: m.index, kind: 'svelte', type: m[1], target: 'svelte', handler: expr, options: m[2], body: bodyOf(f, expr), snippet: f.src.slice(m.index, m.index + 90) });
  }
  for (const m of f.src.matchAll(/\bon(wheel|mousewheel)\s*=\s*(?:function\s*\([^)]*\)\s*\{|\(?\w*\)?\s*=>)/g))
    listeners.push({ f, idx: m.index, kind: 'prop', type: 'wheel', target: 'prop', handler: '', options: '', body: f.src.slice(m.index, m.index + 1500), snippet: f.src.slice(m.index, m.index + 90) });
}
const wheels = listeners.filter(l => /wheel|DOMMouseScroll/.test(l.type));
const navFiles = new Set(wheels.filter(l => ZOOMWORD.test(l.body) || PANWORD.test(l.body)).map(l => l.f.file));
const pinchAt = wheels.find(l => /\bctrlKey\b|\bmetaKey\b/.test(l.body));
const pinchAnywhere = !!pinchAt || files.some(f => /\bctrlKey\b/.test(f.src) && /wheel/i.test(f.src));
const gestureAnywhere = listeners.some(l => /^gesture/.test(l.type)) || files.some(f => /['"]gesture(start|change)['"]|ongesturechange|GestureEvent/.test(f.src));
const touchActionAnywhere = files.some(f => /touch-action\s*:\s*(none|pan-|pinch-zoom|manipulation)|touchAction\s*:\s*['"`](none|pan-|pinch-zoom|manipulation)|\btouch-(none|pan-[xy]|pinch-zoom|manipulation)\b/.test(f.src));
const keyZoomAnywhere = files.some(f => /key\s*===?\s*['"](\+|=|-)['"]|['"](Equal|Minus|NumpadAdd|NumpadSubtract)['"]|case\s+['"](\+|=|-)['"]|zoomIn\s*\(|zoom_?in/i.test(f.src) && /key(down|Down|press)|hotkey|useHotkeys|Mousetrap|tinykeys/.test(f.src));
const libFile = f => (f.libs ?? []).some(n => n !== 'use-gesture');
const limitsAnywhere = files.some(f => /\b(MIN|MAX)_(ZOOM|SCALE)\b|\b(min|max)(Zoom|Scale)\s*[:=]|scaleExtent\(/.test(f.src));

// ---------- rules ----------
const seen = new Set();
for (const l of wheels) {
  const { f, body } = l;
  const key = f.file + '|' + l.handler.trim() + '|' + l.target;   // the same handler added in three places is one finding
  if (l.handler.trim() && seen.has(key)) continue; seen.add(key);
  const prevents = /preventDefault\s*\(/.test(body) || /\.prevent\b|\|preventDefault/.test(l.options);
  const zooms = ZOOMWORD.test(body), pans = PANWORD.test(body), pinchy = /\bctrlKey\b|\bmetaKey\b/.test(body);
  const globalTarget = /^(window|document|document\.body|document\.documentElement|globalThis|self|body|this\.document)$/.test(l.target) || l.kind === 'dom' && !l.target;
  const passiveFalse = /passive\s*:\s*false/.test(l.options), passiveTrue = /passive\s*:\s*true|\.passive\b|\|passive\b/.test(l.options);

  /* passive: a preventDefault() the browser ignores */
  if (on('passive') && prevents) {
    if (l.kind === 'react')
      add('passive', f, l.idx, true, l.snippet, "React attaches onWheel as a passive listener (17+), so preventDefault() here is ignored: a pinch zooms the whole page and the board scrolls with it. Add a native listener in an effect: el.addEventListener('wheel', fn, { passive: false }).");
    else if (l.kind === 'dom' && globalTarget && !passiveFalse)
      add('passive', f, l.idx, true, l.snippet, `a ${l.type} listener on ${l.target || 'the global scope'} is passive by default in Chrome and Edge, so its preventDefault() does nothing (the page zooms on pinch). Listen on the canvas element with { passive: false }.`);
    else if (passiveTrue)
      add('passive', f, l.idx, true, l.snippet, 'declared passive and calls preventDefault(): the browser ignores it. Use { passive: false } on the canvas element only.');
  }
  if (on('passive') && l.kind === 'dom' && passiveFalse && !prevents && body)
    add('passive', f, l.idx, false, l.snippet, 'non-passive but never calls preventDefault(): every scroll on the page waits for this handler for nothing. Drop passive: false, or prevent the default where the canvas takes the gesture.');
  if (on('pinch') && /^(mousewheel|DOMMouseScroll)$/.test(l.type) || on('pinch') && /\bwheelDelta[XY]?\b/.test(body) && !/\bdelta[XY]\b/.test(body))
    add('pinch', f, l.idx, false, l.snippet, `${/^(mousewheel|DOMMouseScroll)$/.test(l.type) ? `'${l.type}'` : 'wheelDelta'} is non-standard: Firefox never fires mousewheel, and wheelDelta's units differ per browser and device. Listen for 'wheel' and read deltaX, deltaY, deltaMode and ctrlKey.`);
  if (libFile(f)) continue;     // the library handles anchors, pinch and limits; only the listener itself is ours

  /* pinch: no ctrlKey check */
  if (on('pinch') && (zooms || pans) && !pinchy) {
    if (zooms && !pans)
      add('pinch', f, l.idx, true, l.snippet, 'every wheel event zooms and ctrlKey is never read: on a trackpad a two-finger scroll zooms instead of panning, and a pinch can\'t be told apart. Zoom when e.ctrlKey (pinch, or Ctrl + wheel), pan by deltaX/deltaY otherwise.');
    else if (pans && !zooms)
      add('pinch', f, l.idx, true, l.snippet, 'the wheel pans and ctrlKey is never read: a trackpad pinch arrives as a wheel event with ctrlKey and a deltaY, so it pans the board (or the browser zooms the page). Zoom on e.ctrlKey around the cursor: z · e^(−deltaY · 0.01).');
    else add('pinch', f, l.idx, false, l.snippet, 'zooms and pans from the wheel without reading ctrlKey: check that a trackpad pinch zooms and a two-finger scroll pans.');
  }
  /* zoom-anchor: zoom changes, no pointer position */
  if (on('zoom-anchor') && zooms && !ANCHOR.test(body))
    add('zoom-anchor', f, l.idx, true, l.snippet, 'the zoom changes without the pointer\'s position, so it scales around the origin or the centre and the thing under the cursor slides away. Keep the world point under the cursor fixed: x\' = px − (px − x) · z\'/z (same for y).');
  else if (on('zoom-anchor') && zooms && /\b(clientX|clientY)\b/.test(body) && !/getBoundingClientRect|offsetLeft|offsetTop|\brect\b|\bbounds\b|left\b|offsetX/.test(body + f.src.slice(Math.max(0, l.idx - 1500), l.idx)))
    add('zoom-anchor', f, l.idx, false, l.snippet, 'anchors on clientX/clientY without subtracting the canvas\'s own position (getBoundingClientRect): the anchor is off by the canvas\'s offset unless it fills the window from 0,0.');
  /* zoom-limits */
  if (on('zoom-limits') && zooms && !CLAMP.test(body) && !limitsAnywhere)
    add('zoom-limits', f, l.idx, false, l.snippet, 'the zoom has no visible limits here: a long pinch reaches 0.001% or 10⁶%, where nothing renders and there is no way back. Clamp to a range (10%–800% is a good default) with a rubber band past it.');
  /* will-change / batching: the transform is written straight from the event */
  if (on('will-change') && zooms && /\.style\.(transform|scale|zoom)\s*=|style\.setProperty\(\s*['"]transform|setAttribute\(\s*['"]transform/.test(body) && !/requestAnimationFrame|\brAF\b|scheduleRender|requestRender|\bschedule\w*\(|invalidate\(/.test(body))
    add('will-change', f, l.idx, false, l.snippet, 'writes the transform inside the wheel handler: trackpads send 60–120 events a second, often several per frame. Accumulate the change and write the transform once per requestAnimationFrame.');
}

/* Safari: a ctrlKey pinch handled, no gesture events anywhere */
if (on('pinch') && pinchAnywhere && !gestureAnywhere && !libsUsed.size) {
  const f = pinchAt?.f ?? files.find(f => /\bctrlKey\b/.test(f.src) && /wheel/i.test(f.src));
  const i = pinchAt ? pinchAt.idx : f.src.search(/\bctrlKey\b/);
  add('pinch', f, i, false, pinchAt ? pinchAt.snippet : f.src.slice(i, i + 60), 'pinch is read from ctrlKey wheel events only: Safari on macOS sends a trackpad pinch as gesturestart / gesturechange (e.scale) instead. preventDefault() gesturestart and zoom from e.scale, or the page zooms in Safari.');
}

/* will-change: permanent on a zoomed layer */
const zoomTransform = /scale\(\s*\$\{|scale\(\s*['"]?\s*\+|scale\(\s*\w*(zoom|scale|\.z|\.k)\b|translate[^`'"]*scale\(|matrix\(\s*\$\{|setTransform|zoomTransform/i;
const projectZooms = files.some(f => !f.style && zoomTransform.test(f.src)) || navFiles.size > 0;
for (const f of files) {
  if (!on('will-change') || !projectZooms) break;
  for (const r of cssRules(f)) {
    if (/will-change\s*:\s*[^;]*\btransform\b/.test(r.body) && /(canvas|board|world|stage|scene|viewport|zoom|pan|camera|layer|content|map|workspace|artboard|diagram|graph)/i.test(r.sel))
      add('will-change', f, r.at, false, `${r.sel} { will-change: transform }`, 'a permanent will-change: transform on what looks like the zoomed layer: the browser keeps the bitmap it rasterised at the first zoom and scales it, so text and lines blur when you zoom in. Set it while the camera moves and remove it about 150 ms after it stops.');
  }
  if (f.style) continue;
  for (const m of f.src.matchAll(/willChange\s*[:=]\s*['"`]transform['"`]|will-change\s*:\s*transform/g)) {
    const near = f.src.slice(Math.max(0, m.index - 400), m.index + 400);
    if (zoomTransform.test(near) && !/willChange\s*[:=]\s*(['"`]{2}|['"`]auto['"`]|\w+\s*\?|null|undefined)|will-change['"]?\s*,\s*['"]auto|removeProperty\(\s*['"]will-change/.test(f.src) && !/<style|\.css['"]/.test(near))
      add('will-change', f, m.index, true, near.slice(380, 480), 'will-change: transform set permanently next to a zoom transform: the layer is rasterised once and scaled after, so text is blurry at every zoom but the first. Toggle it: on while moving, off ~150 ms after.');
  }
}

/* touch-action: pointer or touch panning with nothing to stop the browser's own pan and pinch */
if (on('touch-action') && !touchActionAnywhere) {
  for (const f of files) {
    if (f.style || libFile(f)) continue;
    const m = f.src.match(/addEventListener\(\s*['"](pointermove|touchmove)['"]|onPointerMove\s*=|onTouchMove\s*=/);
    if (m && /pan|translate|offset|camera|viewport|drag/i.test(f.src) && (navFiles.has(f.file) || /\bscale\b|\bzoom\b/i.test(f.src)))
      add('touch-action', f, m.index, false, m[0], 'pans or pinches with pointer or touch events, and no touch-action is set anywhere: on a phone or tablet the browser takes the gesture first (it scrolls or zooms the page). Put touch-action: none on the canvas viewport.');
  }
}

/* keyboard: wheel zoom with no keyboard zoom */
if (on('keyboard') && navFiles.size && !keyZoomAnywhere && !libsUsed.size) {
  const l = wheels.find(l => navFiles.has(l.f.file) && ZOOMWORD.test(l.body));
  if (l) add('keyboard', l.f, l.idx, false, l.snippet, 'zoom is wheel-only: nothing handles + / − (and 0, Shift+1 to fit), so keyboard and mouse-without-wheel users can\'t zoom, and there is no way back to the whole board. Add the keys, and a visible zoom control.');
}

/* css-zoom: the camera done with the zoom property */
for (const f of files) {
  if (!on('css-zoom')) break;
  for (const r of cssRules(f)) if (/(^|[;\s])zoom\s*:\s*var\(/.test(r.body)) add('css-zoom', f, r.at, false, `${r.sel} { zoom: var(…) }`, 'the camera zooms with the CSS zoom property: every change relayouts the whole board and moves the anchor. Use transform: translate(x, y) scale(z) from the top-left corner.');
  if (f.style) continue;
  for (const m of f.src.matchAll(/\.style\.zoom\s*=|style\.setProperty\(\s*['"]zoom['"]|style\s*=\s*\{\{[^}]*?\bzoom\s*:|style\s*=\s*["'`][^"'`]*?\bzoom\s*:\s*[{$]/g))
    add('css-zoom', f, m.index, false, f.src.slice(m.index, m.index + 70), 'the camera zooms with the CSS zoom property: every change relayouts the whole board and moves the anchor. Use transform: translate(x, y) scale(z) from the top-left corner.');
}

// ---------- report ----------
const sure = found.filter(x => x.sure).length, unsure = found.filter(x => !x.sure).length;
if (opt.json) {
  console.log(JSON.stringify({ files: files.length, wheelListeners: wheels.length, canvases: navFiles.size, ctrlKeyPinch: pinchAnywhere, gestureEvents: gestureAnywhere, touchAction: touchActionAnywhere, libraries: [...libsUsed], findings: found }, null, 2));
} else {
  console.log(`Scanned ${files.length} files, ${wheels.length} wheel listener${wheels.length === 1 ? '' : 's'}, ${navFiles.size} navigating a canvas.  ctrlKey pinch: ${pinchAnywhere ? 'yes' : 'no'} · Safari gesture events: ${gestureAnywhere ? 'yes' : 'no'} · touch-action: ${touchActionAnywhere ? 'yes' : 'no'}${libsUsed.size ? ` · libraries: ${[...libsUsed].join(', ')}` : ''}\n`);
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
