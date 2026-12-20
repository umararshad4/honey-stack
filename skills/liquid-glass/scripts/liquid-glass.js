// liquid-glass.js — a glass material for the web that bends what's behind it instead of only blurring
// it: an SVG displacement map built from the shape's signed distance field and Snell's law, applied as
// a backdrop-filter, with a chromatic edge, a rim highlight that follows the pointer or the device's
// tilt, a tint that adapts to the luminance behind it so text keeps its contrast, and shapes that
// morph (pill → panel) while the refraction follows the edge. Pair it with liquid-glass.css.
// Zero dependencies, any framework (or none).
//
//   import { glass, light, adapt, morph } from "./liquid-glass.js";
//   const bar = glass(tabBar, { bezel: 18, depth: 14 })     refraction where it renders (Chromium), blur elsewhere
//   light(".lg")                                             rim highlight follows the pointer (or the tilt on phones)
//   adapt(tabBar)                                            light or dark glass and a tint just strong enough for 4.5:1
//   morph(button, { width: 320, height: 240, radius: 26 })  the shape grows into a panel; the lens follows each frame
//
// The map is nine tiles (four corners, four edges, a neutral centre), so a resize or a morph only moves
// tiles: nothing is redrawn or decoded per frame. One filter per glass element, in one hidden <svg>.
// Under prefers-reduced-transparency, in forced colors and where backdrop-filter is missing the element
// gets data-lg-mode="solid" and the CSS draws an opaque surface; under prefers-reduced-motion the
// highlight stops following and morphs are instant. Every number below is the skill's default.

export const T = { tone: 280, light: 90, morph: 460, morphBack: 340 };   // ms
export const EASE = { tone: "cubic-bezier(.2,0,0,1)", morph: "cubic-bezier(.32,.72,0,1)", morphBack: "cubic-bezier(.4,0,.2,1)" };
export const DEFAULTS = { bezel: 20, depth: 16, ior: 1.5, blur: 2, saturate: 1.6, chroma: .12, fringe: 1.5, magnify: 1, res: 0, budget: .35 };

const NS = "http://www.w3.org/2000/svg";
const mq = q => typeof matchMedia === "function" && matchMedia(q).matches;
const all = new Map();                  // element → controller
let defs, uid = 0;

/* What this browser can draw. Refraction needs url() filters in backdrop-filter, which only
   Chromium renders today (Safari and Firefox parse it and draw nothing), so it is opt-in by engine. */
export function support() {
  const css = typeof CSS !== "undefined" && CSS.supports;
  const backdrop = !!css && (CSS.supports("backdrop-filter", "blur(1px)") || CSS.supports("-webkit-backdrop-filter", "blur(1px)"));
  const chromium = typeof navigator !== "undefined" && !!navigator.userAgentData?.brands?.some(b => /Chromium/i.test(b.brand));
  return {
    backdrop, refraction: backdrop && chromium,
    reducedTransparency: mq("(prefers-reduced-transparency: reduce)"), reducedMotion: mq("(prefers-reduced-motion: reduce)"),
    moreContrast: mq("(prefers-contrast: more)"), forcedColors: mq("(forced-colors: active)"),
    weak: typeof navigator !== "undefined" && ((navigator.hardwareConcurrency || 8) <= 4 || (navigator.deviceMemory || 8) <= 4 || !!navigator.connection?.saveData),
  };
}

/* ---------- the optics ---------- */

/* The bezel's height at t = distance from the edge / bezel width: a convex squircle that rises
   vertically at the edge and meets the flat top with zero slope, so the bend fades out smoothly. */
const height = (t, depth) => depth * Math.pow(1 - Math.pow(1 - t, 4), .25);
const slope = (t, depth, bezel) => { t = Math.min(Math.max(t, 1e-4), 1); return depth / bezel * Math.pow(1 - t, 3) * Math.pow(1 - Math.pow(1 - t, 4), -.75); };

/* How far (px) the ray seen at distance d from the edge travels sideways before it reaches the page:
   it arrives vertically, meets the surface at θi = atan(slope), refracts to θt = asin(sin θi / n), and
   crosses the glass's height h at θi − θt from vertical. Always towards the centre for a convex bezel. */
export function offset(d, { bezel = DEFAULTS.bezel, depth = DEFAULTS.depth, ior = DEFAULTS.ior } = {}) {
  if (d <= 0 || d >= bezel) return 0;
  const t = d / bezel, ti = Math.atan(slope(t, depth, bezel)), tt = Math.asin(Math.sin(ti) / ior);
  return height(t, depth) * Math.tan(ti - tt);
}
/* the bend across the bezel, sampled finely, and its peak (the map is encoded relative to it) */
export function profile(o = {}) {
  const bezel = o.bezel ?? DEFAULTS.bezel, n = 256, at = new Float32Array(n + 1);
  let max = 0;
  for (let i = 0; i <= n; i++) { at[i] = offset(bezel * i / n, o); max = Math.max(max, at[i]); }
  return { bezel, at, max, get: d => d <= 0 || d >= bezel ? 0 : at[Math.round(d / bezel * n)] };
}

/* ---------- the map: nine tiles ---------- */

const tileCache = new Map();
/* Corner tiles are R×R (the arc's centre is the tile's inner corner); edge tiles are 2 px long and
   R deep, stretched along the edge (the field there only depends on the distance to that edge); the
   centre is flat. Channels: R = 128 + 127·dx/max, G = 128 + 127·dy/max, where (dx, dy) is the
   sampling offset in px. feDisplacementMap's scale = 2·max turns them back into pixels. */
function tiles(R, o, res, max) {
  const key = [R, o.bezel, o.depth, o.ior, res, max].map(v => +v.toFixed(3)).join();
  if (tileCache.has(key)) return tileCache.get(key);
  const prof = profile(o), N = Math.max(1, Math.ceil(R * res)), enc = v => Math.max(0, Math.min(255, Math.round(128 + 127 * v / max)));
  const draw = (w, h, fn) => {
    const c = document.createElement("canvas"); c.width = w; c.height = h;
    const x = c.getContext("2d"), img = x.createImageData(w, h);
    for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
      const [dx, dy] = fn((i + .5) / res, (j + .5) / res), k = (j * w + i) * 4;
      img.data[k] = enc(dx); img.data[k + 1] = enc(dy); img.data[k + 2] = 128; img.data[k + 3] = 255;
    }
    x.putImageData(img, 0, 0); return c.toDataURL();
  };
  const r = N / res;   // the tile's size in px (R rounded up to whole map pixels)
  const corner = (cx, cy) => (x, y) => { const vx = cx - x, vy = cy - y, L = Math.hypot(vx, vy); if (!L) return [0, 0]; const m = prof.get(r - L); return [vx / L * m, vy / L * m]; };
  const t = {
    tl: draw(N, N, corner(r, r)), tr: draw(N, N, corner(0, r)), bl: draw(N, N, corner(r, 0)), br: draw(N, N, corner(0, 0)),
    top: draw(2, N, (x, y) => [0, prof.get(y)]), bottom: draw(2, N, (x, y) => [0, -prof.get(r - y)]),
    left: draw(N, 2, x => [prof.get(x), 0]), right: draw(N, 2, x => [-prof.get(r - x), 0]), size: r,
  };
  tileCache.set(key, t); return t;
}
/* the lens: a linear field that samples towards the centre, so the middle magnifies by m */
function lensField(w, h, m, max) {
  const c = document.createElement("canvas"), N = 64; c.width = c.height = N;
  const x = c.getContext("2d"), img = x.createImageData(N, N), k = 1 - 1 / m;
  for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
    const px = ((i + .5) / N - .5) * w, py = ((j + .5) / N - .5) * h, p = (j * N + i) * 4;
    img.data[p] = Math.round(128 - 127 * px * k / max); img.data[p + 1] = Math.round(128 - 127 * py * k / max); img.data[p + 2] = 128; img.data[p + 3] = 255;
  }
  x.putImageData(img, 0, 0); return c.toDataURL();
}

/* ---------- the filter ---------- */

const svg = (name, attrs = {}, parent) => { const n = document.createElementNS(NS, name); for (const k in attrs) n.setAttribute(k, attrs[k]); parent?.append(n); return n; };
function root() {
  if (defs?.isConnected) return defs;
  const s = svg("svg", { width: 0, height: 0, "aria-hidden": "true", style: "position:absolute;width:0;height:0;overflow:hidden;pointer-events:none" });
  defs = svg("defs", {}, s); document.body.append(s); return defs;
}
const SLOTS = ["tl", "tr", "bl", "br", "top", "bottom", "left", "right"];
function build(id, o) {
  const f = svg("filter", { id, x: 0, y: 0, width: 1, height: 1, filterUnits: "userSpaceOnUse", primitiveUnits: "userSpaceOnUse", "color-interpolation-filters": "sRGB" }, root());
  svg("feFlood", { "flood-color": "rgb(128,128,128)", result: "flat" }, f);
  const im = Object.fromEntries(SLOTS.map(s => [s, svg("feImage", { preserveAspectRatio: "none", result: "m-" + s }, f)]));
  const merge = svg("feMerge", { result: "map" }, f);
  for (const s of ["flat", ...SLOTS.map(s => "m-" + s)]) svg("feMergeNode", { in: s }, merge);
  /* frost and vibrancy first, then bend: duplicate the edges so the blur never pulls in transparency */
  svg("feGaussianBlur", { in: "SourceGraphic", stdDeviation: o.blur, edgeMode: "duplicate", result: "soft" }, f);
  svg("feColorMatrix", { in: "soft", type: "saturate", values: o.saturate, result: "vivid" }, f);
  /* the lens magnifies first, in one pass with no fringe; the rim's bend (and its fringe) comes after */
  let lens = null, zoom = null;
  if (o.magnify > 1) {
    lens = svg("feImage", { preserveAspectRatio: "none", x: 0, y: 0, result: "lens" }, f);
    zoom = svg("feDisplacementMap", { in: "vivid", in2: "lens", xChannelSelector: "R", yChannelSelector: "G", result: "zoomed" }, f);
  }
  const src = zoom ? "zoomed" : "vivid";
  const maps = [];
  if (o.chroma > 0) {
    /* red bends least and blue most (dispersion): three displacements, one channel each, added back */
    const ch = ["1 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 1 0", "0 0 0 0 0 0 1 0 0 0 0 0 0 0 0 0 0 0 1 0", "0 0 0 0 0 0 0 0 0 0 0 0 1 0 0 0 0 0 1 0"];
    ch.forEach((values, i) => {
      maps.push([svg("feDisplacementMap", { in: src, in2: "map", xChannelSelector: "R", yChannelSelector: "G", result: "d" + i }, f), i - 1]);
      svg("feColorMatrix", { in: "d" + i, type: "matrix", values, result: "c" + i }, f);
    });
    svg("feBlend", { in: "c0", in2: "c1", mode: "screen", result: "c01" }, f);
    svg("feBlend", { in: "c01", in2: "c2", mode: "screen" }, f);
  } else maps.push([svg("feDisplacementMap", { in: src, in2: "map", xChannelSelector: "R", yChannelSelector: "G" }, f), 0]);
  return { f, im, lens, zoom, maps };
}

const px = v => +(+v).toFixed(2);
function radiusOf(el, w, h) {
  const cs = getComputedStyle(el), r = cs.borderTopLeftRadius;
  const v = r.endsWith("%") ? parseFloat(r) / 100 * Math.min(w, h) : parseFloat(r) || 0;
  return Math.min(v, w / 2, h / 2);
}

/* ---------- glass(el) ---------- */

export function glass(el, opts = {}) {
  if (typeof el === "string") el = document.querySelector(el);
  if (all.has(el)) { all.get(el).set(opts); return all.get(el); }
  const o = { ...DEFAULTS, ...opts }, id = "lg-" + ++uid;
  let parts = null, base = null, frame = 0, mode = "", lastKey = "";
  const env = support();
  if (o.chroma === "auto" || (env.weak && opts.chroma === undefined)) o.chroma = env.weak ? 0 : DEFAULTS.chroma;
  el.classList.add("lg");

  const decide = () => {
    const e = support();
    if (o.mode) return o.mode;                                         // force "refract" | "blur" | "solid"
    if (e.reducedTransparency || e.forcedColors || !e.backdrop) return "solid";
    if (!e.refraction || o.refract === false) return "blur";
    return overBudget(el) ? "blur" : "refract";
  };
  const ctrl = {
    el, id, get mode() { return mode; }, morphing: false,
    /* re-measure and move the tiles; call it after you change the element's size yourself */
    update() {
      mode = decide(); el.dataset.lgMode = mode;
      if (mode !== "refract") { el.style.removeProperty("backdrop-filter"); el.style.removeProperty("-webkit-backdrop-filter"); return ctrl; }
      parts ??= build(id, o);
      const w = el.offsetWidth, h = el.offsetHeight; if (!w || !h) return ctrl;
      const R = Math.max(1, radiusOf(el, w, h)), b = Math.min(o.bezel, R), res = o.res || Math.min(2, Math.max(1, devicePixelRatio || 1));
      /* while morphing, keep the tiles drawn for the starting radius and scale them: no redraws mid-flight */
      if (!ctrl.morphing || !base) {
        const key = [R.toFixed(1), b, o.depth, o.ior, res, o.magnify].join();
        if (key !== lastKey) {
          const max = Math.max(.01, profile({ bezel: b, depth: o.depth, ior: o.ior }).max);
          base = { R, max, t: tiles(R, { bezel: b, depth: o.depth, ior: o.ior }, res, max) };
          for (const s of SLOTS) parts.im[s].setAttribute("href", base.t[s]);
          if (parts.lens) parts.lens.setAttribute("href", lensField(w, h, o.magnify, Math.max(w, h) / 2 * (1 - 1 / o.magnify)));
          lastKey = key;
        }
      }
      const r = base.t.size * (R / base.R), set = (s, x, y, ww, hh) => { const n = parts.im[s]; n.setAttribute("x", px(x)); n.setAttribute("y", px(y)); n.setAttribute("width", px(Math.max(0, ww))); n.setAttribute("height", px(Math.max(0, hh))); };
      set("tl", 0, 0, r, r); set("tr", w - r, 0, r, r); set("bl", 0, h - r, r, r); set("br", w - r, h - r, r, r);
      set("top", r, 0, w - 2 * r, r); set("bottom", r, h - r, w - 2 * r, r); set("left", 0, r, r, h - 2 * r); set("right", w - r, r, r, h - 2 * r);
      for (const s of ["top", "bottom"]) parts.im[s].style.display = w - 2 * r > .5 ? "" : "none";
      for (const s of ["left", "right"]) parts.im[s].style.display = h - 2 * r > .5 ? "" : "none";
      /* the lens field is drawn normalised, so its scale alone keeps the magnification exact at any size (a morphing thumb) */
      if (parts.lens) { parts.lens.setAttribute("width", w); parts.lens.setAttribute("height", h); parts.zoom.setAttribute("scale", px(Math.max(w, h) * (1 - 1 / o.magnify))); }
      parts.f.setAttribute("width", w); parts.f.setAttribute("height", h);
      /* the fringe: red and blue apart by `chroma` of the bend, but never more than `fringe` px */
      const c = Math.min(o.chroma, o.fringe / Math.max(.01, base.max));
      for (const [m, i] of parts.maps) m.setAttribute("scale", px(2 * base.max * (1 + i * c)));
      el.style.setProperty("backdrop-filter", `url(#${id})`);
      el.style.setProperty("-webkit-backdrop-filter", `url(#${id})`);
      return ctrl;
    },
    set(next) { Object.assign(o, next); if (parts && ("chroma" in next || "magnify" in next || "blur" in next || "saturate" in next)) { parts.f.remove(); parts = null; } lastKey = ""; return ctrl.update(); },
    destroy() { ro?.disconnect(); cancelAnimationFrame(frame); parts?.f.remove(); all.delete(el); el.style.removeProperty("backdrop-filter"); el.style.removeProperty("-webkit-backdrop-filter"); delete el.dataset.lgMode; },
    get options() { return { ...o }; },
  };
  all.set(el, ctrl);
  const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(() => { cancelAnimationFrame(frame); frame = requestAnimationFrame(() => ctrl.update()); }) : null;
  ro?.observe(el);
  watchMedia();
  return ctrl.update();
}

/* Performance budget: refraction costs a filter pass over every pixel of the glass, every frame anything
   behind it moves (three passes with the chromatic edge). Past `budget` of the viewport's area, the
   largest glass falls back to the plain blur. */
function overBudget(el) {
  const area = n => { const r = n.getBoundingClientRect(); return r.width * r.height; };   // on screen, after zoom and transforms
  const vw = innerWidth * innerHeight, me = area(el), budget = all.get(el)?.options.budget ?? DEFAULTS.budget;
  if (me > vw * budget) return true;
  let used = 0;
  for (const [n, c] of all) if (n !== el && c.mode === "refract" && n.isConnected) used += area(n);
  return used + me > vw * Math.max(budget, .5);
}
let watching = false;
function watchMedia() {
  if (watching || typeof matchMedia !== "function") return; watching = true;
  for (const q of ["(prefers-reduced-transparency: reduce)", "(forced-colors: active)", "(prefers-reduced-motion: reduce)", "(prefers-contrast: more)"])
    matchMedia(q).addEventListener?.("change", () => all.forEach(c => c.update()));
}

/* ---------- light: the rim highlight ---------- */

const lit = new Map(); let lightOn = false, P = null, tilt = null, raf = 0, prev = 0;
/* Sets --lg-angle (0deg = from above, clockwise, unwrapped so it never spins the long way round) and
   --lg-spec (0–1) on each glass. source: "pointer" follows the pointer, "tilt" the device's
   orientation, "auto" pointer on hover-capable devices and tilt elsewhere, "none" stays at `angle`. */
export function light(targets = ".lg", { source = "auto", angle = -40, strength = .75, follow = T.light } = {}) {
  const els = typeof targets === "string" ? [...document.querySelectorAll(targets)] : [].concat(targets);
  for (const el of els) { lit.set(el, { a: angle, s: strength, rest: angle, base: strength, follow, source }); setLight(el, angle, strength); }
  if (support().reducedMotion || source === "none") return () => els.forEach(e => lit.delete(e));
  if (!lightOn) {
    lightOn = true;
    addEventListener("pointermove", e => { P = { x: e.clientX, y: e.clientY }; kick(); }, { passive: true });
    addEventListener("scroll", kick, { passive: true, capture: true });
    addEventListener("deviceorientation", e => { if (e.beta == null) return; tilt = { beta: e.beta, gamma: e.gamma }; kick(); }, { passive: true });
  }
  return () => els.forEach(e => lit.delete(e));
}
/* iOS asks before it hands out the orientation: call this from a tap (a "Enable motion" toggle) */
light.request = async () => { try { return (await globalThis.DeviceOrientationEvent?.requestPermission?.()) ?? "granted"; } catch { return "denied"; } };
export function setLight(el, angle, strength = .75) {
  el.style.setProperty("--lg-angle", angle.toFixed(2) + "deg");
  el.style.setProperty("--lg-spec", Math.max(0, Math.min(1, strength)).toFixed(3));
}
/* where the light comes from, for one glass: the pointer's direction from its centre, or the tilt */
export function aim(el, src = {}) {
  const r = el.getBoundingClientRect(), cx = r.left + r.width / 2, cy = r.top + r.height / 2;
  if (src.x != null) {
    const dx = src.x - cx, dy = src.y - cy, out = Math.hypot(Math.max(0, Math.abs(dx) - r.width / 2), Math.max(0, Math.abs(dy) - r.height / 2));
    return { angle: Math.atan2(dx, -dy) * 180 / Math.PI, strength: .45 + .55 * Math.exp(-out / 240) };
  }
  if (src.beta != null) {
    const gx = Math.max(-45, Math.min(45, src.gamma)), gy = Math.max(-45, Math.min(45, src.beta - 40));   // a phone held at ~40°
    return { angle: Math.atan2(gx, -gy) * 180 / Math.PI, strength: .45 + .55 * Math.min(1, Math.hypot(gx, gy) / 30) };
  }
  return null;
}
const unwrap = (from, to) => from + ((((to - from) % 360) + 540) % 360 - 180);
function kick() { if (!raf) { prev = performance.now(); raf = requestAnimationFrame(step); } }
function step(now) {
  raf = 0; const dt = Math.min(64, now - prev); prev = now; let moving = false;
  const fine = mq("(hover: hover) and (pointer: fine)");
  for (const [el, s] of lit) {
    if (!el.isConnected) { lit.delete(el); continue; }
    const use = s.source === "auto" ? (fine ? "pointer" : "tilt") : s.source;
    const target = aim(el, use === "pointer" ? P ?? {} : use === "tilt" ? tilt ?? {} : {}) ?? { angle: s.rest, strength: s.base };
    const k = 1 - Math.exp(-dt / s.follow), ta = unwrap(s.a, target.angle);
    s.a += (ta - s.a) * k; s.s += (target.strength - s.s) * k;
    if (Math.abs(ta - s.a) > .05 || Math.abs(target.strength - s.s) > .002) moving = true;
    setLight(el, s.a, s.s);
  }
  if (moving) { raf = requestAnimationFrame(step); }
}

/* ---------- adapt: tone and tint from what's behind ---------- */

const lin = c => (c /= 255) <= .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4;
const enc = L => L <= .0031308 ? 12.92 * L : 1.055 * L ** (1 / 2.4) - .055;   // luminance → sRGB gray (0–1)
const dec = v => v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4;
export const luminance = ([r, g, b]) => .2126 * lin(r) + .7152 * lin(g) + .0722 * lin(b);
export const contrast = (a, b) => (Math.max(a, b) + .05) / (Math.min(a, b) + .05);
/* The least tint alpha that keeps text of luminance `text` at `target`:1 over a backdrop of
   luminance `backdrop`, with a tint of luminance `tint` composited in sRGB (as browsers blend). */
export function tintFor(backdrop, text, tint, target = 4.5) {
  const at = a => contrast(dec(a * enc(tint) + (1 - a) * enc(backdrop)), text);
  if (at(0) >= target) return 0;
  if (at(1) < target) return 1;
  let lo = 0, hi = 1; for (let i = 0; i < 24; i++) { const m = (lo + hi) / 2; at(m) >= target ? hi = m : lo = m; }
  return hi;
}

let probe = null;
const canvas1 = () => Object.assign(document.createElement("canvas"), { width: 1, height: 1 });
const tainted = new WeakSet();
/* the luminance of an <img>, <video> or <canvas> at a viewport point, honouring object-fit and object-position */
function pixel(n, x, y) {
  if (tainted.has(n)) return null;
  const r = n.getBoundingClientRect(), iw = n.naturalWidth || n.videoWidth || n.width, ih = n.naturalHeight || n.videoHeight || n.height;
  if (!iw || !ih || n.complete === false || !r.width || !r.height) return null;
  const cs = getComputedStyle(n), fit = cs.objectFit, [ox, oy] = cs.objectPosition.split(" ").map(v => parseFloat(v) / 100);
  let s = fit === "cover" ? Math.max(r.width / iw, r.height / ih) : fit === "contain" ? Math.min(r.width / iw, r.height / ih) : fit === "fill" || !fit ? null : 1;
  const sx = s ? (x - r.left - (r.width - iw * s) * (ox || .5)) / s : (x - r.left) / r.width * iw;
  const sy = s ? (y - r.top - (r.height - ih * s) * (oy || .5)) / s : (y - r.top) / r.height * ih;
  const span = Math.max(2, 12 / (s || r.width / iw));   // ~12 css px of source, averaged into one pixel
  if (![sx, sy, span].every(Number.isFinite)) return null;
  try {
    probe ??= canvas1();
    const c = probe.getContext("2d", { willReadFrequently: true });
    c.clearRect(0, 0, 1, 1); c.drawImage(n, Math.max(0, sx - span / 2), Math.max(0, sy - span / 2), span, span, 0, 0, 1, 1);
    const d = c.getImageData(0, 0, 1, 1).data; return d[3] ? luminance(d) : null;
  } catch (e) {
    /* an image without CORS taints the canvas it's drawn into: remember the image, and start a clean canvas,
       or every image read after it fails too */
    if (e?.name === "SecurityError") { tainted.add(n); probe = null; }
    return null;
  }
}
const colorOf = s => { const m = s.match(/rgba?\(([^)]+)\)/); if (!m) return null; const v = m[1].split(/[\s,/]+/).filter(Boolean).map(parseFloat); return v.length > 3 && v[3] < .5 ? null : v.slice(0, 3); };
/* The luminance behind one point: the first thing under the glass that says (data-lg-luminance or
   data-lg-tone), shows pixels (img, video, canvas) or paints an opaque background. Nothing found means
   the page's own background, or null when `within` rules the page out (the point tells us nothing). */
export function luminanceAt(x, y, skip = () => false, within = null) {
  for (const n of document.elementsFromPoint(x, y)) {
    if (skip(n)) continue;
    const d = n.dataset || {};
    if (d.lgLuminance) return +d.lgLuminance;
    if (d.lgTone) return d.lgTone === "dark" ? .06 : .9;
    if (/^(IMG|VIDEO|CANVAS)$/.test(n.tagName)) { const l = pixel(n, x, y); if (l != null) return l; }
    const c = colorOf(getComputedStyle(n).backgroundColor); if (c) return luminance(c);
  }
  if (within) return null;
  const page = colorOf(getComputedStyle(document.body).backgroundColor) ?? colorOf(getComputedStyle(document.documentElement).backgroundColor);
  return luminance(page ?? [255, 255, 255]);
}
/* luminances on a grid inside the glass (inset from the rounded corners); `within` limits it to one subtree */
export function sample(el, { cols = 5, rows = 3, within = null } = {}) {
  const r = el.getBoundingClientRect(), inset = Math.min(radiusOf(el, r.width, r.height) * .3, r.width / 4, r.height / 4), out = [];
  const skip = n => n === el || el.contains(n) || !!n.closest?.(".lg, [data-lg-ignore]") || (within && !within.contains(n));
  for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++)
    out.push(luminanceAt(r.left + inset + (r.width - 2 * inset) * (cols > 1 ? i / (cols - 1) : .5), r.top + inset + (r.height - 2 * inset) * (rows > 1 ? j / (rows - 1) : .5), skip, within));
  return out.filter(v => v != null && Number.isFinite(v));
}
/* One decision from samples, with hysteresis so the glass doesn't flicker over a mid-grey: light glass
   (dark text) above 0.5 + band, dark glass (light text) below 0.5 − band, otherwise keep the current tone.
   The tint is sized for the bad end of the samples (the darkest under dark text, the brightest under light
   text), at the `quantile` that ignores a stray highlight: 0.85 by default, 1 for the single worst point. */
export function decide(samples, current = null, { band = .08, target = 4.5, min = .16, max = .78, quantile = .85, ink = .012, paper = .92, tintLight = 1, tintDark = .012 } = {}) {
  const mean = samples.reduce((a, b) => a + b, 0) / samples.length, sorted = [...samples].sort((a, b) => a - b);
  const tone = mean > .5 + band ? "light" : mean < .5 - band ? "dark" : current ?? (mean >= .5 ? "light" : "dark");
  const q = Math.round((sorted.length - 1) * quantile), worst = tone === "light" ? sorted[sorted.length - 1 - q] : sorted[q];
  const alpha = tone === "light" ? tintFor(worst, ink, tintLight, target) : tintFor(worst, paper, tintDark, target);
  return { tone, alpha: Math.max(min, Math.min(max, alpha)), mean, worst };
}
/* Keep a glass legible over whatever scrolls under it: samples on scroll and resize (once per frame),
   sets data-lg-tone="light|dark" and --lg-alpha. The CSS eases the change over 280 ms. Pass an array
   (a toolbar's buttons) and they sample together and switch together, so one bar never shows two tones. */
export function adapt(target, opts = {}) {
  const els = typeof target === "string" ? [...document.querySelectorAll(target)] : target instanceof Element ? [target] : [...target];
  let frame = 0, state = null;
  const ctrl = {
    els, el: els[0], get tone() { return state?.tone; }, get alpha() { return state?.alpha; },
    update(samples) {
      samples ??= els.flatMap(el => (opts.sample ?? sample)(el, opts));
      if (!samples.length) return state;                      // nothing readable behind it: keep what it has
      state = decide(samples, state?.tone, opts);
      for (const el of els) { el.dataset.lgTone = state.tone; el.style.setProperty("--lg-alpha", state.alpha.toFixed(3)); }
      return state;
    },
    destroy() { removeEventListener("scroll", on, true); removeEventListener("resize", on); cancelAnimationFrame(frame); },
  };
  const on = () => { if (!frame) frame = requestAnimationFrame(() => { frame = 0; ctrl.update(); }); };
  addEventListener("scroll", on, { passive: true, capture: true }); addEventListener("resize", on, { passive: true });
  for (const img of document.images) if (!img.complete) img.addEventListener("load", on, { once: true });
  ctrl.update();
  return ctrl;
}

/* ---------- morph: pill → panel ---------- */

/* Animates width, height and border-radius (never scale: scaling squashes the content and the lens)
   and moves the map's tiles every frame. `to` is { width, height, radius } in px, or an element whose
   box to take. Returns the Animation: pause it and set currentTime to scrub; it commits on finish. */
export function morph(el, to, { duration, easing, back = false } = {}) {
  const c = all.get(el) ?? glass(el);
  if (to instanceof Element) { const r = to.getBoundingClientRect(); to = { width: r.width, height: r.height, radius: parseFloat(getComputedStyle(to).borderTopLeftRadius) }; }
  const w = el.offsetWidth, h = el.offsetHeight, r = radiusOf(el, w, h);
  duration ??= support().reducedMotion ? 0 : back ? T.morphBack : T.morph;
  easing ??= back ? EASE.morphBack : EASE.morph;
  const a = el.animate([
    { width: w + "px", height: h + "px", borderRadius: r + "px" },
    { width: (to.width ?? w) + "px", height: (to.height ?? h) + "px", borderRadius: (to.radius ?? r) + "px" },
  ], { duration, easing, fill: "forwards" });
  /* a new morph takes over from the one in flight: one frame loop per glass, and only the latest one commits */
  cancelAnimationFrame(c.morphFrame); c.morphAnim = a; c.morphing = true;
  const tick = () => { c.update(); if (c.morphing && c.morphAnim === a) c.morphFrame = requestAnimationFrame(tick); };
  tick();
  a.finished.then(() => { try { a.commitStyles(); } catch {} a.cancel(); }, () => {}).finally(() => {
    if (c.morphAnim !== a) return;
    cancelAnimationFrame(c.morphFrame); c.morphing = false; c.morphAnim = null; c.update();
  });
  return a;
}

export const controllers = all;
