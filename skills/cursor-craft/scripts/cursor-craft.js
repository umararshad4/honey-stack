// cursor-craft.js — a pointer that answers the interface: an iPadOS-style adaptive cursor that is an
// 18 px dot over nothing, leans toward a button as it comes near, morphs into the button's own shape
// (its size, its radius) as a soft highlight that follows the pointer a little while the button's
// content follows half as much, becomes an I-beam as tall as the line of text under it and slides
// from line to line, and becomes a tool (pen, pencil, crop, grab, grabbing, move, zoom, eyedropper,
// crosshair) on a canvas with its hotspot exactly on the pointer. Every change is a morph from where
// the shape was; the position itself is never smoothed, so it never lags. Pair it with
// cursor-craft.css. Zero dependencies.
//
//   import { cursor } from "./cursor-craft.js";
//   const c = cursor();                                   adaptive cursor on fine pointers only; no-op on touch
//   <button data-cursor>…</button>                        highlight (buttons, [role=button] and small links do it by default)
//   <article data-cursor="text">…</article>               I-beam that matches the line under it
//   <canvas data-cursor="pen">…</canvas>                  a tool cursor, hotspot on the tip
//   <div data-cursor="system">…</div>                     the system cursor, untouched (resize handles, maps, embeds)
//   cursor({ root: hero, magnet: .18, lift: .1, attract: 10, trail: true })   scoped, stronger, with a short trail
//   el.style.cursor = await toolCursor("pen")             a native tool cursor (the OS draws it: zero lag), 1x and 2x
//
// The drawn cursor lives in one fixed, pointer-events: none layer, moved with transform only, written
// in the pointermove handler itself. Shapes ease on a critically damped spring (no overshoot) by
// animating the difference between where the shape was and where it should be, never the position.
// Target rects are cached and refreshed on scroll and resize, never read per move. The system cursor
// is hidden only while the layer runs (a class the script adds), only under (hover: hover) and
// (pointer: fine), and comes back in fields, embeds, [data-cursor=system], forced colors, on touch,
// pen and keyboard use, and when the script fails. Under prefers-reduced-motion shapes change at
// once, content doesn't move and there is no trail.
//
// For a cover or a test, cursor({ clock: "manual" }) adds no listeners: call c.move(x, y), c.press(on)
// and c.frame(ms) yourself, on any clock, and every frame is deterministic.

export const SPRING = { stiffness: 520, damping: 46 };        // ζ ≈ 1.0: settles in about 280 ms, never past its target
export const SIZES = { dot: 18, beam: 2, reach: 36, attract: 10, magnet: .18, lift: .1, maxHighlight: [320, 72] };
export const ALPHA = { dot: .3, hover: .08, press: .13, beam: .8 };
export const TRAIL = { life: 110, max: 8 };
const FIELDS = "input:not([type=checkbox],[type=radio],[type=range],[type=button],[type=submit],[type=reset],[type=color],[type=file]),textarea,select,[contenteditable=''],[contenteditable=true],[contenteditable=plaintext-only],iframe,embed,object,video[controls],audio[controls]";
const SYSTEM = `[data-cursor=system],[data-cursor=system] *,${FIELDS}`;
const AUTO = "button,[role=button],[role=tab],[role=menuitem],[role=option],[role=switch],[role=checkbox],summary,a[href],label[for]";
const DISABLED = ":disabled,[aria-disabled=true],[inert],[inert] *";
const reduced = () => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
export const fine = () => typeof matchMedia === "function" && matchMedia("(hover: hover) and (pointer: fine)").matches && !matchMedia("(forced-colors: active)").matches;

/* Tool glyphs on a 24 px grid: a white body with an ink outline and a white halo, readable on any
   canvas, photo or theme. hot is the hotspot, the pixel that acts (the pen's tip, the crop's corner). */
const HALO = (d, fill = "none") => `<path d="${d}" fill="none" stroke="#fff" stroke-width="4.2" stroke-linecap="round" stroke-linejoin="round"/><path d="${d}" fill="${fill}" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>`;
const NIB = "M3.2 20.8 4.4 13.3 12.9 6.6 17.4 11.1 10.7 19.6Z", NIBCAP = "M12.9 6.6 15.3 4.2a1.2 1.2 0 0 1 1.7 0l2.8 2.8a1.2 1.2 0 0 1 0 1.7l-2.4 2.4";
export const TOOLS = {
  pen: { hot: [3.2, 20.8], fallback: "crosshair", svg: HALO(NIB, "#fff") + HALO(NIBCAP, "#fff") + `<path d="M3.4 20.6 9.2 14.8" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/><circle cx="10.1" cy="13.9" r="1.35" fill="currentColor"/>` },
  pencil: { hot: [3.2, 20.8], fallback: "crosshair", svg: HALO("M3.2 20.8 4.3 16.4 15.9 4.8a2 2 0 0 1 2.8 0l.5.5a2 2 0 0 1 0 2.8L7.6 19.7Z", "#fff") + HALO("M14.2 6.5 17.5 9.8") },
  crop: { hot: [7, 17], fallback: "crosshair", svg: HALO("M7 2.5V15a2 2 0 0 0 2 2h12.5") + HALO("M2.5 7H15a2 2 0 0 1 2 2v12.5") },
  crosshair: { hot: [12, 12], fallback: "crosshair", svg: HALO("M12 3v6.5M12 14.5V21M3 12h6.5M14.5 12H21") },
  grab: { hot: [12, 11], fallback: "grab", svg: HALO("M8.2 12.6V6.4a1.5 1.5 0 0 1 3 0v4.9V4.8a1.5 1.5 0 0 1 3 0v6.5V6a1.5 1.5 0 0 1 3 0v5.9-3.1a1.5 1.5 0 0 1 3 0v5.6a7 7 0 0 1-7 7h-1.3a6 6 0 0 1-4.6-2.1l-3.6-4.2a1.6 1.6 0 0 1 2.3-2.2Z", "#fff") },
  grabbing: { hot: [12, 12], fallback: "grabbing", svg: HALO("M7.8 11.4V10a1.5 1.5 0 0 1 3 0v.9-1.7a1.5 1.5 0 0 1 3 0v1.6-1a1.5 1.5 0 0 1 3 0v1.3a1.5 1.5 0 0 1 3 0v3a6.6 6.6 0 0 1-6.6 6.6h-1.8a5.9 5.9 0 0 1-5.9-5.9v-1.4a1.5 1.5 0 0 1 2.3-1.1Z", "#fff") + `<path d="M10.8 11v1.6M13.8 10.9v1.7M16.8 11.4v1.4" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/>` },
  move: { hot: [12, 12], fallback: "move", svg: HALO("M12 3v18M3 12h18M9.2 5.8 12 3l2.8 2.8M9.2 18.2 12 21l2.8-2.8M5.8 9.2 3 12l2.8 2.8M18.2 9.2 21 12l-2.8 2.8") },
  zoom: { hot: [10, 10], fallback: "zoom-in", svg: HALO("M10 16.5a6.5 6.5 0 1 0 0-13 6.5 6.5 0 0 0 0 13Z", "#fff") + HALO("M14.8 14.8 20.5 20.5M7.2 10h5.6M10 7.2v5.6") },
  eyedropper: { hot: [3.5, 20.5], fallback: "crosshair", svg: HALO("M3.5 20.5 4.3 17.2 13 8.5 15.5 11 6.8 19.7Z", "#fff") + HALO("M12 7.5 15 4.5a2.1 2.1 0 0 1 3 3l-3 3 1 1-1.5 1.5-5-5L11 6.5Z", "currentColor") },
};

/* A native tool cursor, drawn by the OS: no lag at all, because the browser never paints it. The SVG
   glyph is rasterized to 1x and 2x PNGs (SVG cursors are blurry on retina in Chrome), hotspot in 1x
   pixels, with the keyword fallback the CSS cursor property requires. Keep it ≤ 32 px: larger images
   are ignored on some platforms. */
const cache = new Map();
export async function toolCursor(name, { size = 24, ink = "#1d1d1f" } = {}) {
  const t = TOOLS[name]; if (!t) throw new Error(`cursor-craft: no tool "${name}"`);
  const key = `${name}|${size}|${ink}`; if (cache.has(key)) return cache.get(key);
  const k = size / 24, svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 24 24" color="${ink}">${t.svg}</svg>`;
  const url = `data:image/svg+xml,${encodeURIComponent(svg)}`, hot = t.hot.map(v => Math.round(v * k)).join(" ");
  let value = `url("${url}") ${hot}, ${t.fallback}`;
  try {
    const img = new Image(); img.src = url; await img.decode();
    const png = s => { const c = document.createElement("canvas"); c.width = c.height = size * s; c.getContext("2d").drawImage(img, 0, 0, size * s, size * s); return c.toDataURL("image/png"); };
    value = `image-set(url("${png(1)}") 1x, url("${png(2)}") 2x) ${hot}, url("${url}") ${hot}, ${t.fallback}`;
    if (typeof CSS !== "undefined" && !CSS.supports("cursor", value)) value = `-webkit-image-set(url("${png(1)}") 1x, url("${png(2)}") 2x) ${hot}, url("${url}") ${hot}, ${t.fallback}`;
    if (typeof CSS !== "undefined" && !CSS.supports("cursor", value)) value = `url("${url}") ${hot}, ${t.fallback}`;
  } catch {}
  cache.set(key, value); return value;
}

/* a critically damped spring on a small vector: the shape's offset from its goal, decaying to 0 */
const KEYS = ["x", "y", "w", "h", "r", "a", "g"];
function step(s, dt, { stiffness, damping }) {
  for (let left = dt; left > 0; left -= 1 / 240) {
    const h = Math.min(1 / 240, left);
    for (const k of KEYS) { s.v[k] += (-stiffness * s.d[k] - damping * s.v[k]) * h; s.d[k] += s.v[k] * h; }
  }
  let done = true;
  for (const k of KEYS) if (Math.abs(s.d[k]) > (k === "a" || k === "g" ? .002 : .02) || Math.abs(s.v[k]) > .5) done = false;
  if (done) for (const k of KEYS) s.d[k] = s.v[k] = 0;
  return !done;
}
const zero = () => Object.fromEntries(KEYS.map(k => [k, 0]));
const radius = (cs, w, h) => { const v = cs.borderTopLeftRadius || "0"; const n = parseFloat(v) || 0; return Math.min(v.endsWith("%") ? n / 100 * Math.min(w, h) : n, Math.min(w, h) / 2); };
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

const STYLE = `.cc-layer{position:fixed;left:0;top:0;width:0;height:0;pointer-events:none;z-index:2147483646;contain:layout style}
.cc-layer.cc-in{position:absolute}
.cc-cursor{position:absolute;left:0;top:0;width:0;height:0;will-change:transform;pointer-events:none}
.cc-shape{position:absolute;left:0;top:0;background:var(--cc-ink,currentColor);contain:strict;will-change:transform,opacity}
.cc-tool{position:absolute;left:0;top:0;width:var(--cc-tool,24px);height:var(--cc-tool,24px);overflow:visible;color:var(--cc-tool-ink,#1d1d1f);transform-origin:var(--cc-hx) var(--cc-hy);filter:drop-shadow(0 1px 1.5px rgb(0 0 0/.28))}
.cc-trail{position:absolute;left:0;top:0;width:1px;height:1px;overflow:visible;pointer-events:none}
.cc-trail line{stroke:var(--cc-ink,currentColor);stroke-linecap:round}`;
let styled;
function css() {
  if (styled || typeof document === "undefined") return;
  styled = document.createElement("style"); styled.dataset.cursorCraft = ""; styled.textContent = STYLE; document.head.prepend(styled);
}

export function cursor(opts = {}) {
  const o = { root: document.documentElement, container: null, size: SIZES.dot, magnet: SIZES.magnet, lift: SIZES.lift, attract: SIZES.attract,
    reach: SIZES.reach, pad: 0, spring: SPRING, auto: true, trail: false, clock: "raf", system: "", maxHighlight: SIZES.maxHighlight, ...opts };
  const manual = o.clock === "manual";
  if (!manual && !fine()) return { active: false, move() {}, press() {}, frame() {}, refresh() {}, hide() {}, show() {}, destroy() {}, get state() { return { mode: "system" }; } };
  css();
  const root = o.root == null || o.root === document ? document.documentElement : o.root, doc = root.ownerDocument;
  const container = o.container || (root === doc.documentElement ? doc.body : root), local = container !== doc.body;
  const spring = o.spring, trailOpt = o.trail && (o.trail === true ? TRAIL : { ...TRAIL, ...o.trail });
  const layer = doc.createElement("div"); layer.className = "cc-layer" + (local ? " cc-in" : ""); layer.setAttribute("aria-hidden", "true");
  layer.innerHTML = `${trailOpt ? '<svg class="cc-trail"></svg>' : ""}<div class="cc-cursor"><div class="cc-shape"></div><svg class="cc-tool" viewBox="0 0 24 24"></svg></div>`;
  container.append(layer);
  const el = layer.querySelector(".cc-cursor"), shape = layer.querySelector(".cc-shape"), glyph = layer.querySelector(".cc-tool"), trailEl = layer.querySelector(".cc-trail");
  root.classList.add("cc-on");

  // geometry: everything in the container's own CSS px (the page may be zoomed or scaled around it)
  let origin = { x: 0, y: 0, k: 1 };
  const measureOrigin = () => {
    if (!local) { origin = { x: 0, y: 0, k: 1 }; return; }
    const r = container.getBoundingClientRect(), k = container.offsetWidth ? r.width / container.offsetWidth : 1;
    origin = { x: r.left + container.clientLeft * k, y: r.top + container.clientTop * k, k };
  };
  const toLocal = (x, y) => [(x - origin.x) / origin.k, (y - origin.y) / origin.k];
  const rects = new Map();                            // target → its rect without our own shift, cached
  const shift = new Map();                            // target → [x, y] applied to the target itself (its rect ignores it)
  const off = new Map();                              // target → [x, y] applied to its content
  const rectOf = t => {
    if (rects.has(t)) return rects.get(t);
    const r = t.getBoundingClientRect(), [sx, sy] = shift.get(t) || [0, 0], k = origin.k, [x, y] = toLocal(r.left, r.top);
    const cs = getComputedStyle(t), w = r.width / k, h = r.height / k;
    const v = { x: x - sx, y: y - sy, w, h, r: radius(cs, w, h) };
    rects.set(t, v); return v;
  };
  let near = null;                                     // highlight targets in the root, for the lean
  const targets = () => near ??= [...root.querySelectorAll(o.auto ? `[data-cursor=""],[data-cursor=highlight],${AUTO}` : `[data-cursor=""],[data-cursor=highlight]`)].filter(t => kind(t)?.mode === "highlight");
  const refresh = () => { rects.clear(); near = null; measureOrigin(); };

  /* what the pointer is over: one hit test per move, against the real hit area, so the drawn cursor
     and the click always agree (the highlight never shows on what a click wouldn't reach) */
  function kind(t) {
    if (!t || !root.contains(t)) return { mode: "outside" };
    if (t.closest(SYSTEM + (o.system ? "," + o.system : ""))) return { mode: "system" };
    const tagged = t.closest("[data-cursor]"), auto = o.auto && t.closest(AUTO);
    const host = tagged && (!auto || tagged.contains(auto) || !auto.contains(tagged)) ? tagged : auto;
    if (!host || !root.contains(host)) return { mode: "dot" };
    const v = host.getAttribute("data-cursor");
    if (v === "text") return { mode: "text", target: host };
    if (v && TOOLS[v]) return { mode: "tool", target: host, tool: v };
    if (v === "dot" || v === "none") return { mode: "dot" };
    if (host.matches(DISABLED) || host.closest("[inert]")) return { mode: "dot" };
    if (v == null) {                                   // auto: compact controls only; inline links and big cards keep the dot
      const cs = getComputedStyle(host), r = host.getBoundingClientRect(), k = origin.k;
      if (cs.display === "inline" || r.width / k > o.maxHighlight[0] || r.height / k > o.maxHighlight[1]) return { mode: "dot" };
    }
    return { mode: "highlight", target: host };
  }

  // state
  const S = { d: zero(), v: zero() };                  // the spring: offset of the drawn shape from its goal
  let p = null, down = false, held = null, hidden = false, cur = { mode: "dot" }, key = "", last = null, lastT = null, hp = new Map(), hist = [], toolName = "";
  const theme = () => { const cs = getComputedStyle(container); const n = (v, d) => { const f = parseFloat(cs.getPropertyValue(v)); return Number.isFinite(f) ? f : d; };
    return { dot: n("--cc-dot", ALPHA.dot), hover: n("--cc-hover", ALPHA.hover), press: n("--cc-press", ALPHA.press), beam: n("--cc-beam", ALPHA.beam) }; };
  let A = theme();

  function goal() {
    const [x, y] = p, m = cur.mode;
    if (m === "highlight") {
      const r = rectOf(cur.target), cx = r.x + r.w / 2, cy = r.y + r.h / 2, pad = +(cur.target.dataset.cursorPad ?? o.pad);
      const mx = reduced() ? 0 : clamp((x - cx) * o.magnet, -Math.min(8, r.w * .15), Math.min(8, r.w * .15));
      const my = reduced() ? 0 : clamp((y - cy) * o.magnet, -Math.min(8, r.h * .15), Math.min(8, r.h * .15));
      return { x: cx + mx, y: cy + my, w: r.w + 2 * pad, h: r.h + 2 * pad, r: r.r + pad, a: down ? A.press : A.hover, g: 0, key: "h", lean: [mx, my] };
    }
    if (m === "text") {
      let h = 0, cy = y, line = 0;
      const range = doc.caretRangeFromPoint?.(...client(x, y)), pos = !range && doc.caretPositionFromPoint?.(...client(x, y));
      const rr = range || (pos && (() => { const q = doc.createRange(); q.setStart(pos.offsetNode, pos.offset); return q; })());
      const box = rr && root.contains(rr.startContainer) && [...rr.getClientRects()].find(b => b.height) || null;
      if (box) { h = box.height / origin.k; cy = toLocal(0, box.top)[1] + h / 2; line = Math.round(cy); }
      else {                                            // no caret box (an empty line, an image): the element's own line height
        const cs = getComputedStyle(cur.target), fs = parseFloat(cs.fontSize) || 16;
        h = Math.round(fs * 1.2); const lh = parseFloat(cs.lineHeight) || fs * 1.2, r = rectOf(cur.target), top = r.y + (parseFloat(cs.paddingTop) || 0);
        line = Math.max(0, Math.floor((y - top) / lh)); cy = top + (line + .5) * lh;
      }
      return { x, y: cy, w: SIZES.beam, h, r: SIZES.beam / 2, a: A.beam, g: 0, key: "t" + line };
    }
    if (m === "tool") return { x, y, w: 4, h: 4, r: 2, a: 0, g: 1, key: "k" + toolName };
    if (m === "system" || m === "outside" || hidden) return { x, y, w: o.size * .5, h: o.size * .5, r: o.size * .25, a: 0, g: 0, key: "s" };
    // the dot: leans toward a nearby button, but never crosses its edge before the pointer does
    let lx = 0, ly = 0;
    if (o.attract && !reduced()) {
      let best = null;
      for (const t of targets()) {
        const r = rectOf(t), dx = Math.max(r.x - x, 0, x - r.x - r.w), dy = Math.max(r.y - y, 0, y - r.y - r.h), d = Math.hypot(dx, dy);
        if (d > 0 && d < o.reach && (!best || d < best.d)) best = { d, cx: r.x + r.w / 2, cy: r.y + r.h / 2 };
      }
      if (best) {
        const pull = Math.min(o.attract * (1 - best.d / o.reach), .5 * best.d), dx = best.cx - x, dy = best.cy - y, n = Math.hypot(dx, dy) || 1;
        lx = dx / n * pull; ly = dy / n * pull;
      }
    }
    const s = o.size * (down ? .8 : 1);
    return { x: x + lx, y: y + ly, w: s, h: s, r: s / 2, a: A.dot, g: 0, key: "d" };
  }
  const client = (x, y) => [x * origin.k + origin.x, y * origin.k + origin.y];

  function setTool(name) {
    if (name === toolName) return; toolName = name;
    const t = TOOLS[name]; if (!t) { glyph.innerHTML = ""; return; }
    glyph.innerHTML = t.svg;
    glyph.style.setProperty("--cc-hx", t.hot[0] + "px"); glyph.style.setProperty("--cc-hy", t.hot[1] + "px");
    glyph.style.left = -t.hot[0] + "px"; glyph.style.top = -t.hot[1] + "px";      // once per tool change, not per move
  }

  function render(now) {
    if (!p) return false;
    const g = goal();
    if (g.key !== key) {                               // a new shape: carry the drawn one over as the spring's offset
      if (last && key) for (const k of KEYS) S.d[k] = last[k] - g[k];
      key = g.key;
      if (reduced()) for (const k of KEYS) S.d[k] = S.v[k] = 0;
    }
    const dt = lastT == null ? 0 : Math.min(.064, Math.max(0, (now - lastT) / 1000)); lastT = now;
    const moving = dt ? step(S, dt, spring) : KEYS.some(k => S.d[k]);
    const d = { x: g.x + S.d.x, y: g.y + S.d.y, w: Math.max(0, g.w + S.d.w), h: Math.max(0, g.h + S.d.h), r: Math.max(0, g.r + S.d.r), a: clamp(g.a + S.d.a, 0, 1), g: clamp(g.g + S.d.g, 0, 1) };
    // position: transform only. The shape's size changes inside a contain: strict box, which lays out nothing else
    el.style.transform = `translate3d(${d.x.toFixed(2)}px,${d.y.toFixed(2)}px,0)`;
    shape.style.width = d.w.toFixed(2) + "px"; shape.style.height = d.h.toFixed(2) + "px";
    shape.style.transform = `translate(${(-d.w / 2).toFixed(2)}px,${(-d.h / 2).toFixed(2)}px)`;
    shape.style.borderRadius = d.r.toFixed(2) + "px"; shape.style.opacity = d.a.toFixed(3);
    const toolOn = d.g > .001;
    glyph.style.opacity = d.g.toFixed(3); glyph.style.transform = toolOn ? `translate(${(p[0] - d.x).toFixed(2)}px,${(p[1] - d.y).toFixed(2)}px) scale(${(.6 + .4 * d.g).toFixed(3)})` : "scale(.6)";
    glyph.style.visibility = toolOn ? "" : "hidden";
    last = d;
    // the target's content follows the pointer by `lift` (half the highlight's pull), and its hover progress eases
    let busy = moving;
    for (const [t, v] of [...hp]) {
      const on = cur.mode === "highlight" && cur.target === t, goalP = on ? 1 : 0;
      v.u += (-spring.stiffness * (v.p - goalP) - spring.damping * v.u) * dt; v.p += v.u * dt;
      if (Math.abs(v.p - goalP) < .002 && Math.abs(v.u) < .05) { v.p = goalP; v.u = 0; }
      if (reduced()) v.p = goalP;
      const r = rectOf(t), lift = on && !reduced() ? o.lift : 0, cap = (n) => Math.min(4, n * .08);
      const sx = on ? clamp((p[0] - r.x - r.w / 2) * lift, -cap(r.w), cap(r.w)) : 0, sy = on ? clamp((p[1] - r.y - r.h / 2) * lift, -cap(r.h), cap(r.h)) : 0;
      const sh = off.get(t) || [0, 0], ease = on ? 1 : Math.min(1, dt * 14), nx = sh[0] + (sx - sh[0]) * ease, ny = sh[1] + (sy - sh[1]) * ease;
      const content = t.querySelector(":scope > [data-cursor-content]") || t;
      const fx = Math.abs(nx) < .01 && !on ? 0 : nx, fy = Math.abs(ny) < .01 && !on ? 0 : ny;
      content.style.translate = fx || fy ? `${fx.toFixed(2)}px ${fy.toFixed(2)}px` : "";
      off.set(t, [fx, fy]); if (content === t) shift.set(t, [fx, fy]);     // a target that moves itself: its cached rect ignores the move
      t.style.setProperty("--cc-p", v.p.toFixed(3));
      if (!on && v.p === 0 && !fx && !fy) { hp.delete(t); off.delete(t); shift.delete(t); t.style.removeProperty("--cc-p"); t.removeAttribute("data-cursor-hover"); }
      else busy = true;
    }
    // the trail: the last ~110 ms of the dot, tapering and fading; only the dot draws one, and it dies when the pointer stops
    if (trailEl) {
      hist.push({ x: d.x, y: d.y, t: now, on: cur.mode === "dot" && !reduced() && Math.abs(d.w - o.size) < 4 });   // a dot, not a shape still morphing
      while (hist.length && (now - hist[0].t > trailOpt.life || hist.length > trailOpt.max)) hist.shift();
      const pts = hist.filter(h => h.on), n = pts.length;
      let lines = "";
      for (let i = 1; i < n; i++) {
        const a = pts[i - 1], b = pts[i], age = (now - a.t) / trailOpt.life, wgt = (1 - age) * (i / n);
        if (Math.hypot(b.x - a.x, b.y - a.y) < .3) continue;
        lines += `<line x1="${a.x.toFixed(1)}" y1="${a.y.toFixed(1)}" x2="${b.x.toFixed(1)}" y2="${b.y.toFixed(1)}" stroke-width="${(o.size * .85 * wgt).toFixed(2)}" opacity="${(A.dot * .55 * wgt).toFixed(3)}"/>`;
      }
      trailEl.innerHTML = lines; if (n > 1) busy = true;
    }
    return busy;
  }

  function update(x, y) {
    measureOrigin();
    p = toLocal(x, y);
    // a press that started on a tool keeps it until release (a stroke or a drag that leaves the canvas), like pointer capture
    const hit = doc.elementFromPoint(x, y), next = hidden ? { mode: "system" } : held && down ? held : kind(hit);
    if (next.target !== cur.target || next.mode !== cur.mode) {
      if (next.mode === "highlight" && !hp.has(next.target)) { hp.set(next.target, { p: 0, u: 0 }); next.target.setAttribute("data-cursor-hover", ""); }
      cur = next;
    }
    if (cur.mode === "tool") setTool(down && cur.tool === "grab" ? "grabbing" : cur.tool);
    root.classList.toggle("cc-system", cur.mode === "system" || cur.mode === "outside");
  }

  let raf = 0, now = () => performance.now();
  const loop = () => { raf = 0; if (render(now())) raf = requestAnimationFrame(loop); };
  const kick = () => { if (!manual && !raf) raf = requestAnimationFrame(loop); };
  const listeners = [];
  const on = (t, type, fn, opt) => { t.addEventListener(type, fn, opt); listeners.push(() => t.removeEventListener(type, fn, opt)); };
  if (!manual) {
    on(window, "pointermove", e => {
      if (e.pointerType !== "mouse") { if (!hidden) api.hide(); return; }
      if (hidden) api.show();
      update(e.clientX, e.clientY); render(now()); kick();         // written in the event, not a frame later
    }, { passive: true, capture: true });
    on(window, "pointerdown", e => { if (e.pointerType === "mouse") { api.press(true); } }, { capture: true });
    on(window, "pointerup", () => api.press(false), { capture: true });
    on(window, "blur", () => api.press(false));
    on(doc, "pointerout", e => { if (!e.relatedTarget && e.pointerType === "mouse") api.hide(); });   // left the window
    on(window, "keydown", e => { if (!e.metaKey && !e.ctrlKey && e.key !== "Shift" && e.key !== "Alt") api.hide(); }, { capture: true });   // typing: get out of the way, like iPadOS
    on(window, "scroll", () => { rects.clear(); if (p && !hidden) { const [x, y] = client(...p); update(x, y); kick(); } }, { passive: true, capture: true });
    on(window, "resize", refresh);
    const mq = matchMedia("(hover: hover) and (pointer: fine)"), fc = matchMedia("(forced-colors: active)");
    const media = () => { const ok = fine(); root.classList.toggle("cc-on", ok); layer.hidden = !ok; };
    on(mq, "change", media); on(fc, "change", media);
  }

  const api = {
    active: true, layer,
    move(x, y) { if (hidden && manual) hidden = false; update(x, y); if (!manual) { render(now()); kick(); } },
    press(v) {
      down = !!v; held = down && cur.mode === "tool" ? cur : null;
      if (p) { update(...client(...p)); }
      if (!manual) { render(now()); kick(); }
    },
    frame(ms) { return render(ms); },
    refresh,
    hide() { hidden = true; root.classList.add("cc-system"); if (p) update(...client(...p)); kick(); },
    show() { hidden = false; if (p) update(...client(...p)); kick(); },
    get state() { return { mode: cur.mode, target: cur.target || null, tool: cur.mode === "tool" ? toolName : null, drawn: last && { ...last }, pointer: p && [...p] }; },
    destroy() {
      listeners.forEach(f => f()); cancelAnimationFrame(raf); layer.remove(); root.classList.remove("cc-on", "cc-system");
      for (const t of hp.keys()) { (t.querySelector(":scope > [data-cursor-content]") || t).style.translate = ""; t.style.removeProperty("--cc-p"); t.removeAttribute("data-cursor-hover"); }
    },
  };
  measureOrigin();
  return api;
}
